import { csvAddRow, csvDuplicateColumns, csvDuplicates, csvFormFields, csvLayout, csvMissingFields, csvReplaceRow, csvRowSummary, csvRowUid } from "../browser-csv-notes.js";
import { maintenanceFileChoices } from "../browser-maintenance.js";

export function install(ctx) {
    const {api, homepage, dirty, runMaintenance, noteAt, leaveEditor} = ctx;
    Object.assign(ctx, {showAddNotePanel, noteFieldsSection, addNoteTo});
    // Adding and editing notes kept as CSV rows (the row logic is in browser-csv-notes.js).
    // Saving writes the row, then syncs that one file so its cards appear or update at once.
    // noteFormPath: the CSV file the Add note screen adds to (the last one used). It survives
    // the redraw after each save, so several notes can be added in a row.
    let noteFormPath=null,noteFormStatus="",noteFieldsOpen=false;
    // Configured CSV source files: [{path,rules}].
    function csvSourceFiles(){
      const files=api.vault.getFiles().map(f=>({path:f.path,file:true,mtime:f.stat?.mtime,size:f.stat?.size}));
      const byPath=new Map(files.map(f=>[f.path,f]));
      return maintenanceFileChoices(ctx.configuration.source_rules,{files:()=>files,
        stat:path=>byPath.get(path)||(api.vault.getAbstractFileByPath(path)?{path,file:false}:null)}).filter(f=>f.path.toLowerCase().endsWith(".csv"));
    }
    // Rows anywhere in the CSV sources that match `values` on `columns`.
    async function csvDuplicateMatches(values,columns,paths,exclude){
      const files=[];
      for(const path of paths){
        const file=api.vault.getAbstractFileByPath(path);if(!file)continue;
        try{files.push({path,rows:(await noteAt(file)).rows});}catch{}
      }
      return csvDuplicates(values,columns,files,exclude);
    }
    // Writes the file through Obsidian (refusing to save over a concurrent change), then
    // syncs it. Returns false, writing nothing, while another operation is running.
    async function saveCsvNote(path,edit,status){
      if(ctx.busy||ctx.checking||ctx.maintenanceActive)return false;
      const file=api.vault.getAbstractFileByPath(path);if(!file)throw Error(`Missing vault source: ${path}`);
      if(!api.vault.process)throw Error("This Obsidian version does not support safe source updates");
      await api.vault.process(file,edit);dirty.add(path);
      ctx.managerDirty=false;noteFormStatus=status;
      await runMaintenance('sync',{sourcePath:path});
      return true;
    }
    // The form for one CSV file: a box per column. With `uid` it edits that row; without,
    // it adds a row. Discard (edit) or Clear (add) redraws it empty of changes.
    // Returns {changed()}: whether any box differs from the row (for a new note: isn't blank),
    // or null when the form couldn't open.
    async function renderNoteForm(container,{path,ruleIds,uid=null}){
      container.empty();
      const file=api.vault.getAbstractFileByPath(path);
      let layout;
      try{if(!file)throw Error(`Missing vault source: ${path}`);layout=csvLayout(await api.vault.read(file));}
      catch(e){container.createEl("p",{text:e.message,cls:"srs-errors"});return null;}
      const original=uid?layout.rows.find(r=>csvRowUid(r.row)===uid)?.row:{};
      if(!original){container.createEl("p",{text:`This note's row (${uid}) is no longer in ${path}. Sync this file to update the catalog.`,cls:"srs-errors"});return null;}
      const rule=ctx.configuration.source_rules[ruleIds[0]];
      const fields=csvFormFields(layout.columns,rule).filter(f=>!f.identity);
      const keyColumns=[...new Set(ruleIds.flatMap(id=>csvDuplicateColumns(ctx.configuration.source_rules[id])))].filter(c=>layout.columns.includes(c));
      if(noteFormStatus){container.createEl("p",{text:noteFormStatus,cls:"srs-muted",attr:{role:"status"}});noteFormStatus="";}
      const form=container.createDiv({cls:"srs-note-form"}),inputs=new Map();
      for(const field of fields){
        const label=form.createEl("label",{text:field.label+(field.required?" *":"")});
        const input=label.createEl("textarea",{attr:{rows:"1","aria-label":field.label,spellcheck:"false"}});
        input.value=original[field.column]??"";inputs.set(field.column,input);
      }
      const values=()=>Object.fromEntries([...inputs].map(([column,input])=>[column,input.value]));
      const changed=()=>[...inputs].some(([column,input])=>input.value!==(original[column]??""));
      const duplicates=container.createDiv({cls:"srs-attention",attr:{"aria-live":"polite"}});
      const status=container.createEl("p",{cls:"srs-muted",attr:{role:"status"}});
      const buttons=container.createDiv();
      const save=buttons.createEl("button",{text:uid?"Save note":"Add note",cls:"mod-cta"});
      buttons.createEl("button",{text:uid?"Discard note changes":"Clear fields"}).onclick=()=>{
        ctx.managerDirty=false;renderNoteForm(container,{path,ruleIds,uid});};
      // Duplicates are checked against every CSV source, so a word kept in another list shows too.
      let sourcePaths=null,checkTimer=null,checkToken=0,confirmed=false;
      const check=async()=>{
        const token=++checkToken;
        const found=await csvDuplicateMatches(values(),keyColumns,sourcePaths??=csvSourceFiles().map(f=>f.path),uid?{path,uid}:null);
        if(token!==checkToken)return found;
        duplicates.empty();
        if(found.length){
          duplicates.createEl("h5",{text:`Possible duplicate${found.length===1?"":"s"} (same ${keyColumns.join(", ")})`});
          for(const match of found.slice(0,10))duplicates.createEl("p",{text:`${match.path} · ${csvRowSummary(match.row)}`});
          if(found.length>10)duplicates.createEl("p",{text:`…and ${found.length-10} more`,cls:"srs-muted"});
        }
        return found;
      };
      for(const [column,input] of inputs)input.oninput=()=>{
        // Erasing everything typed leaves nothing unsaved, so navigation is free again.
        ctx.managerDirty=changed();confirmed=false;save.textContent=uid?"Save note":"Add note";status.textContent=ctx.managerDirty?"Unsaved changes":"";
        if(keyColumns.includes(column)){clearTimeout(checkTimer);checkTimer=setTimeout(check,250);}
      };
      save.onclick=async()=>{
        const current=values(),missing=csvMissingFields(fields,current);
        if(missing.length){status.textContent=`Fill in: ${missing.join(", ")}`;return;}
        if(uid&&fields.every(f=>current[f.column]===(original[f.column]??""))){ctx.managerDirty=false;status.textContent="No changes to save.";return;}
        clearTimeout(checkTimer);const found=await check();
        if(found.length&&!confirmed){confirmed=true;save.textContent=uid?"Save anyway":"Add anyway";
          status.textContent="This note may already exist. Check the matches above, or save it anyway.";return;}
        const name=csvRowSummary(current,1)||"note";
        try{
          const saved=uid?await saveCsvNote(path,text=>csvReplaceRow(text,uid,current),`Saved “${name}”.`)
            :await saveCsvNote(path,text=>csvAddRow(text,{...current,srs_note_id:crypto.randomUUID()}),`Added “${name}” to ${path}.`);
          if(!saved)status.textContent="Wait for the current operation to finish, then save again.";
        }catch(e){status.textContent=e.message;}
      };
      if(!uid)inputs.values().next().value?.focus?.();
      return {changed};
    }
    // The Add note screen (top bar): a picker of CSV files and the form for the chosen one.
    async function showAddNotePanel(){
      const editor=homepage.createDiv({cls:"srs-card-editor srs-add-note"});
      editor.createEl("h2",{text:"Add note"});
      const files=csvSourceFiles();
      if(!files.length){editor.createEl("p",{text:"No CSV source files are configured in config/sources.json.",cls:"srs-muted"});return;}
      if(!files.some(f=>f.path===noteFormPath))noteFormPath=files[0].path;
      const picker=editor.createEl("label",{text:"File "}).createEl("select",{attr:{"aria-label":"CSV file to add the note to"}});
      for(const file of files)picker.createEl("option",{value:file.path,text:`${file.path} (${file.rules.join(", ")})`});
      picker.value=noteFormPath;
      // Switching files clears the form: at once when it's blank, else after confirming.
      const confirmSwitch=editor.createDiv({cls:"srs-attention",attr:{role:"alert"}});confirmSwitch.hidden=true;
      const body=editor.createDiv();let form=null;
      const render=async()=>{ctx.managerDirty=false;confirmSwitch.hidden=true;confirmSwitch.empty();
        form=await renderNoteForm(body,{path:noteFormPath,ruleIds:files.find(f=>f.path===noteFormPath).rules});};
      picker.onchange=()=>{
        const target=picker.value;if(target===noteFormPath)return;
        if(!form?.changed()){noteFormPath=target;render();return;}
        picker.value=noteFormPath;confirmSwitch.empty();confirmSwitch.hidden=false;
        confirmSwitch.createEl("p",{text:`Switch to ${target}? The fields you've filled in will be cleared.`});
        confirmSwitch.createEl("button",{text:"Clear fields and switch",cls:"mod-warning"}).onclick=()=>{noteFormPath=target;picker.value=target;render();};
        confirmSwitch.createEl("button",{text:"Keep editing"}).onclick=()=>{confirmSwitch.hidden=true;confirmSwitch.empty();};
      };
      await render();
    }
    // A CSV card's fields, editable in the card editor. Opening the section once keeps it
    // open for the next card.
    function noteFieldsSection(editor,card){
      const path=card.source?.path;
      if(!path?.toLowerCase().endsWith(".csv")||!ctx.configuration.source_rules[card.group])return;
      const section=editor.createEl("details",{cls:"srs-note-fields"});section.createEl("summary",{text:"Note fields"});
      let filled=false;const fill=()=>{if(filled)return;filled=true;renderNoteForm(section.createDiv(),{path,ruleIds:[card.group],uid:card.note_uid});};
      section.open=noteFieldsOpen;if(section.open)fill();
      section.ontoggle=()=>{noteFieldsOpen=section.open;if(section.open)fill();};
    }
    // Opens the Add note screen for `path` (from Sources).
    function addNoteTo(path){
      if(!leaveEditor())return;
      noteFormPath=path;ctx.panel="add";ctx.managing=false;ctx.onDemand=null;ctx.guardedDraw();
    }
}
