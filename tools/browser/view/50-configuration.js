import { field, profileManager, saveDocuments, sourceEditor } from "../configuration-editor.js";
import { matchesStudyFilter, validateStudyFilter } from "../browser-study.js";
import { filterToQuery, parseQuery, queryToFilter } from "../browser-query.js";
import { maintenanceFileChoices } from "../browser-maintenance.js";

export function install(ctx) {
    const {
      api, homepage, notice, root, runMaintenance,
      message, browserStudyCard, frontmatterCache, queryHelp, queryInput,
      addNoteTo
    } = ctx;
    Object.assign(ctx, {showConfiguration});
    let sourceSearchQuery="";const expandedSources=new Set();
    const SYNC_TOOLTIP="Add new cards, retire cards their notes and templates no longer generate, and restore retired cards that are generated again. Keeps schedules and review history.";
    const DELETE_RETIRED_TOOLTIP="Permanently delete retired cards. Shows a preview first; cards with review history and notes still in your vault are only deleted if you select them.";
    function showConfiguration(section,available){
      if(section==="deck"){showDeckEditor(available);return;}
      homepage.createEl("h2",{text:section==="profiles"?"Scheduling profiles":"Sources"});
      homepage.createEl("button",{text:ctx.panel==="profiles"?"Open scheduling profiles":"Open source rules"}).onclick=()=>api.workspace.openLinkText(`${root}/${ctx.panel==="profiles"?"config/profiles.json":"config/sources.json"}`,"","tab");
      if(section==="sources"){
        const actions=homepage.createDiv({cls:"srs-source-actions"});
        actions.createEl("button",{text:"New source"}).onclick=()=>sourceEditor(ctx);
        actions.createEl("button",{text:"Sync all",attr:{title:SYNC_TOOLTIP}}).onclick=()=>runMaintenance('sync');
        actions.createEl("button",{text:"Delete retired…",attr:{"aria-label":"Delete retired cards in all sources",title:DELETE_RETIRED_TOOLTIP}}).onclick=()=>runMaintenance('delete');
        const filters=homepage.createDiv({cls:"srs-card-filters"});
        const search=filters.createEl("input",{type:"search",value:sourceSearchQuery,placeholder:"Search source files or rules…",attr:{"aria-label":"Search source files or rules"}});
        homepage.createEl("p",{text:"Sync matches cards to your notes and templates: it adds new cards, retires cards that are no longer generated, and restores retired cards that are generated again. Schedules and review history are kept.",cls:"srs-muted"});
        homepage.createEl("p",{text:"Create your own Markdown notes, Markdown blocks, or CSV files in your vault at the paths you configure here.",cls:"srs-muted"});
        const results=homepage.createDiv({attr:{role:"status"}}),rulesList=homepage.createDiv({cls:"srs-source-rules"});
        let choices;
        const getChoices=()=>{
          if(!choices){
            const files=api.vault.getFiles().map(f=>({path:f.path,file:true,mtime:f.stat.mtime,size:f.stat.size}));
            const byPath=new Map(files.map(f=>[f.path,f]));
            choices=maintenanceFileChoices(ctx.configuration.source_rules,{
              files:()=>files,stat:path=>byPath.get(path)||(api.vault.getAbstractFileByPath(path)?{path,file:false}:null)
            });
          }return choices;
        };
        function fileRows(container,files){
          let offset=0,more;
          const page=()=>{
            more?.remove();
            for(const file of files.slice(offset,offset+30)){
              const row=container.createDiv({cls:"srs-source-file"});
              const link=row.createEl("a",{text:file.path,href:`obsidian://open?vault=${encodeURIComponent(api.vault.getName())}&file=${encodeURIComponent(file.path)}`,attr:{target:"_blank",rel:"noopener"}});
              link.onclick=event=>{event.preventDefault();api.workspace.openLinkText(file.path,"","tab");};
              row.createEl("button",{text:"Sync",attr:{"aria-label":`Sync ${file.path}`}}).onclick=()=>runMaintenance('sync',{sourcePath:file.path});
              if(file.path.toLowerCase().endsWith(".csv"))row.createEl("button",{text:"Add note",attr:{"aria-label":`Add a note to ${file.path}`}}).onclick=()=>addNoteTo(file.path);
            }
            offset+=30;
            if(offset<files.length){more=container.createEl("button",{text:`Show more (${files.length-offset} remaining)`});more.onclick=page;}
          };page();
        }
        function renderSources(){
          results.empty();rulesList.empty();
          const terms=sourceSearchQuery.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
          const matches=text=>terms.every(term=>text.toLocaleLowerCase().includes(term));
          const files=terms.length?getChoices().filter(file=>matches(file.path+' '+file.rules.join(' '))):[];
          if(terms.length)results.createEl("p",{text:`${files.length} matching files`});
          for(const [id,rule]of Object.entries(ctx.configuration.source_rules)){
            if(terms.length&&!matches(id+' '+rule.sources.join(' '))&&!files.some(file=>file.rules.includes(id)))continue;
            const row=rulesList.createEl("details",{cls:"srs-source-rule"});
            const summary=row.createEl("summary");summary.createEl("span",{text:id});
            const sync=summary.createEl("button",{text:"Sync",attr:{"aria-label":`Sync ${id}`,title:SYNC_TOOLTIP}});
            sync.onclick=event=>{event.preventDefault();event.stopPropagation();runMaintenance('sync',{rule:id});};
            const remove=summary.createEl("button",{text:"Delete retired…",attr:{"aria-label":`Delete retired cards in ${id}`,title:DELETE_RETIRED_TOOLTIP}});
            remove.onclick=event=>{event.preventDefault();event.stopPropagation();runMaintenance('delete',{rule:id});};
            // The rule's source files, narrowed by the search when it names files rather than the rule.
            const selectedFiles=()=>getChoices().filter(file=>file.rules.includes(id)&&(!terms.length||matches(file.path+' '+id)||matches(id+' '+rule.sources.join(' '))));
            const body=row.createDiv();let filled=false;
            const fill=()=>{
              if(filled)return;filled=true;
              body.createEl("p",{text:rule.sources.join(", ")});body.createEl("p",{text:`Templates: ${rule.templates.join(", ")}`});
              body.createEl("p",{text:`New cards use: ${ctx.configuration.profiles[rule.profile].name||rule.profile}`});
              body.createEl("button",{text:"Edit source and templates"}).onclick=()=>sourceEditor(ctx,id);
              const selected=selectedFiles();
              body.createEl("p",{text:`${selected.length} source files`,cls:"srs-muted"});fileRows(body,selected);
            };
            row.open=expandedSources.has(id);if(row.open)fill();
            row.ontoggle=()=>{if(row.open){expandedSources.add(id);fill();}else expandedSources.delete(id);};
          }
        }
        search.oninput=()=>{sourceSearchQuery=search.value;renderSources();};renderSources();return;
      }
      profileManager(ctx,available);
    }
    async function saveDecks(decks){
      await saveDocuments(ctx,{...ctx.configFiles,decks:{...ctx.configFiles.decks,decks}});
      ctx.managerDirty=false;ctx.panel="";ctx.reviewing=false;ctx.selectedDeck=null;await ctx.draw();
    }
    function showDeckEditor(available=[]){
      const previous=ctx.editingDeckId && ctx.configuration.decks[ctx.editingDeckId];frontmatterCache.clear();
      homepage.createEl("h2",{text:previous?"Edit study deck":"New study deck"});
      homepage.createEl("p",{text:"A study deck selects existing cards. It does not create cards or change their schedules. Parent decks also include their children's selections."});
      const form=homepage.createDiv({cls:"srs-card-editor"});
      const name=form.createEl("label",{text:"Name"}).createEl("input",{type:"text",value:previous?.name||"",attr:{"aria-label":"Deck name"}});
      const parent=form.createEl("label",{text:"Parent deck"}).createEl("select",{attr:{"aria-label":"Parent deck"}});
      parent.createEl("option",{value:"",text:"None"});
      for(const [id,deck] of Object.entries(ctx.configuration.decks))if(id!==ctx.editingDeckId)parent.createEl("option",{value:id,text:deck.name});parent.value=previous?.parent_id||"";
      const limits={};
      for(const [key,title] of [["review_limit","Daily review limit"],["new_limit","Daily new card limit"]])
        limits[key]=form.createEl("label",{text:title}).createEl("input",{type:"number",value:previous?.[key]??"",attr:{min:"0",step:"1",placeholder:"No limit","aria-label":title}});
      form.createEl("p",{text:"Limits cover this deck and its children. Studying a deck applies its limits and its parents'; a subdeck's limit holds back a card only when every subdeck holding it is at its limit. Every answer counts toward each limited deck holding the card. 0 parks the deck. Blank means no limit.",cls:"srs-muted"});
      // The deck's filter as a query. A filter queries can't write stays as stored.
      let initial="",unwritable=null;
      if(ctx.pendingDeckQuery!==null){initial=ctx.pendingDeckQuery;ctx.pendingDeckQuery=null;}
      else if(previous){try{initial=filterToQuery(previous.filter);}catch(e){unwritable=e.message;}}
      const queryLabel=form.createEl("label",{text:"Cards"});
      const query=queryInput(queryLabel,{value:initial,label:"Deck query",placeholder:"group:chinese-vocab tag:hsk/1",onInput:()=>{change();preview();},
        vocab:()=>{
          const tags=new Set(),groups=new Set(),templates=new Set(),paths=new Set();
          for(const card of available)if(!card.retired){const c=browserStudyCard(card);for(const t of [...c.source_tags,...(card.card_settings?.tags||[])])tags.add(String(t));groups.add(card.group);templates.add(card.template_key);if(card.source?.path)paths.add(card.source.path);}
          const sorted=set=>[...set].filter(Boolean).sort();
          return {tag:sorted(tags),group:sorted(groups),rule:sorted(groups),template:sorted(templates),path:sorted(paths)};
        }});
      const advanced=field(form,"Use advanced JSON filter",!!unwritable,"checkbox");
      const raw=field(form,"Deck filter JSON",JSON.stringify(previous?.filter??{groups:[]},null,2),"textarea");
      const showMode=()=>{raw.disabled=!advanced.checked;query.disabled=advanced.checked;if(raw.parentElement)raw.parentElement.hidden=!advanced.checked;};
      showMode();
      advanced.onchange=()=>{
        try{
          if(advanced.checked){
            const filter=previous&&query.value===initial?previous.filter:queryToFilter(parseQuery(query.value));
            raw.value=JSON.stringify(filter,null,2);
          }else{
            const filter=JSON.parse(raw.value);validateStudyFilter(filter,{deck:true});
            query.value=filterToQuery(filter);
          }
          showMode();change();preview();
        }catch(e){advanced.checked=!advanced.checked;message(e);}
      };
      raw.oninput=()=>{change();preview();};
      const queryInfo=form.createEl("p",{cls:"srs-muted",attr:{role:"status"}});
      form.createEl("p",{text:"Blank selects no cards of its own, so the deck shows only its children's cards. * selects every card. Decks can't use terms that read card text or change as you review.",cls:"srs-muted"});
      queryHelp(form,true);
      // The filter the box describes, or an error message.
      const compiled=()=>{
        // An untouched query keeps the stored filter exactly as written.
        if(advanced.checked){
          try{const filter=JSON.parse(raw.value);validateStudyFilter(filter,{deck:true});return {filter};}
          catch(e){return {error:e.message};}
        }
        if(previous&&query.value===initial)return {filter:previous.filter};
        try{
          const tree=parseQuery(query.value);
          return {filter:tree?queryToFilter(tree):{groups:[]}};
        }catch(e){return {error:e.message};}
      };
      function preview(){
        const {filter,error}=compiled();
        if(error){queryInfo.textContent=error;queryInfo.className="srs-error";return;}
        queryInfo.className="srs-muted";
        const n=available.filter(card=>!card.retired&&matchesStudyFilter(browserStudyCard(card),filter,ctx.manifest,ctx.dueEnv)).length;
        queryInfo.textContent=`Selects ${n.toLocaleString()} card${n===1?"":"s"} of its own${n===available.filter(card=>!card.retired).length&&n?" (every card)":""}.`;
      }
      preview();
      const change=()=>{ctx.managerDirty=true;notice.textContent="Unsaved deck changes.";};
      for(const control of [name,parent,...Object.values(limits)]){
        if(control===parent)control.onchange=change;else control.oninput=change;
      }
      form.createEl("button",{text:"Save deck",cls:"mod-cta"}).onclick=async()=>{
        if(ctx.busy)return;ctx.busy=true;
        try{
          if(!name.value.trim())throw Error("Give the deck a name");
          const decks={...ctx.configuration.decks},id=ctx.editingDeckId||name.value.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||crypto.randomUUID();
          if(!ctx.editingDeckId && decks[id])throw Error("A deck with that ID already exists; choose another name");
          const {filter,error}=compiled();if(error)throw Error(error);
          const deck={...previous,name:name.value.trim(),parent_id:parent.value||null,filter};
          for(const [key,field] of Object.entries(limits)){
            const raw=String(field.value).trim();if(!raw){delete deck[key];continue;}
            const value=Number(raw);if(!Number.isSafeInteger(value)||value<0)throw Error("Daily limits must be whole numbers, 0 or more");
            deck[key]=value;
          }
          decks[id]=deck;
          await saveDecks(decks);notice.textContent="Study deck saved.";
        }catch(e){message(e);}finally{ctx.busy=false;}
      };
      if(previous)form.createEl("button",{text:"Delete deck",cls:"mod-warning"}).onclick=async()=>{
        if(ctx.busy)return;
        const decks={...ctx.configuration.decks};
        if(Object.values(decks).some(d=>d.parent_id===ctx.editingDeckId)){notice.textContent="Move or delete child decks first.";return;}
        if(!globalThis.confirm("Delete deck "+previous.name+"? Cards and review history will stay in place."))return;
        ctx.busy=true;
        try{delete decks[ctx.editingDeckId];await saveDecks(decks);notice.textContent="Deck deleted.";}
        catch(e){message(e);}finally{ctx.busy=false;}
      };
      form.createEl("button",{text:"Discard deck changes"}).onclick=()=>{ctx.managerDirty=false;ctx.panel="";ctx.guardedDraw();};
    }
}
