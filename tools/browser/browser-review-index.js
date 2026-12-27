import { canonical, compare, hash, request, studyDay, transaction, validateEvent, verifySchedulerConfig } from "./browser-core.js";
import { reviewObservation } from "./browser-v2.js";

  export var ReviewIndex = class _ReviewIndex {
    constructor(database, importId, timing) {
      this.database = database;
      this.importId = importId;
      this.timing = timing;
    }
    static async open(name, importId, timing, factory = globalThis.indexedDB) {
      if (!factory) throw Error("IndexedDB is unavailable; a persistent local review index is required");
      const opening = factory.open(name, 3);
      opening.onupgradeneeded = () => {
        const db = opening.result;
        for (const name2 of ["meta", "files", "seen", "latest", "baselines", "card_settings"]) if (!db.objectStoreNames.contains(name2)) db.createObjectStore(name2);
        if (!db.objectStoreNames.contains("observations")) {
          const observations = db.createObjectStore("observations", {keyPath: "id"});
          observations.createIndex("card_id", "card_id");
        }
        if (!db.objectStoreNames.contains("activity")) {
          const activity = db.createObjectStore("activity", {keyPath: "id"}); activity.createIndex("day", "day");
        }
        if (!db.objectStoreNames.contains("introduced")) {
        const introduced = db.createObjectStore("introduced", { keyPath: ["day", "card_id"] });
        introduced.createIndex("day", "day");
        }
      };
      const database = await request(opening);
      database.onversionchange = () => database.close();
      const result = new _ReviewIndex(database, importId, timing);
      const stored = await result.get("meta", "import");
      if (stored !== importId || await result.get("meta", "schema") !== 2) {
        await result.clear();
        await result.put("meta", "import", importId);
        await result.put("meta", "schema", 2);
      }
      return result;
    }
    close() {
      this.database.close();
    }
    get(store, key) {
      return transaction(this.database, [store], "readonly", (tx) => request(tx.objectStore(store).get(key)));
    }
    put(store, key, value) {
      return transaction(this.database, [store], "readwrite", (tx) => request(tx.objectStore(store).put(value, key)));
    }
    async clear() {
      await transaction(this.database, ["files", "seen", "latest", "introduced", "baselines", "observations", "activity", "card_settings"], "readwrite", async (tx) => {
        await Promise.all(["files", "seen", "latest", "introduced", "baselines", "observations", "activity", "card_settings"].map((name) => request(tx.objectStore(name).clear())));
      });
    }
    async latest() {
      const events = await transaction(this.database, ["latest"], "readonly", (tx) => request(tx.objectStore("latest").getAll()));
      return new Map(events.map((event) => [event.card_id, event]));
    }
    async cardSettings() {
      const rows=await transaction(this.database,["card_settings"],"readonly",tx=>request(tx.objectStore("card_settings").getAll()));
      return new Map(rows.map(row=>[row.card_id,Object.fromEntries(Object.entries(row.fields).filter(([,field])=>field.value!==null).map(([key,field])=>[key,field.value]))]));
    }
    async cardSettingsFor(cardId) {
      const row=await this.get("card_settings",cardId);
      return Object.fromEntries(Object.entries(row?.fields||{}).filter(([,field])=>field.value!==null).map(([key,field])=>[key,field.value]));
    }
    async introducedToday(now) {
      const day = studyDay(now, this.timing);
      return transaction(this.database, ["introduced"], "readonly", (tx) => request(tx.objectStore("introduced").index("day").count(day)));
    }
    async historyFor(cardId) {
      return transaction(this.database,["observations"],"readonly",tx=>request(tx.objectStore("observations").index("card_id").getAll(cardId)));
    }
    async scanReviews(visit) {
      return transaction(this.database,["observations","activity"],"readonly",tx=>Promise.all(
        ["observations","activity"].map(name=>new Promise((resolve,reject)=>{
          const cursor=tx.objectStore(name).openCursor();
          cursor.onerror=()=>reject(cursor.error);
          cursor.onsuccess=()=>{const row=cursor.result;if(!row){resolve();return;}visit(row.value);row.continue();};
        }))));
    }
    /** A card's rated reviews, imported and local, plus its resets and their undos; newest first. */
    async reviewsFor(cardId) {
      const events=await this.historyFor(cardId);
      await transaction(this.database,["activity"],"readonly",tx=>new Promise((resolve,reject)=>{
        const cursor=tx.objectStore("activity").openCursor();cursor.onerror=()=>reject(cursor.error);
        cursor.onsuccess=()=>{const row=cursor.result;if(!row){resolve();return;}if(row.value.card_id===cardId)events.push(row.value);row.continue();};
      }));
      return events.filter(event=>reviewObservation(event)||event.kind==="reset"||event.kind==="reset_undo").sort((a,b)=>b.review_time_ms-a.review_time_ms||b.id.localeCompare(a.id));
    }
    async activityToday(now) {
      const day=studyDay(now,this.timing);
      return transaction(this.database,["activity"],"readonly",tx=>request(tx.objectStore("activity").index("day").getAll(day)));
    }
    /** Each card's latest event as of the start of today's study day: its latest event,
     * or, for a card answered today, the parent of its first answer today. The value is
     * null when that parent is the imported baseline, and {unknown: answer} when the parent
     * isn't indexed. Cards without events are absent. Pass
     * `latest` and today's `activity` when already loaded; they are not modified. */
    async morningLatest(now, {latest, activity} = {}) {
      [latest, activity] = await Promise.all([latest ? new Map(latest) : this.latest(), activity || this.activityToday(now)]);
      const first = new Map();
      for (const event of activity) {
        if (!event.card_id || !event.state) continue;
        const seen = first.get(event.card_id);
        if (!seen || compare(event, seen) < 0) first.set(event.card_id, event);
      }
      const answers = [...first.values()], baseline = (event) => !event.parent || event.parent.startsWith("import:");
      const parents = await transaction(this.database, ["activity"], "readonly", (tx) => Promise.all(
        answers.map((event) => baseline(event) ? null : request(tx.objectStore("activity").get(event.parent)))));
      answers.forEach((event, i) => latest.set(event.card_id, baseline(event) ? null : parents[i] || {unknown: event}));
      return latest;
    }
    async ingest(events, knownCards, {readSchedulerConfig, configs = new Map()} = {}) {
      const records = await Promise.all(events.map(async (event) => {
        validateEvent(event, this.importId);
        if(event.scheduler_config_id) {
          const id=event.scheduler_config_id;
          if(!readSchedulerConfig)throw Error(`Missing scheduler configuration reader: ${id}`);
          if(!configs.has(id))configs.set(id,(async()=>verifySchedulerConfig(id,await readSchedulerConfig(id)))());
          await configs.get(id);
        }
        if (event.kind !== "historical_review" && !knownCards.has(event.card_id)) throw Error(`Unknown review card: ${event.card_id}`);
        return { event, hash: await hash(canonical(event)), day: event.kind !== "card_settings" && event.was_new ? studyDay(event.review_time_ms, this.timing) : null };
      }));
      await transaction(this.database, ["seen", "latest", "introduced", "observations", "activity", "card_settings"], "readwrite", async (tx) => {
        const seen = tx.objectStore("seen"), latest = tx.objectStore("latest");
        // Imported history has no order-dependent state updates. Queue its
        // requests together instead of paying several database round trips/event.
        if (records.every(r => r.event.kind === "historical_review" || r.event.kind === "scheduling_baseline")) {
          const unique=new Map();
          for(const record of records){
            const previous=unique.get(record.event.id);
            if(previous && previous.hash!==record.hash)throw Error(`Conflicting contents for event ${record.event.id}`);
            unique.set(record.event.id,record);
          }
          const rows=[...unique.values()];
          const previous=await Promise.all(rows.map(r=>request(seen.get(r.event.id))));
          for(let i=0;i<rows.length;i++)
            if(previous[i] && previous[i]!==rows[i].hash)throw Error(`Conflicting contents for event ${rows[i].event.id}`);
          const writes=[];
          for(let i=0;i<rows.length;i++){
            const record=rows[i];
            if(previous[i])continue;
            writes.push(request(seen.put(record.hash,record.event.id)));
            if(record.event.kind==="historical_review" && record.event.card_id)
              writes.push(request(tx.objectStore("observations").put(record.event)));
          }
          await Promise.all(writes);
          return;
        }
        for (const record of records) {
          const previous = await request(seen.get(record.event.id));
          if (previous && previous !== record.hash) throw Error(`Conflicting contents for event ${record.event.id}`);
          if (previous) continue;
          await request(seen.put(record.hash, record.event.id));
          if (record.event.kind === "card_settings") {
            const event=record.event, settings=tx.objectStore("card_settings");
            const row=await request(settings.get(event.card_id)) || {card_id:event.card_id,fields:{}};
            for(const [key,value] of Object.entries(event.changes)) {
              const old=row.fields[key];
              if(!old || event.time_ms>old.time_ms || event.time_ms===old.time_ms && event.id>old.id)
                row.fields[key]={value,time_ms:event.time_ms,id:event.id};
            }
            await request(settings.put(row,event.card_id));
            continue;
          }
          if (record.event.kind === "historical_review") {
            if (record.event.card_id) await request(tx.objectStore("observations").put(record.event));
            continue;
          }
          if (record.event.kind === "scheduling_baseline") continue;
          await request(tx.objectStore("activity").put({...record.event,day:studyDay(record.event.review_time_ms,this.timing)}));
          const state = await request(latest.get(record.event.card_id));
          if (!state || compare(record.event, state) > 0) await request(latest.put(record.event, record.event.card_id));
          if (record.day) await request(tx.objectStore("introduced").put({ day: record.day, card_id: record.event.card_id }));
        }
      });
    }
    /** Remove the final answer of one log without rebuilding the index.
     * `before`/`after` are the log text with and without that answer. Returns the
     * card's new latest event (or null), or false when the stored checkpoint does
     * not describe `before`; the caller then falls back to a full sync.
     */
    async retract(event, path, before, after, stat, candidates = []) {
      if (event.kind !== "answer" || !before.endsWith("\n") || before.slice(0, after.length) !== after) return false;
      try {if (JSON.parse(before.slice(after.length)).id !== event.id) return false;} catch {return false;}
      const beforeHash = await hash(before), afterHash = await hash(after);
      return transaction(this.database, ["files", "seen", "latest", "introduced", "activity"], "readwrite", async (tx) => {
        const files = tx.objectStore("files"), latest = tx.objectStore("latest"), activity = tx.objectStore("activity");
        const old = await request(files.get(path));
        if (!old || old.complete === false || old.length !== before.length || old.hash !== beforeHash) return false;
        await request(tx.objectStore("seen").delete(event.id));
        await request(activity.delete(event.id));
        if (event.was_new) await request(tx.objectStore("introduced").delete([studyDay(event.review_time_ms, this.timing), event.card_id]));
        let winner = (await request(latest.get(event.card_id))) || null;
        if (winner?.id === event.id) {
          winner = null;
          const others = await new Promise((resolve, reject) => {
            const found = [], cursor = activity.openCursor();
            cursor.onerror = () => reject(cursor.error);
            cursor.onsuccess = () => {const row = cursor.result;if (!row) {resolve(found);return;}if (row.value.card_id === event.card_id) found.push(row.value);row.continue();};
          });
          for (const candidate of [...candidates, ...others]) {
            if (!candidate || candidate.id === event.id || candidate.card_id !== event.card_id) continue;
            if (!winner || compare(candidate, winner) > 0) winner = candidate;
          }
          if (winner) {const {day, ...stored} = winner;winner = stored;await request(latest.put(winner, event.card_id));}
          else await request(latest.delete(event.card_id));
        }
        await request(files.put({ mtime: stat?.mtime, size: stat?.size, length: after.length, hash: afterHash }, path));
        return winner;
      });
    }
    /** Fingerprint unchanged files; parse only appended lines when prefix matches.
     * A replaced/deleted log triggers a full rebuild so no stale states survive.
     * Partial checkpoints follow committed batches, allowing interrupted resumes.
     */
    async sync(files, read, knownCards, { progress = () => {
    }, force = /* @__PURE__ */ new Set(), readSchedulerConfig, onEvents, shouldStop = () => false } = {}) {
      const configs=new Map();
      const cached = await transaction(this.database, ["files"], "readonly", async (tx) => {
        const store = tx.objectStore("files");
        const keys = await request(store.getAllKeys());
        const values = await request(store.getAll());
        return new Map(keys.map((key, i) => [key, values[i]]));
      });
      const present = new Set(files.map((file) => file.path));
      let reset = [...cached.keys()].some((path) => !present.has(path));
      let parsed = 0, readFiles = 0;
      if (reset) {
        await this.clear();
        cached.clear();
      }
      for (const file of files) {
        if(shouldStop())throw Error("Review indexing paused; progress saved");
        const old = cached.get(file.path);
        if (old && old.complete !== false && file.stat && old.mtime === file.stat.mtime && old.size === file.stat.size && !force.has(file.path)) continue;
        const text = await read(file);
        readFiles++;
        if (text && !text.endsWith("\n")) throw Error(`Incomplete final review record in ${file.path}`);
        let start = 0;
        if (old) {
          let matches=text.length>=old.length;
          if(matches && old.complete===false){
            let offset=0;
            for(const chunk of old.chunks){
              if(await hash(text.slice(offset,chunk.end))!==chunk.hash){matches=false;break;}
              offset=chunk.end;
            }
            if(offset!==old.length)matches=false;
          } else if(matches)matches=await hash(text.slice(0,old.length))===old.hash;
          if(matches)start=old.length;
          else {
            await this.clear();
            const result = await this.sync(files, read, knownCards, { progress, readSchedulerConfig, onEvents, shouldStop });
            return { ...result, rebuilt: true };
          }
        }
        let checkpointStart=start;
        const chunks=old ? old.complete===false ? [...old.chunks] : [{end:old.length,hash:old.hash}] : [];
        let batch = [];
        while (start < text.length) {
          const end = text.indexOf("\n", start);
          const line = text.slice(start, end);
          start = end + 1;
          if (!line.trim()) continue;
          try {
            batch.push(JSON.parse(line));
          } catch {
            throw Error(`Malformed review record in ${file.path}`);
          }
          parsed++;
          if (batch.length === 500) {
            if(shouldStop())throw Error("Review indexing paused; progress saved");
            await this.ingest(batch, knownCards, {readSchedulerConfig,configs});
            chunks.push({end:start,hash:await hash(text.slice(checkpointStart,start))});
            await this.put("files",file.path,{complete:false,length:start,chunks});
            checkpointStart=start;
            onEvents?.(batch);
            batch = [];
            progress(parsed, file.path);
            // Let mobile WebViews process lifecycle/UI events between batches.
            await new Promise(resolve=>setTimeout(resolve,0));
          }
        }
        if (batch.length){await this.ingest(batch, knownCards, {readSchedulerConfig,configs});onEvents?.(batch);}
        await this.put("files", file.path, { mtime: file.stat?.mtime, size: file.stat?.size, length: text.length, hash: await hash(text) });
        progress(parsed, file.path);
      }
      return { parsed, readFiles, rebuilt: reset };
    }
  };

