    const maintenanceVersions=globalThis.__srsMaintenanceVersions||(globalThis.__srsMaintenanceVersions=new WeakMap());
    if(!maintenanceVersions.has(api.vault)){
      const versions=new Map();maintenanceVersions.set(api.vault,versions);
      for(const name of ['create','modify','delete','rename'])api.vault.on(name,(file,oldPath)=>{if(file?.path)versions.set(file.path,(versions.get(file.path)||0)+1);if(oldPath)versions.set(oldPath,(versions.get(oldPath)||0)+1);});
    }
    const sourceVersions=maintenanceVersions.get(api.vault);
    let maintenanceActive=false,maintenanceCancelled=false,maintenanceDialogCancel=null;
    const refreshCardsButton=toolBody.createEl('button',{text:'Refresh cards'});
    const pruneSourcesButton=toolBody.createEl('button',{text:'Prune missing sources'});
    const cancelMaintenanceButton=toolBody.createEl('button',{text:'Cancel maintenance'});cancelMaintenanceButton.hidden=true;
    cancelMaintenanceButton.onclick=()=>{maintenanceCancelled=true;maintenanceDialogCancel?.();};
    async function maintenanceDialog(title,render){
      if(disposed||maintenanceCancelled)return null;
      const dialog=host.createDiv({cls:'srs-maintenance-dialog',attr:{role:'dialog','aria-modal':'true','aria-label':title}});
      dialog.createEl('h3',{text:title});
      return new Promise(resolve=>{let finished=false;const finish=value=>{if(finished)return;finished=true;maintenanceDialogCancel=null;dialog.remove();resolve(value);};maintenanceDialogCancel=()=>finish(null);render(dialog,finish);});
    }
    async function runMaintenance(prune,sourcePath=null){
      if(busy||checking||managerDirty||maintenanceActive)return;
      maintenanceActive=true;maintenanceCancelled=false;busy=true;let maintenanceCache;
      const buttons=[...host.querySelectorAll('button,select,input,textarea')],disabled=buttons.map(b=>b.disabled);
      buttons.forEach(b=>b.disabled=true);cancelMaintenanceButton.disabled=false;cancelMaintenanceButton.hidden=false;
      try{
        await withStoreLock(identity,async()=>{
          maintenanceCache=await MaintenanceCache.open(identity);
          const io={...store,
            files:()=>api.vault.getFiles().map(f=>({path:f.path,file:true,mtime:f.stat.mtime,size:f.stat.size,version:sourceVersions.get(f.path)||0})),
            stat:path=>{const f=api.vault.getAbstractFileByPath(path);return f?{path,file:!!f.stat,mtime:f.stat?.mtime,size:f.stat?.size,version:sourceVersions.get(path)||0}:null;},
            metadata:async(path,text)=>maintenanceMetadata(path,text),
            replace:async(path,expected,replacement)=>{
              if(disposed||maintenanceCancelled)throw Error('Maintenance cancelled');
              const file=api.vault.getAbstractFileByPath(path);if(!file)throw Error(`Source unavailable: ${path}`);
              if(!api.vault.process)throw Error('This Obsidian version does not support safe source updates');
              await api.vault.process(file,current=>{if(current!==expected)throw Error(`Source changed: ${path}`);return replacement;});
            }
          };
          const engine=new CardMaintenance(io,root,maintenanceCache,{
            sourcePath,
            cancelled:()=>disposed||maintenanceCancelled,
            progress:stats=>{notice.textContent=`Scanning ${stats.path} · ${stats.parsed_files} parsed · ${stats.reused_files} reused`;},
            chooseMapping:plan=>maintenanceDialog(`${plan.old_type} → ${plan.new_type}`, (dialog,finish)=>{
              dialog.createEl('p',{text:`${plan.notes} notes, ${plan.cards} existing cards. Unmapped destination templates create new cards.`});
              const selectors=new Map();for(const key of plan.old_templates){const row=dialog.createDiv();row.createEl('span',{text:key+' → '});const select=row.createEl('select');select.createEl('option',{value:'',text:'Retire (keep history)'});for(const target of plan.new_templates)select.createEl('option',{value:target,text:target});selectors.set(key,select);}
              const error=dialog.createEl('p');const apply=dialog.createEl('button',{text:'Apply mapping to these notes'});
              apply.onclick=()=>{const mapping=Object.fromEntries([...selectors].map(([key,select])=>[key,select.value||null])),targets=Object.values(mapping).filter(Boolean);if(new Set(targets).size!==targets.length){error.textContent='Each destination may be used once.';return;}finish(mapping);};
              dialog.createEl('button',{text:'Cancel'}).onclick=()=>finish(null);
            })
          });
          const plan=await engine.plan(prune);
          if(prune){const confirmed=await maintenanceDialog('Prune missing sources',(dialog,finish)=>{
            dialog.createEl('p',{text:`${plan.result.removable_cards} cards and ${plan.result.removable_notes} notes removable. ${plan.result.protected_cards.length} cards protected.`});
            for(const [label,records]of [['Removable',plan.result.cards],['Protected',plan.result.protected_cards]]){const details=dialog.createEl('details');details.createEl('summary',{text:label});for(const record of records){const row=details.createDiv();row.createEl('span',{text:`${record.rule} · ${record.card_id} `});if(record.source)row.createEl('a',{text:'Open source',href:`obsidian://open?vault=${encodeURIComponent(api.vault.getName())}&file=${encodeURIComponent(record.source)}`,attr:{target:'_blank',rel:'noopener'}});}}
            if(plan.result.removable_cards)dialog.createEl('button',{text:'Remove these cards and notes'}).onclick=()=>finish(true);
            dialog.createEl('button',{text:'Close'}).onclick=()=>finish(false);
          });if(!confirmed)return;}
          const result=await engine.apply(plan);notice.textContent=JSON.stringify(result);
          sessionCache.invalidate();reviewFiles=null;cache.clear();
          // Syncing one file keeps other cards' rendered content, so content search still covers them.
          if(sourcePath){for(const [id,card] of contentCache)if(cardDependsOnPath(card,sourcePath)){contentCache.delete(id);metadataCache.delete(id);}}
          else{contentCache.clear();metadataCache.clear();}
          candidateSources.clear();taxonomy=null;presidents=null;runtimeDirty=true;catalogDirty=true;indexDirty=true;invalidateScanProgress();sourceGeneration++;resetQueues();
          maintenanceResult=maintenanceSummary(result,{sourcePath,prune});
          maintenanceIssues=result.issues||[];maintenanceSkipped=skippedByTemplate(result.skipped);
        });
      }catch(error){maintenanceResult=error.message;}
      finally{maintenanceCache?.close();maintenanceActive=false;busy=false;cancelMaintenanceButton.hidden=true;buttons.forEach((b,i)=>b.disabled=disabled[i]);pending=false;if(!disposed){await guardedDraw();notice.textContent=maintenanceResult||'Maintenance closed.';
        if(maintenanceIssues.length){const details=notice.createEl('details');details.createEl('summary',{text:`${maintenanceIssues.length} source issues`});for(const issue of maintenanceIssues)details.createEl('p',{text:`${issue.rule} · ${issue.path}: ${issue.error}`});}
        if(maintenanceSkipped.length){const details=notice.createEl('details');details.createEl('summary',{text:'Skipped by template filters (when)'});
          for(const {template,paths}of maintenanceSkipped){const group=details.createEl('details');group.createEl('summary',{text:`${template} · ${paths.length} notes`});
            for(const path of paths)group.createDiv().createEl('a',{text:path}).onclick=()=>api.workspace.openLinkText(path,"","tab");}}
      }maintenanceResult='';maintenanceIssues=[];maintenanceSkipped=[];}
    }
    let maintenanceResult='',maintenanceIssues=[],maintenanceSkipped=[];
    refreshCardsButton.onclick=()=>runMaintenance(false);pruneSourcesButton.onclick=()=>runMaintenance(true);
