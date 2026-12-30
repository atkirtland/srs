// Use the vault adapter so backups include files outside Obsidian's index.
async function inventory(adapter, root) {
  const entries = [];
  async function visit(folder) {
    const { files, folders } = await adapter.list(folder);
    for (const path of files) {
      const stat = await adapter.stat(path);
      if (!stat || stat.type !== "file") throw Error(`File changed during backup: ${path}`);
      entries.push({ path: path.slice(root.length + 1), size: stat.size, mtime: stat.mtime });
    }
    for (const child of folders) await visit(child);
  }
  await visit(`${root}/config`);
  await visit(`${root}/data`);
  return entries.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

// ZIP32 with UTF-8 names. Browser gzip provides both the raw DEFLATE stream
// and the CRC-32 needed by ZIP, without loading a desktop-only dependency.
async function zipEntry(path, bytes, modified, offset) {
  const name = new TextEncoder().encode(path);
  if (name.length > 65535 || bytes.byteLength >= 0xffffffff)
    throw Error("Backup entry exceeds ZIP32 limits");
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  const gzip = new Uint8Array(await new Response(stream).arrayBuffer());
  if (gzip[0] !== 31 || gzip[1] !== 139 || gzip[2] !== 8 || gzip[3] !== 0)
    throw Error("Unsupported gzip header");
  const compressed = gzip.subarray(10, -8);
  const stamp = new Date(modified);
  const year = Math.min(2107, Math.max(1980, stamp.getUTCFullYear()));
  function header(central) {
    const length = central ? 46 : 30;
    const data = new Uint8Array(length + name.length);
    const view = new DataView(data.buffer);
    const short = (pos,n) => view.setUint16(pos,n,true);
    const long = (pos,n) => view.setUint32(pos,n,true);
    long(0, central ? 0x02014b50 : 0x04034b50);
    if (central) {
      short(4,20);
      long(42,offset);
    }
    const start = central ? 6 : 4;
    short(start,20);
    short(start+2,0x800);
    short(start+4,8);
    short(start+6,(stamp.getUTCHours()<<11) | (stamp.getUTCMinutes()<<5) | (stamp.getUTCSeconds()>>1));
    short(start+8,((year-1980)<<9) | ((stamp.getUTCMonth()+1)<<5) | stamp.getUTCDate());
    data.set(gzip.subarray(-8,-4),start+10);
    long(start+14,compressed.length);
    long(start+18,bytes.byteLength);
    short(start+22,name.length);
    data.set(name,length);
    return data;
  }
  return {local:header(false), central:header(true), compressed};
}

async function archive(adapter, root, files, created, progress, metadata) {
  const parts = [], directory = [], records = [];
  let offset = 0, directorySize = 0;
  if (files.length + 1 >= 65535) throw Error("Too many files for ZIP32");
  async function add(path, bytes, mtime) {
    const entry = await zipEntry(path,bytes,mtime,offset);
    parts.push(entry.local,entry.compressed);
    directory.push(entry.central);
    offset += entry.local.length + entry.compressed.length;
    directorySize += entry.central.length;
    if (offset + directorySize >= 0xffffffff) throw Error("Backup exceeds ZIP32 limits");
  }
  for (const file of files) {
    const bytes = await adapter.readBinary(`${root}/${file.path}`);
    if (bytes.byteLength !== file.size) throw Error(`File changed during backup: ${file.path}`);
    records.push({...file,sha256:await digest(bytes)});
    await add(file.path,bytes,file.mtime);
    progress(directory.length,files.length);
  }
  await add("complete.json",new TextEncoder().encode(JSON.stringify({created,...metadata,version:2,files:records},null,2)),created);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,directory.length,true);
  end.setUint16(10,directory.length,true);
  end.setUint32(12,directorySize,true);
  end.setUint32(16,offset,true);
  return new Blob([...parts,...directory,end]).arrayBuffer();
}

// Only the imported review logs are shared. Every other file is replaced
// wholesale on restore, so deletions never require replaying earlier increments.
export const imported = file => /^data\/reviews\/anki-.*\.jsonl$/.test(file.path);
export async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
}
async function historyDigest(adapter,root,history,progress) {
  const entries = [];
  for (const file of history) {
    entries.push([file.path,await digest(await adapter.readBinary(`${root}/${file.path}`))]);
    progress(entries.length,history.length,"Checking imported reviews");
  }
  return digest(new TextEncoder().encode(JSON.stringify(entries)));
}

// Bind the full ZIP's filename to both its contents and the imported logs.
// A missing, damaged or obsolete base automatically starts a new family.
async function findBase(adapter,parent,historyHash) {
  const names = (await adapter.list(parent)).files.map(path=>path.split("/").pop())
    .filter(name=>/^srs-full-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[a-f0-9]{16}-[a-f0-9]{16}\.zip$/.test(name));
  const name = names.sort().pop();
  if (!name || name.split("-").at(-2) !== historyHash.slice(0,16)) return null;
  const path = `${parent}/${name}`;
  if (!await adapter.exists(path)) return null;
  const sha256 = await digest(await adapter.readBinary(path));
  return name.endsWith(`-${sha256.slice(0,16)}.zip`) ? {name,sha256} : null;
}

export async function backupStore(adapter, root, progress, full = false, safety = false) {
  if (!globalThis.CompressionStream) throw Error("ZIP backups require browser compression support");
  const files = await inventory(adapter, root);
  for (const required of ["data/manifest.json", "data/weights.json", "config/profiles.json",
    "config/sources.json", "config/cards.json", "config/decks.json", "config/profile-rules.json"]) {
    if (!files.some(file => file.path === required)) throw Error(`Missing ${required}`);
  }
  const created = new Date().toISOString();
  const parent = `${root}/.backups`;
  if (!await adapter.exists(parent)) await adapter.mkdir(parent);
  const history = files.filter(imported);
  const historyHash = await historyDigest(adapter,root,history,progress);
  const base = full || !history.length ? null : await findBase(adapter,parent,historyHash);
  const included = base ? files.filter(file=>!imported(file)) : files;
  const metadata = {...(safety ? {before_restore:crypto.randomUUID()} : {}),kind:base?"increment":"full",base:base?.name ?? null,
    base_sha256:base?.sha256 ?? null,history_sha256:historyHash};
  const bytes = await archive(adapter,root,included,created,progress,metadata);
  const time = created.replace(/:/g,"-");
  const stem = base
    ? `${base.name.slice(0,-4)}-inc-${time}-${crypto.randomUUID().slice(0,8)}`
    : `srs-full-${time}-${historyHash.slice(0,16)}-${(await digest(bytes)).slice(0,16)}`;
  const destination = `${parent}/${stem}.zip`;
  const temp = destination + ".partial";
  if (await adapter.exists(destination) || await adapter.exists(temp)) throw Error("Backup already exists");
  try {
    await adapter.writeBinary(temp,bytes);
    const saved = new Uint8Array(await adapter.readBinary(temp));
    if (saved.length !== bytes.byteLength || !new Uint8Array(bytes).every((byte,i)=>byte===saved[i]))
      throw Error("Backup write verification failed");
    if (JSON.stringify(files) !== JSON.stringify(await inventory(adapter, root)))
      throw Error("SRS files changed during backup. Wait for sync to finish and retry.");
    if (base && !await adapter.exists(`${parent}/${base.name}`))
      throw Error("Full backup disappeared. Retry to create a new full backup.");
    await adapter.rename(temp,destination);
    return destination;
  } catch (error) {
    if (await adapter.exists(temp)) await adapter.remove(temp);
    throw error;
  }
}
