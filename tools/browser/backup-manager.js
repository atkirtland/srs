import { backupStore } from "./backup.js";
import { withStoreLock } from "./browser-core.js";
import { listBackups, verifyBackup } from "./backup-reader.js";
import { deleteBackup, restoreBackup } from "./backup-restore.js";

const size=bytes=>(bytes/1048576).toFixed(2)+" MiB";
const time=stamp=>new Date(stamp).toLocaleString();

export function installBackupManager(ctx,clearIndexes) {
  const {backupPanel:panel,api,root,identity}=ctx;
  const adapter=()=>api.vault.adapter;
  const title=panel.createDiv({cls:"srs-backup-title"});
  title.createEl("strong",{text:"Backup manager"});
  const backup = title.createEl("button",{text:"Backup",attr:{title:"Save an increment or create a full ZIP if a matching base is unavailable."}});
  const fullBackup = title.createEl("button",{text:"Full backup",attr:{title:"Create a standalone ZIP of all saved SRS data and configuration."}});
  const refresh=title.createEl("button",{text:"Refresh list"});
  const close=title.createEl("button",{text:"Close"});
  function showManager(open) {
    panel.hidden=!open;
    ctx.host.setAttribute("data-backups",String(open));
    if (open) {
      panel.scrollTop=0;
      close.focus?.();
    } else {
      generation++;
      ctx.toolBody.parentElement?.querySelector("summary")?.focus();
    }
  }
  close.onclick=()=>showManager(false);
  const saveStatus=panel.createDiv({attr:{role:"status"}});
  const status=panel.createDiv({attr:{role:"status"}});
  const rows=panel.createDiv();
  ctx.backupManager.onclick=()=>{ctx.closeTools();showManager(true);return render();};
  refresh.onclick=()=>{if(!ctx.busy)return render();};
  let generation=0;
  async function render() {
    const token=++generation;
    rows.empty();
    status.textContent="Loading backups…";
    try {
      const items=await listBackups(adapter(),root);
      if (token!==generation) return;
      status.textContent=items.length?"Verify checks the saved snapshot. Restore also verifies before asking for confirmation.":"No saved backups.";
      for (const item of items) {
        const stat=await adapter().stat(root+"/.backups/"+item.name);
        if (token!==generation) return;
        const row=rows.createDiv({cls:"srs-backup-row"});
        const details=row.createDiv({cls:"srs-backup-details"});
        details.createEl("strong",{text:(item.base?"Incremental":"Full")+" · "+time(item.created)+(stat?" · "+size(stat.size):"")});
        details.createDiv({cls:"srs-muted",text:item.name});
        const result=details.createDiv({attr:{role:"status"},text:"Not checked"});
        const actions=row.createDiv({cls:"srs-backup-actions"});
        for (const action of ["Verify","Restore","Delete"]) {
          const button=actions.createEl("button",{text:action});
          if (action==="Delete" && items.some(other=>other.base===item.name)) {
            button.disabled=true;
            button.title="Required by incremental backups";
            details.createDiv({text:"Keep this full ZIP for its increments."});
          }
          button.onclick=()=>run(action,item,result);
        }
      }
    } catch(e) {status.textContent="Cannot list backups. "+e.message;}
  }
  let cancelPrompt;
  ctx.component.register(()=>cancelPrompt?.());
  function ask(title,lines,action) {
    if (ctx.disposed) return false;
    const dialog=ctx.host.createEl("dialog",{cls:"srs-backup-confirm",attr:{"aria-label":title}});
    dialog.createEl("h3",{text:title});
    for (const text of lines.filter(Boolean)) dialog.createEl("p",{text});
    return new Promise(resolve=>{
      const finish=value=>{
        cancelPrompt=null;
        dialog.close();
        dialog.remove();
        resolve(value);
      };
      cancelPrompt=()=>finish(false);
      dialog.oncancel=event=>{event.preventDefault();finish(false);};
      dialog.createEl("button",{text:"Cancel",attr:{autofocus:""}}).onclick=cancelPrompt;
      dialog.createEl("button",{text:action,cls:"mod-warning"}).onclick=()=>finish(true);
      dialog.showModal();
    });
  }
  async function run(action,item,result) {
    if (ctx.busy || ctx.checking) {status.textContent="Wait for the reviewer to finish and retry.";return;}
    if (action==="Restore" && (ctx.managerDirty || ctx.reviewing)) {
      status.textContent="Finish reviewing and save or discard edits before restoring.";return;
    }
    ctx.busy=true;
    ctx.host.inert=true;
    ctx.backupManager.disabled=close.disabled=refresh.disabled=true;
    const progress=(n,total,label)=>{result.textContent=label+" "+n+" of "+total+"…";};
    try {
      await withStoreLock(identity,async()=>{
        if (action==="Delete") {
          if (!await ask("Permanently delete backup?",[item.name],"Delete backup")) return;
          await deleteBackup(adapter(),root,item.name);
          await render();
          return;
        }
        result.textContent="Reading backup…";
        if (action==="Verify") {
          const snapshot=await verifyBackup(adapter(),root,item.name,progress);
          result.textContent="Verified "+snapshot.files+" files · "+snapshot.cards+" cards · "+
            (snapshot.checksums?"SHA-256":"Older ZIP, no per-file SHA-256")+(snapshot.base?" · Includes base history":"");
          return;
        }
        const restored=await restoreBackup(adapter(),root,item.name,{
          progress,invalidate:async()=>{
            if (ctx.disposed) throw Error("Reviewer closed before restore");
            await clearIndexes();
          },
          confirm:s=>ask("Restore "+time(s.created)+"?",[
            item.name,s.base?"Uses "+s.base:"",
            s.files+" files · "+size(s.bytes)+" · "+s.cards+" cards",
            s.checksums?"":"Older ZIP without per-file SHA-256 checksums.",
            "Pause sync and close other reviewers first. This replaces all saved SRS data and configuration, including newer reviews. A full safety backup will be saved first.",
            "Keep Obsidian open until finished. Continue?"
          ],"Restore backup")
        });
        if (!restored) {result.textContent="Restore cancelled. No live files changed.";return;}
        stop("Restored. Restart Obsidian to rebuild the index before resuming sync. Safety backup saved at "+restored.safety+"."+restored.cleanup);
      });
    } catch (e) {
      if (e.interrupted) stop(e.message);
      else result.textContent=action+" failed. "+e.message;
    } finally {
      if (!ctx.disposed) {
        ctx.host.inert=false;
        ctx.busy=false;
        ctx.backupManager.disabled=close.disabled=refresh.disabled=false;
        if (ctx.pending) ctx.scheduleRefresh();
      }
    }
  }
  function stop(text) {
    ctx.liveViews.get(ctx.liveKey)?.dispose();
    ctx.dv.container.createDiv({text,attr:{role:"status"}});
  }
  backup.onclick=()=>runBackup(false);
  fullBackup.onclick=()=>runBackup(true);
  async function runBackup(full){
    if(ctx.busy)return;
    const status=saveStatus;
    ctx.busy=true;
    refresh.disabled=close.disabled=fullBackup.disabled=backup.disabled=true;
    status.textContent="Checking saved SRS files…";
    try {
      const path=await withStoreLock(identity,()=>backupStore(adapter(),root,(done,total,label="Backing up")=>{
        status.textContent=`${label} ${done} of ${total} files…`;
      },full));
      status.textContent=`${path.includes("-inc-")?"Incremental":"Full"} backup saved at ${path}`;
      await render();
    } catch(error) {
      status.textContent=`Backup failed. ${error.message||error}`;
    } finally {
      refresh.disabled=close.disabled=fullBackup.disabled=backup.disabled=false;
      ctx.busy=false;
    }
  }
}
