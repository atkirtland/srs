import { backupStore, digest } from "./backup.js";
import { backupInfo, listBackups, verifyBackup } from "./backup-reader.js";

export async function deleteBackup(adapter,root,name) {
  if (!backupInfo(name)) throw Error("Unknown backup");
  if ((await listBackups(adapter,root)).some(item=>item.base===name))
    throw Error("Keep this full backup while increments depend on it.");
  await adapter.remove(root+"/.backups/"+name);
}

const journal = root=>root+"/.backups/.srs-restore";
const folders = ["config","data"];

// Only the swap phase has a journal. The presence of old/<folder> means
// that original has moved and must be put back. Rollback itself is resumable.
export async function recoverRestore(adapter,root) {
  const work=journal(root);
  if (!adapter || !await adapter.exists(work)) return false;
  if (!await adapter.exists(work+"/swap-v1") || !await adapter.exists(work+"/old") || !await adapter.exists(work+"/next"))
    throw Error("Incomplete restore journal. Keep "+work+" for manual recovery.");
  for (const folder of folders) {
    const original=work+"/old/"+folder, live=root+"/"+folder, staged=work+"/next/"+folder;
    if (!await adapter.exists(original)) continue;
    if (await adapter.exists(live)) {
      if (await adapter.exists(staged)) throw Error("Restore conflict. Preserve "+work+" and pause sync.");
      await adapter.rename(live,staged);
    }
    await adapter.rename(original,live);
  }
  const abandoned=work+"-cancelled-"+crypto.randomUUID();
  await adapter.rename(work,abandoned);
  await adapter.rmdir(abandoned,true);
  return true;
}

export async function restoreBackup(adapter,root,name,{progress,confirm,invalidate}) {
  const work=journal(root), stage=work+"-stage-"+crypto.randomUUID();
  if (await adapter.exists(work)) throw Error("Reopen the reviewer to recover an interrupted restore.");
  await adapter.mkdir(stage);
  let prepared=false;
  try {
    await adapter.mkdir(stage+"/old");
    await adapter.mkdir(stage+"/next");
    const dirs=new Set();
    const snapshot=await verifyBackup(adapter,root,name,progress,async(path,bytes,hash)=>{
      let dir=stage+"/next";
      for (const part of path.split("/").slice(0,-1)) {
        dir+="/"+part;
        if (!dirs.has(dir)) {await adapter.mkdir(dir);dirs.add(dir);}
      }
      const target=stage+"/next/"+path;
      if (await adapter.exists(target)) throw Error("Conflicting restore paths");
      await adapter.writeBinary(target,bytes);
      if (await digest(await adapter.readBinary(target))!==hash) throw Error("Staged file differs");
    });
    if (!await confirm(snapshot)) return null;
    const safety=await backupStore(adapter,root,(done,total)=>progress(done,total,"Saving safety backup"),true,true);
    await adapter.mkdir(stage+"/swap-v1");
    await invalidate();
    progress(0,2,"Restoring");
    await adapter.rename(stage,work);
    prepared=true;
    const finished=work+"-finished-"+crypto.randomUUID();
    try {
      for (const [i,folder] of folders.entries()) {
        await adapter.rename(root+"/"+folder,work+"/old/"+folder);
        await adapter.rename(work+"/next/"+folder,root+"/"+folder);
        const required=folder==="config"?"profiles.json":"manifest.json";
        if (!await adapter.exists(root+"/"+folder+"/"+required) ||
            !await adapter.exists(work+"/old/"+folder+"/"+required))
          throw Error("Could not confirm folder replacement: "+folder);
        progress(i+1,2,"Restoring");
      }
      // Moving the journal is the commit point. Never roll back after this.
      await adapter.rename(work,finished);
    } catch (error) {
      try {await recoverRestore(adapter,root);}
      catch (rollback) {
        throw Object.assign(Error("Restore interrupted. Keep sync paused and reopen the reviewer. Safety backup: "+safety+". "+rollback.message),{interrupted:true});
      }
      throw Error("Original data restored. "+error.message);
    }
    let cleanup="";
    try {await adapter.rmdir(finished,true);}
    catch {cleanup=" Temporary files remain in "+finished;}
    return {safety,cleanup};
  } finally {
    if (!prepared && await adapter.exists(stage)) await adapter.rmdir(stage,true);
  }
}
