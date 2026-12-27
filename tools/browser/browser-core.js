import { State } from "./vendor/ts-fsrs-5.2.3.js";
import { archiveFSRSSettings, hydrate, serialize, validateState } from "./browser-scheduler.js";

  // obsidian/srs/core.js

  export var SCHEDULER_VERSION = "ts-fsrs@5.2.3/FSRS-6";
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  var DEVICE = /^(?:anki|computer|android|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
  var SCHEDULER_CONFIG_ID = /^[0-9a-f]{64}$/;
  export function validateOptions(options, requireDailyLimit = true) {
    if (!options || options.algorithm !== "FSRS-6" || options.enable_fuzz !== false || !Number.isFinite(options.desired_retention) || options.desired_retention <= 0 || options.desired_retention >= 1 || !Number.isInteger(options.maximum_interval) || options.maximum_interval < 1 || options.maximum_interval > 36500 ||
        (requireDailyLimit || options.new_cards_per_day !== undefined) && (!Number.isInteger(options.new_cards_per_day) || options.new_cards_per_day < 0)) throw Error("Unsupported scheduler configuration");
  }
  export function validateEvent(event, importId) {
    if (event?.format_version === 2 && event.kind === "card_settings") {
      if (!UUID.test(event.id) || !DEVICE.test(event.device_id) || typeof event.card_id !== "string" || !event.card_id ||
          !Number.isSafeInteger(event.time_ms) || event.time_ms < 0 || !event.changes || typeof event.changes !== "object" || Array.isArray(event.changes) ||
          !Object.keys(event.changes).length) throw Error("Invalid card settings event");
      for (const [key,value] of Object.entries(event.changes)) {
        if (!["suspended","tags","profile"].includes(key)) throw Error(`Unknown card setting: ${key}`);
        if (value === null) continue;
        if (key === "profile" && (typeof value!=="string"||!value.trim()))throw Error("Invalid profile setting");
        if (key === "suspended" && typeof value !== "boolean" || key === "tags" &&
            (!Array.isArray(value) || value.some(tag=>typeof tag!=="string" || !tag.trim()) || new Set(value).size!==value.length)) throw Error(`Invalid card setting: ${key}`);
      }
      return event;
    }
    if (event?.format_version === 2 && ["historical_review", "scheduling_baseline"].includes(event.kind)) {
      if (typeof event.id !== "string" || !Number.isSafeInteger(event.review_time_ms) || !DEVICE.test(event.device_id)) throw Error("Invalid imported event");
      if (event.kind === "historical_review") {
        if (event.id !== `anki:${event.collection_key}:${event.anki_revlog_id}` || event.state !== undefined || !event.original_review) throw Error("Invalid historical observation");
      } else {
        if (typeof event.import_id !== "string" || event.id !== `baseline:${event.import_id}:${event.card_id}`) throw Error("Invalid scheduling baseline");
        if (event.state !== null) validateState(event.state);
      }
      return event;
    }
    if (event?.format_version === 2 && (event.kind === "reset" || event.kind === "reset_undo")) {
      if (!UUID.test(event.id) || !DEVICE.test(event.device_id) || typeof event.card_id !== "string" || !event.card_id || event.import_id !== importId ||
          !Number.isSafeInteger(event.review_time_ms) || event.review_time_ms < 0 || typeof event.parent !== "string") throw Error("Invalid card reset event");
      if (!UUID.test(event.parent) && event.parent !== `import:${importId}:${event.card_id}`) throw Error("Invalid parent state reference");
      validateState(event.state);
      if (event.kind === "reset") {
        validateState(event.previous_state);
        if (event.state.state !== State.New || event.state.queue !== 0) throw Error("A reset card must be new");
      } else if (!UUID.test(event.undoes) || event.parent !== event.undoes) throw Error("A reset undo must directly follow its reset");
      return event;
    }
    if (event?.format_version === 2 && event.kind !== "answer") throw Error("Unknown event kind");
    if (!event || ![1, 2].includes(event.format_version) || !UUID.test(event.id) || !DEVICE.test(event.device_id) || (typeof event.card_id !== "string" || !event.card_id) || event.import_id !== importId || ![1, 2, 3, 4].includes(event.rating) || !Number.isSafeInteger(event.review_time_ms) || event.review_time_ms < 0 || !Number.isFinite(event.duration_ms) || event.duration_ms < 0 || typeof event.was_new !== "boolean" || typeof event.parent !== "string") throw Error("Invalid or incompatible review event");
    validateState(event.state);
    if (!UUID.test(event.parent) && event.parent !== `import:${importId}:${event.card_id}`) throw Error("Invalid parent state reference");
    if (Object.hasOwn(event,"scheduler_config_id")) {
      if(event.format_version!==2 || typeof event.scheduler_config_id!=="string" || !SCHEDULER_CONFIG_ID.test(event.scheduler_config_id) || Object.hasOwn(event,"scheduler_config") || Object.hasOwn(event,"scheduler_version"))throw Error("Invalid scheduler configuration reference");
    } else {
      if(event.scheduler_version!==SCHEDULER_VERSION)throw Error("Unsupported scheduler version");
      validateOptions(event.scheduler_config);
    }
    if (Object.hasOwn(event, "early") && (event.format_version !== 2 || event.early !== true)) throw Error("Invalid early review flag");
    if (event.state.last_review !== event.review_time_ms) throw Error("Review timestamp and state disagree");
    return event;
  }
  // Answers are rated reviews; other events (imported history, settings, resets) never
  // count toward daily limits or recall. Version 1 answers have no kind.
  export function isAnswerEvent(event) {
    return event.kind === undefined || event.kind === "answer";
  }
  // Events that set a card's scheduling state and compete for its latest state.
  export function isStateEvent(event) {
    return isAnswerEvent(event) || event.kind === "reset" || event.kind === "reset_undo";
  }
  function makeEvent({ card, current, rating, now, duration, deviceId, eventId, manifest, engine }) {
    if (![1, 2, 3, 4].includes(rating)) throw Error("Invalid rating");
    if (current.state.last_review !== void 0 && now < current.state.last_review) throw Error("Device clock precedes the last review");
    const state = engine.next(hydrate(current.state), new Date(now), rating).card;
    const event = {
      format_version: 1,
      id: eventId,
      device_id: deviceId,
      card_id: card.id,
      import_id: manifest.import_id,
      parent: current.parent,
      review_time_ms: now,
      duration_ms: Math.max(0, duration),
      rating,
      was_new: current.state.state === State.New,
      scheduler_version: SCHEDULER_VERSION,
      scheduler_config: manifest.scheduler,
      state: serialize(state)
    };
    return validateEvent(event, manifest.import_id);
  }
  function renderTemplate(template, fields) {
    const token = /{{([#/^]?)([A-Za-z_][A-Za-z_0-9]*)}}/g;
    const stack = [{ visible: true, name: null }];
    let output = "", offset = 0;
    for (const match of template.matchAll(token)) {
      if (stack.at(-1).visible) output += template.slice(offset, match.index);
      const [, marker, key] = match;
      if (!Object.hasOwn(fields, key)) throw Error(`Unknown template field ${key}`);
      if (marker === "#" || marker === "^") {
        const present = String(fields[key] ?? "").trim() !== "";
        stack.push({ name: key, visible: stack.at(-1).visible && (marker === "#" ? present : !present) });
      } else if (marker === "/") {
        if (stack.length === 1 || stack.pop().name !== key) throw Error("Unbalanced template");
      } else if (stack.at(-1).visible) output += fields[key] ?? "";
      offset = match.index + match[0].length;
    }
    if (stack.length !== 1 || /{{|}}/.test(template.replace(token, ""))) throw Error("Unsupported template syntax");
    output += template.slice(offset);
    return output;
  }
  export function parseCSV(input2) {
    const rows = [];
    let row = [], field = "", quoted = false, closed = false;
    input2 = input2.replace(/^\uFEFF/, "");
    const pushField = () => {
      row.push(field);
      field = "";
      closed = false;
    };
    const pushRow = () => {
      pushField();
      rows.push(row);
      row = [];
    };
    for (let i = 0; i < input2.length; i++) {
      const ch = input2[i];
      if (quoted) {
        if (ch === '"' && input2[i + 1] === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          quoted = false;
          closed = true;
        } else field += ch;
      } else if (ch === ",") pushField();
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && input2[i + 1] === "\n") i++;
        pushRow();
      } else if (ch === '"' && field === "" && !closed) quoted = true;
      else {
        if (closed || ch === '"') throw Error("Malformed CSV quoting");
        field += ch;
      }
    }
    if (quoted) throw Error("Unterminated CSV quote");
    if (field || row.length || closed) pushRow();
    const columns = rows.shift();
    if (!columns || new Set(columns).size !== columns.length) throw Error("Invalid CSV header");
    return rows.filter((row2) => !(row2.length === 1 && row2[0] === "")).map((row2) => {
      if (row2.length !== columns.length) throw Error("CSV row width differs from header");
      return Object.fromEntries(columns.map((column, index) => [column, row2[index]]));
    });
  }
  function sourceFields(card, rows) {
    const matches = rows instanceof Map ? rows.has(card.note_uid) ? [rows.get(card.note_uid)] : [] : rows.filter((row) => {
      const nid = (row.anki_note_id || "").trim();
      return card.note_uid === (nid ? `anki:${BigInt(nid)}` : `local:${(row.srs_note_id || row.srs_uid || "").trim().toLowerCase()}`);
    });
    if (!matches.length) return null;
    if (matches.length !== 1) throw Error(`Duplicate source identity ${card.note_uid}`);
    return Object.fromEntries(Object.entries(card.source.field_map).map(([target, source]) => [target, matches[0][source] ?? ""]));
  }
  export function indexRows(rows) {
    const result = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const nid = (row.anki_note_id || "").trim();
      const uid = nid ? `anki:${BigInt(nid)}` : `local:${(row.srs_note_id || row.srs_uid || "").trim().toLowerCase()}`;
      if (uid === "local:") continue;
      if (result.has(uid)) throw Error(`Duplicate source identity ${uid}`);
      result.set(uid, row);
    }
    return result;
  }
  export function configuredCards(cards, config) {
    if (config.format_version !== 1 || !config.groups || typeof config.groups !== "object") throw Error("Unsupported card configuration");
    const templates = /* @__PURE__ */ new Map();
    for (const [group, definition] of Object.entries(config.groups)) {
      if (!Array.isArray(definition.templates)) throw Error(`Invalid templates for ${group}`);
      for (const template of definition.templates) {
        const id = `${group}/${template.key}`;
        if (!/^[a-z][a-z0-9_-]*$/.test(template.key) || templates.has(id) || typeof template.enabled !== "boolean" || !Array.isArray(template.required_fields) || typeof template.front !== "string" || typeof template.back !== "string") throw Error(`Invalid template: ${id}`);
        templates.set(id, template);
      }
    }
    return cards.map((card) => {
      if (card.retired) return {...card, active:false};
      return { ...card, template: templates.get(`${card.group}/${card.template_key}`), active: true };
    });
  }
  export function studyDay(timestamp, timing) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: timing.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23"
    }).formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]));
    const day = new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day));
    if (+parts.hour < timing.rollover_hour) day.setUTCDate(day.getUTCDate() - 1);
    return day.toISOString().slice(0, 10);
  }
  export function reviewQueue(cards, states, events, manifest, now, group, introducedCount) {
    const count = introducedCount ?? new Set(events.filter((e) => e.was_new && studyDay(e.review_time_ms, manifest.timing) === studyDay(now, manifest.timing)).map((e) => e.card_id)).size;
    const remaining = Math.max(0, manifest.scheduler.new_cards_per_day - count);
    const eligible = cards.filter((c) => c.active && (!group || c.group === group) && states.has(c.id));
    const due = eligible.filter((c) => states.get(c.id).state.state !== State.New && states.get(c.id).state.due <= now).sort((a, b) => states.get(a.id).state.due - states.get(b.id).state.due || a.id.localeCompare(b.id));
    const fresh = eligible.filter((c) => states.get(c.id).state.state === State.New).sort((a, b) => a.id.localeCompare(b.id)).slice(0, remaining);
    return { cards: [...due, ...fresh], due: due.length, fresh: fresh.length };
  }

  // obsidian/srs/logs.js
  var LOG_LIMIT = 32 * 1024 * 1024;
  export var LOG_PATTERN = /^(?:anki|computer|android|[0-9a-f-]{36})-\d{4}-\d{2}(?:-\d{3,})?(?:\.sync-conflict-[^.]+)?\.jsonl$/;
  var encoder = new TextEncoder();
  var bytes = (text) => encoder.encode(text).byteLength;
  export function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
    return JSON.stringify(value);
  }
  export async function hash(text) {
    const data = await crypto.subtle.digest("SHA-256", encoder.encode(text));
    return Array.from(new Uint8Array(data), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  export function validateSchedulerConfig(document) {
    if(!document || document.scheduler_version!==SCHEDULER_VERSION)throw Error("Unsupported scheduler version");
    validateOptions(document.settings,false);
    const weights=document.settings.weights;
    if(weights!==undefined && (!Array.isArray(weights) || ![17,19,21].includes(weights.length) || weights.some(value=>!Number.isFinite(value)) || !document.settings.parameter_policy))throw Error("Unsupported trained scheduler parameters");
  }
  export async function verifySchedulerConfig(id,text) {
    if(typeof id!=="string" || !SCHEDULER_CONFIG_ID.test(id))throw Error("Invalid scheduler configuration reference");
    if(text===null || text===undefined)throw Error(`Missing scheduler configuration: ${id}`);
    let document;
    try{document=JSON.parse(text);}catch{throw Error(`Malformed scheduler configuration: ${id}`);}
    if(await hash(canonical(document))!==id)throw Error(`Scheduler configuration hash mismatch: ${id}`);
    validateSchedulerConfig(document);
    return document;
  }
  export async function saveSchedulerConfig(store,directory,settings,schedulerVersion=SCHEDULER_VERSION) {
    const adapter = typeof settings?.archiveSettings === "function" ? settings : null;
    const parameters = adapter ? adapter.archiveSettings() : archiveFSRSSettings(settings);
    if (adapter) schedulerVersion = adapter.version;
    const document=JSON.parse(JSON.stringify({scheduler_version:schedulerVersion,settings:parameters}));
    validateSchedulerConfig(document);
    const text=canonical(document), id=await hash(text), path=`${directory}/${id}.json`;
    if(await store.read(path)===null) {
      if(store.mkdir)await store.mkdir(directory);
      try{await store.create(path,text+"\n");}
      catch(error){if(await store.read(path)===null)throw error;}
    }
    // Never overwrite an existing file, including a corrupt or conflicting copy.
    await verifySchedulerConfig(id,await store.read(path));
    return id;
  }
  export function compare(a, b) {
    return a.review_time_ms - b.review_time_ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  export async function withStoreLock(key, operation) {
    if (globalThis.navigator?.locks) return navigator.locks.request(key, operation);
    const locks = globalThis.__ankobsSRSLocks || (globalThis.__ankobsSRSLocks = /* @__PURE__ */ new Map());
    const previous = locks.get(key) || Promise.resolve();
    const current = previous.catch(() => {
    }).then(operation);
    locks.set(key, current);
    try {
      return await current;
    } finally {
      if (locks.get(key) === current) locks.delete(key);
    }
  }
  const eventMonth = (event) => new Date(event.kind === "card_settings" ? event.time_ms : event.review_time_ms).toISOString().slice(0, 7);
  /** Append several events with one read and write per log file instead of one per
   * event. Events are grouped by device and month in order; returns the paths written. */
  export async function appendReviews(store, directory, events, limit = LOG_LIMIT) {
    const groups = new Map();
    for (const event of events) {
      const key = `${event.device_id}-${eventMonth(event)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(event);
    }
    const paths = new Set();
    for (const group of groups.values()) {
      // Each write must fit a log file; split a large group into chunks that do.
      let chunk = [], size = 0;
      for (const event of group) {
        const length = bytes(JSON.stringify(event) + "\n");
        if (chunk.length && size + length > limit) {paths.add(await appendReview(store, directory, chunk, limit));chunk = [];size = 0;}
        chunk.push(event);size += length;
      }
      if (chunk.length) paths.add(await appendReview(store, directory, chunk, limit));
    }
    return [...paths];
  }
  // `event` may also be a list of events sharing a device and month, written together.
  export async function appendReview(store, directory, event, limit = LOG_LIMIT) {
    const batch = Array.isArray(event) ? event : [event];
    if (!batch.length) throw Error("No review records to append");
    event = batch[0];
    const line = batch.map((item) => JSON.stringify(item) + "\n").join("");
    if (bytes(line) > limit) throw Error("Review record exceeds log size limit");
    const month = eventMonth(event);
    if (batch.some((item) => item.device_id !== event.device_id || eventMonth(item) !== month)) throw Error("Batched review records must share a log file");
    let part = 1;
    if (store.list) {
      const stem = `${event.device_id}-${month}`;
      for (const file of await store.list(directory)) {
        const name = file.path.split("/").at(-1);
        if (name === `${stem}.jsonl`) continue;
        const match = name.startsWith(`${stem}-`) && /^-(\d{3,})\.jsonl$/.exec(name.slice(stem.length));
        if (match) part = Math.max(part, Number(match[1]));
      }
    }
    while (true) {
      const suffix = part === 1 ? "" : `-${String(part).padStart(3, "0")}`;
      const path = `${directory}/${event.device_id}-${month}${suffix}.jsonl`;
      const before = await store.read(path);
      if (before !== null && before && !before.endsWith("\n")) throw Error(`Incomplete review log: ${path}`);
      // An event already in this log (a retried write) must match exactly and is skipped.
      let pending = batch;
      if (before !== null && batch.some((item) => before.includes(`"id":"${item.id}"`))) {
        const logged = new Map(before.split("\n").filter(Boolean).map(JSON.parse).map((item) => [item.id, item]));
        pending = batch.filter((item) => {
          if (!logged.has(item.id)) return true;
          if (canonical(logged.get(item.id)) !== canonical(item)) throw Error("Review event ID collision");
          return false;
        });
        if (!pending.length) return path;
      }
      const text = pending === batch ? line : pending.map((item) => JSON.stringify(item) + "\n").join("");
      if (bytes(before || "") + bytes(text) > limit) {
        part++;
        continue;
      }
      const expected = (before || "") + text;
      try {
        if (before === null) await store.create(path, text);
        else await store.append(path, text);
      } catch (error) {
        if (await store.read(path) !== expected) throw error;
      }
      if (await store.read(path) !== expected) throw Error(`Review log verification failed: ${path}`);
      return path;
    }
  }
  export function request(operation) {
    return new Promise((resolve, reject) => {
      operation.onsuccess = () => resolve(operation.result);
      operation.onerror = () => reject(operation.error);
    });
  }
  export async function transaction(database, stores, mode, operation) {
    const tx = database.transaction(stores, mode);
    const completed = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || Error("Index transaction aborted"));
      tx.onerror = () => {
      };
    });
    try {
      const result = await operation(tx);
      await completed;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
      }
      await completed.catch(() => {
      });
      throw error;
    }
  }
