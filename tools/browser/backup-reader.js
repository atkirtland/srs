import { digest, imported } from "./backup.js";
import { validateEvent, verifySchedulerConfig } from "./browser-core.js";
import { CONFIGURATION_FILES, composeStudyDocuments } from "./browser-study.js";
import { validateState } from "./browser-scheduler.js";

const decoder = new TextDecoder("utf-8",{fatal:true});
const fullName = /^srs-full-([\dTZ.-]+)-([a-f0-9]{16})-([a-f0-9]{16})\.zip$/;
const incrementName = /^(srs-full-.*)-inc-([\dTZ.-]+)-[a-f0-9]{8}\.zip$/;
const legacyName = /^srs-([\dTZ.-]+)-[a-f0-9]{8}\.zip$/;
export function backupInfo(name) {
  if (/[\\/\x00-\x1f]/.test(name)) return null;
  const inc = incrementName.exec(name);
  const base = inc ? inc[1]+".zip" : null;
  const full = fullName.exec(base || name);
  const stamp = full ? (inc?.[2] ?? full[1]) : legacyName.exec(name)?.[1];
  if (!stamp) return null;
  const created = stamp.replace(/T(\d\d)-(\d\d)-/,"T$1:$2:");
  return {name,base,created,legacy:!full,history:full?.[2],checksum:full?.[3]};
}
export async function listBackups(adapter,root) {
  const dir = root+"/.backups";
  if (!await adapter.exists(dir)) return [];
  return (await adapter.list(dir)).files.map(path=>backupInfo(path.split("/").pop()))
    .filter(Boolean).sort((a,b)=>b.created.localeCompare(a.created));
}

// Only accept the exact ZIP32 layout written by backup.js. Check both sets
// of headers so external ZIP readers see the same files we inflate.
function directory(buffer) {
  const view = new DataView(buffer), end = buffer.byteLength-22;
  const short = i=>view.getUint16(i,true), long = i=>view.getUint32(i,true);
  if (end<0 || long(end)!==0x06054b50 || long(end+4) || short(end+20) ||
      short(end+8)!==short(end+10)) throw Error("Invalid ZIP directory");
  let pos = long(end+16), local = 0;
  const start = pos, entries = new Map(), names = new Set();
  if (pos+long(end+12)!==end) throw Error("Invalid ZIP length");
  for (let i=0;i<short(end+8);i++) {
    if (pos+46>end || local+30>start || long(pos)!==0x02014b50 || long(local)!==0x04034b50 ||
        long(pos+42)!==local || short(pos+8)!==0x800 || short(pos+10)!==8 ||
        long(pos+30) || short(pos+34) || short(local+28)) throw Error("Invalid ZIP header");
    const length = short(pos+28), offset = local+30+length, compressed = long(pos+20);
    if (offset+compressed>start || pos+46+length>end ||
        !new Uint8Array(buffer,pos+6,24).every((v,j)=>v===view.getUint8(local+4+j)) ||
        !new Uint8Array(buffer,pos+46,length).every((v,j)=>v===view.getUint8(local+30+j)))
      throw Error("ZIP headers disagree");
    const path = decoder.decode(new Uint8Array(buffer,pos+46,length));
    const key = path.normalize().toLowerCase();
    if (names.has(key) || (path!=="complete.json" && !/^(data|config)\//.test(path)) ||
        /[\\:\x00-\x1f]/.test(path) || path.split("/").some(p=>!p || /[. ]$/.test(p) || p.trim()!==p))
      throw Error("Unsafe or duplicate ZIP path");
    names.add(key);
    entries.set(path,{size:long(pos+24),crc:long(pos+16),body:new Uint8Array(buffer,offset,compressed)});
    local=offset+compressed;
    pos+=46+length;
  }
  if (pos!==end || local!==start || !entries.has("complete.json")) throw Error("Incomplete ZIP");
  return entries;
}

async function inflate({body,size,crc}) {
  // Gzip framing makes the browser verify both CRC32 and uncompressed length.
  const trailer = new DataView(new ArrayBuffer(8));
  trailer.setUint32(0,crc,true);
  trailer.setUint32(4,size,true);
  const stream = new Blob([Uint8Array.of(31,139,8,0,0,0,0,0,0,255),body,trailer])
    .stream().pipeThrough(new DecompressionStream("gzip"));
  const reader=stream.getReader();
  const chunks=[];
  let total=0;
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    total+=value.length;
    if (total>size) {await reader.cancel();throw Error("ZIP entry exceeds declared size");}
    chunks.push(value);
  }
  if (total!==size) throw Error("Wrong extracted size");
  return new Blob(chunks).arrayBuffer();
}

async function openZip(adapter,root,info,expected) {
  const path=root+"/.backups/"+info.name;
  if (!await adapter.exists(path)) throw Error("Missing backup: "+info.name);
  const buffer=await adapter.readBinary(path);
  const hash=await digest(buffer);
  if ((expected && expected!==hash) || (!info.legacy && !info.base && !hash.startsWith(info.checksum)))
    throw Error("ZIP checksum mismatch: "+info.name);
  const entries=directory(buffer);
  const meta=JSON.parse(decoder.decode(await inflate(entries.get("complete.json"))));
  entries.delete("complete.json");
  if (meta.created!==info.created || !Array.isArray(meta.files) || meta.files.length!==entries.size ||
      (meta.version!==undefined && meta.version!==2) ||
      (info.legacy ? meta.kind!==undefined : (meta.kind!==(info.base?"increment":"full") ||
       meta.base!==info.base || !meta.history_sha256?.startsWith(info.history) ||
       (info.base && !/^[a-f0-9]{64}$/.test(meta.base_sha256)))))
    throw Error("Invalid backup manifest or base reference");
  for (const file of meta.files) {
    const entry=entries.get(file.path);
    if (!entry || entry.file || entry.size!==file.size || (info.base && imported(file)) ||
        (meta.version===2 && !/^[a-f0-9]{64}$/.test(file.sha256))) throw Error("Invalid inventory: "+file.path);
    entry.file=file;
  }
  return {entries,meta};
}

function partitions(manifest,kind,count,limit) {
  if (count===undefined) return kind==="cards" ? manifest.partitions : [];
  if (!Number.isSafeInteger(count) || count<0 || count>limit) throw Error("Invalid partition count");
  const dir=manifest.catalog_layout==="flat"?kind:
    (manifest.catalog_layout==="split"?kind:"imports")+"/"+manifest.revision;
  return Array.from({length:count},(_,i)=>dir+"/"+kind+"-"+String(i).padStart(5,"0")+".json");
}

// Verify the logical restore set, keeping only one inflated file at a time.
export async function verifyBackup(adapter,root,name,progress=()=>{},save) {
  if (!globalThis.DecompressionStream) throw Error("Browser decompression support required");
  const info=backupInfo(name);
  if (!info) throw Error("Unknown backup filename");
  const {entries,meta}=await openZip(adapter,root,info);
  if (info.base) {
    const base=await openZip(adapter,root,backupInfo(info.base),meta.base_sha256);
    if (base.meta.history_sha256!==meta.history_sha256) throw Error("Wrong imported history");
    for (const [path,entry] of base.entries) if (imported(entry.file)) entries.set(path,entry);
  }
  const history=[], ids=new Set(), notes=new Set(), refs=new Set(), configs=new Set();
  let done=0, bytes=0;
  async function read(path,parse) {
    const entry=entries.get(path);
    if (!entry) throw Error("Missing or repeated file: "+path);
    entries.delete(path);
    try {
      const data=await inflate(entry);
      const hash=await digest(data);
      if (entry.file.sha256 && hash!==entry.file.sha256) throw Error("SHA-256 mismatch");
      if (imported(entry.file)) history.push([path,hash]);
      const value=parse?.(decoder.decode(data));
      if (save) await save(path,data,hash);
      bytes+=data.byteLength;
      done++;
      progress(done,done+entries.size,"Verifying");
      return value;
    } catch(e) {throw Error(path+": "+e.message);}
  }
  const manifest=await read("data/manifest.json",JSON.parse);
  if (![1,2].includes(manifest.format_version) || !manifest.import_id ||
      ![undefined,"flat","split"].includes(manifest.catalog_layout)) throw Error("Invalid SRS manifest");
  const parts={};
  for (const [key,path] of Object.entries(CONFIGURATION_FILES)) parts[key]=await read(path,JSON.parse);
  composeStudyDocuments(parts);
  for (const kind of ["notes","cards"]) {
    const count=kind==="cards"?manifest.partition_count:manifest.note_partition_count;
    for (const path of partitions(manifest,kind,count,entries.size)) {
      const rows=await read("data/"+path,JSON.parse);
      if (!Array.isArray(rows)) throw Error("Invalid partition: "+path);
      const seen=kind==="cards"?ids:notes;
      for (const row of rows) {
        if (typeof row?.id!=="string" || !row.id || seen.has(row.id)) throw Error("Invalid or duplicate ID in "+path);
        seen.add(row.id);
        if (kind==="cards") {
          if (manifest.note_partition_count!==undefined && !notes.has(row.note_id)) throw Error("Missing note for "+row.id);
          if (row.baseline) validateState(row.baseline);
        }
      }
    }
  }
  for (const path of entries.keys()) {
    if (/^data\/reviews\/.*\.jsonl$/.test(path)) {
      await read(path,text=>{
        for (const line of text.split("\n")) if (line.trim()) {
          const event=validateEvent(JSON.parse(line),manifest.import_id);
          if (event.scheduler_config_id) refs.add(event.scheduler_config_id);
        }
      });
    } else if (path.startsWith("data/scheduler-configs/") && path.endsWith(".json")) {
      const id=path.split("/").pop().slice(0,-5);
      await verifySchedulerConfig(id,await read(path,text=>text));
      configs.add(id);
    } else await read(path,path.endsWith(".json")?JSON.parse:undefined);
  }
  for (const ref of refs) if (!configs.has(ref)) throw Error("Missing scheduler configuration: "+ref);
  history.sort(([a],[b])=>a<b?-1:a>b?1:0);
  if (!info.legacy && await digest(new TextEncoder().encode(JSON.stringify(history)))!==meta.history_sha256)
    throw Error("Imported reviews checksum mismatch");
  return {files:done,bytes,cards:ids.size,created:meta.created,base:info.base,checksums:meta.version===2};
}
