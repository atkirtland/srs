    let sourceSearchQuery="";const expandedSources=new Set();
    function showConfiguration(section,available){
      if(section==="deck"){showDeckEditor(available);return;}
      homepage.createEl("h2",{text:section==="profiles"?"Scheduling profiles":"Sources"});
      homepage.createEl("button",{text:panel==="profiles"?"Open scheduling profiles":"Open source rules"}).onclick=()=>api.workspace.openLinkText(`${root}/${panel==="profiles"?"config/profiles.json":"config/sources.json"}`,"","tab");
      if(section==="sources"){
        const filters=homepage.createDiv({cls:"srs-card-filters"});
        const search=filters.createEl("input",{type:"search",value:sourceSearchQuery,placeholder:"Search source files or rules…",attr:{"aria-label":"Search source files or rules"}});
        homepage.createEl("p",{text:"Find a file to sync its cards, or expand a source rule. Sync preserves schedules and review history.",cls:"srs-muted"});
        const results=homepage.createDiv({attr:{role:"status"}}),rulesList=homepage.createDiv({cls:"srs-source-rules"});
        let choices;
        const getChoices=()=>{
          if(!choices){
            const files=api.vault.getFiles().map(f=>({path:f.path,file:true,mtime:f.stat.mtime,size:f.stat.size}));
            const byPath=new Map(files.map(f=>[f.path,f]));
            choices=maintenanceFileChoices(configuration.source_rules,{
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
              row.createEl("button",{text:"Sync",attr:{"aria-label":`Sync ${file.path}`}}).onclick=()=>runMaintenance(false,file.path);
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
          for(const [id,rule]of Object.entries(configuration.source_rules)){
            if(terms.length&&!matches(id+' '+rule.sources.join(' '))&&!files.some(file=>file.rules.includes(id)))continue;
            const row=rulesList.createEl("details",{cls:"srs-source-rule"});
            const summary=row.createEl("summary");summary.createEl("span",{text:id});
            const sync=summary.createEl("button",{text:"Sync",attr:{"aria-label":`Sync files in ${id}`,title:"Sync the files shown inside this source"}});
            const selectedFiles=()=>getChoices().filter(file=>file.rules.includes(id)&&(!terms.length||matches(file.path+' '+id)||matches(id+' '+rule.sources.join(' '))));
            sync.onclick=event=>{event.preventDefault();event.stopPropagation();const paths=selectedFiles().map(file=>file.path);if(paths.length)runMaintenance(false,paths);else notice.textContent='No matching source files to sync.';};
            const body=row.createDiv();let filled=false;
            const fill=()=>{
              if(filled)return;filled=true;
              body.createEl("p",{text:rule.sources.join(", ")});body.createEl("p",{text:`Templates: ${rule.templates.join(", ")}`});
              body.createEl("p",{text:`New cards use: ${configuration.profiles[rule.profile].name||rule.profile}`});
              const selected=selectedFiles();
              body.createEl("p",{text:`${selected.length} source files`,cls:"srs-muted"});fileRows(body,selected);
            };
            row.open=expandedSources.has(id);if(row.open)fill();
            row.ontoggle=()=>{if(row.open){expandedSources.add(id);fill();}else expandedSources.delete(id);};
          }
        }
        search.oninput=()=>{sourceSearchQuery=search.value;renderSources();};renderSources();return;
      }
      homepage.createEl("p",{text:"Changes apply to future answers. Current memory states and due dates are preserved. Imported deck limits and daily counters remain in force."});
      const profileForms=[];
      for(const [id,profile] of Object.entries(configuration.profiles)){
        const row=homepage.createEl("details",{cls:"srs-profile"});row.createEl("summary",{text:profile.name||id});
        row.createEl("p",{text:`Train on desktop from tools/: uv run python srs.py train --profile ${id} --apply`});
        const fields={};profileForms.push(row);
        for(const [key,label,value,type] of [["name","Name",profile.name,"text"],["desired_retention","Desired retention (0–1)",profile.settings.desired_retention,"number"],
          ["new_cards_per_day","New cards per day",profile.settings.new_cards_per_day,"number"],["reviews_per_day","Reviews per day",profile.reviews_per_day,"number"],
          ["learning_steps","Learning steps in minutes",profile.settings.learning_steps.join(", "),"text"],["relearning_steps","Relearning steps in minutes",profile.settings.relearning_steps.join(", "),"text"]]){
          const labelEl=row.createEl("label",{text:label});fields[key]=labelEl.createEl("input",{type,value:String(value),attr:{"aria-label":`${profile.name||id}: ${label}`}});
          fields[key].oninput=()=>{managerDirty=true;for(const other of profileForms)if(other!==row){other.querySelectorAll("input").forEach(e=>e.disabled=true);other.querySelectorAll("button").forEach(e=>e.disabled=true);}notice.textContent="Unsaved profile changes. Save or discard before navigating.";};
        }
        const weights=row.createEl("details");weights.createEl("summary",{text:`${profile.settings.weights.length} FSRS parameters`});weights.createEl("pre",{text:JSON.stringify(profile.settings.weights)});
        row.createEl("button",{text:"Save profile",cls:"mod-cta"}).onclick=async()=>{
          if(busy)return;busy=true;
          try{
            const replacement=JSON.parse(JSON.stringify(configuration)),next=replacement.profiles[id];
            next.name=fields.name.value.trim()||id;next.reviews_per_day=Number(fields.reviews_per_day.value);
            for(const key of ["desired_retention","new_cards_per_day"])next.settings[key]=Number(fields[key].value);
            for(const key of ["learning_steps","relearning_steps"])next.settings[key]=fields[key].value.trim()?fields[key].value.split(",").map(x=>Number(x.trim())):[];
            validateStudy(replacement);
            await commitStudy(replacement);
            managerDirty=false;await draw();notice.textContent="Profile saved. Existing due dates are preserved.";
          }catch(e){message(e);}finally{busy=false;}
        };
        row.createEl("button",{text:"Discard profile changes"}).onclick=()=>{managerDirty=false;guardedDraw();};
      }
    }
    async function commitStudy(replacement){
      validateStudy(replacement);
      await withStoreLock(identity,async()=>{
        const latest=await runtimeConfiguration();
        if(canonical(latest.study)!==configurationKey)throw Error("Configuration changed; discard changes, Refresh and retry");
        const changed=[];
        const profileDocs=splitProfiles(replacement.profiles,replacement.default_profile);
        if(canonical(profileDocs.profiles)!==canonical(configFiles.profiles))
          changed.push({path:`${root}/config/profiles.json`,before:configFiles.profiles,after:profileDocs.profiles});
        if(canonical(profileDocs.weights)!==canonical(configFiles.weights))
          changed.push({path:`${dataRoot}/weights.json`,before:configFiles.weights,after:profileDocs.weights});
        if(canonical(replacement.decks)!==canonical(configuration.decks))
          changed.push({path:`${root}/config/decks.json`,before:configFiles.decks,after:{format_version:1,decks:replacement.decks}});
        if(canonical(replacement.source_rules)!==canonical(configuration.source_rules)||canonical(replacement.profile_rules)!==canonical(configuration.profile_rules))throw Error("Edit source and assignment rules in config/");
        if(!changed.length)return;if(changed.length!==1)throw Error("Save one configuration document at a time");
        const [{path,before,after}]=changed;
        const file=api.vault.getAbstractFileByPath(path);
        const update=text=>{if(canonical(JSON.parse(text))!==canonical(before))throw Error("Configuration changed; discard changes, Refresh and retry");return JSON.stringify(after,null,2)+"\n";};
        if(api.vault.process)await api.vault.process(file,update);
        else await api.vault.modify(file,update(await api.vault.read(file)));
        runtimeDirty=true;resetQueues();
      });
    }
    function showDeckEditor(available=[]){
      const previous=editingDeckId && configuration.decks[editingDeckId];frontmatterCache.clear();
      homepage.createEl("h2",{text:previous?"Edit study deck":"New study deck"});
      homepage.createEl("p",{text:"A study deck selects existing cards. It does not create cards or change their schedules. Parent decks also include their children's selections."});
      const form=homepage.createDiv({cls:"srs-card-editor"});
      const name=form.createEl("label",{text:"Name"}).createEl("input",{type:"text",value:previous?.name||"",attr:{"aria-label":"Deck name"}});
      const parent=form.createEl("label",{text:"Parent deck"}).createEl("select",{attr:{"aria-label":"Parent deck"}});
      parent.createEl("option",{value:"",text:"None"});
      for(const [id,deck] of Object.entries(configuration.decks))if(id!==editingDeckId)parent.createEl("option",{value:id,text:deck.name});parent.value=previous?.parent_id||"";
      const limits={};
      for(const [key,title] of [["review_limit","Daily review limit"],["new_limit","Daily new card limit"]])
        limits[key]=form.createEl("label",{text:title}).createEl("input",{type:"number",value:previous?.[key]??"",attr:{min:"0",step:"1",placeholder:"No limit","aria-label":title}});
      form.createEl("p",{text:"Limits cover this deck and its children. A card counts against every limited deck that holds it, so the strictest limit wins; 0 parks the deck. Blank means no limit.",cls:"srs-muted"});
      // The deck's filter as a query. A filter queries can't write stays as stored.
      let initial="",unwritable=null;
      if(pendingDeckQuery!==null){initial=pendingDeckQuery;pendingDeckQuery=null;}
      else if(previous){try{initial=filterToQuery(previous.filter,{ledgerName:id=>queryDeckRef(manifest.scheduling?.decks||{},id)});}catch(e){unwritable=e.message;}}
      const queryLabel=form.createEl("label",{text:"Cards"});
      const query=queryInput(queryLabel,{value:initial,label:"Deck query",placeholder:"group:chinese-vocab tag:hsk/1",onInput:()=>{change();preview();},
        vocab:()=>{
          const tags=new Set(),groups=new Set(),templates=new Set(),paths=new Set();
          for(const card of available)if(!card.retired){const c=browserStudyCard(card);for(const t of [...c.source_tags,...(card.card_settings?.tags||[])])tags.add(String(t));groups.add(card.group);templates.add(card.template_key);if(card.source?.path)paths.add(card.source.path);}
          const sorted=set=>[...set].filter(Boolean).sort();
          return {tag:sorted(tags),group:sorted(groups),rule:sorted(groups),template:sorted(templates),path:sorted(paths),
            ledger:Object.keys(manifest.scheduling?.decks||{}).map(id=>queryDeckRef(manifest.scheduling.decks,id)).sort()};
        }});
      query.disabled=Boolean(unwritable);
      const queryInfo=form.createEl("p",{cls:"srs-muted",attr:{role:"status"}});
      form.createEl("p",{text:"Blank selects no cards of its own, so the deck shows only its children's cards. * selects every card. Decks can't use terms that read card text or change as you review.",cls:"srs-muted"});
      queryHelp(form,true);
      // The filter the box describes, or an error message.
      const compiled=()=>{
        // An untouched query keeps the stored filter exactly as written.
        if(unwritable||previous&&query.value===initial)return {filter:previous.filter};
        try{
          const tree=parseQuery(query.value);
          return {filter:tree?queryToFilter(tree,queryDeckOptions()):{groups:[]}};
        }catch(e){return {error:e.message};}
      };
      function preview(){
        if(unwritable){queryInfo.textContent=`${unwritable}. Saving keeps the stored filter.`;return;}
        const {filter,error}=compiled();
        if(error){queryInfo.textContent=error;queryInfo.className="srs-error";return;}
        queryInfo.className="srs-muted";
        const n=available.filter(card=>!card.retired&&matchesStudyFilter(browserStudyCard(card),filter,manifest)).length;
        queryInfo.textContent=`Selects ${n.toLocaleString()} card${n===1?"":"s"} of its own${n===available.filter(card=>!card.retired).length&&n?" (every card)":""}.`;
      }
      preview();
      const change=()=>{managerDirty=true;notice.textContent="Unsaved deck changes.";};
      for(const control of [name,parent,...Object.values(limits)]){
        if(control===parent)control.onchange=change;else control.oninput=change;
      }
      form.createEl("button",{text:"Save deck",cls:"mod-cta"}).onclick=async()=>{
        if(busy)return;busy=true;
        try{
          if(!name.value.trim())throw Error("Give the deck a name");
          const replacement=JSON.parse(JSON.stringify(configuration)),id=editingDeckId||name.value.trim().toLocaleLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||crypto.randomUUID();
          if(!editingDeckId && replacement.decks[id])throw Error("A deck with that ID already exists; choose another name");
          const {filter,error}=compiled();if(error)throw Error(error);
          const deck={name:name.value.trim(),parent_id:parent.value||null,filter};
          for(const [key,field] of Object.entries(limits)){
            const raw=field.value.trim();if(!raw)continue;
            const value=Number(raw);if(!Number.isSafeInteger(value)||value<0)throw Error("Daily limits must be whole numbers, 0 or more");
            deck[key]=value;
          }
          replacement.decks[id]=deck;
          await commitStudy(replacement);managerDirty=false;panel="";reviewing=false;selectedDeck=null;await draw();notice.textContent="Study deck saved.";
        }catch(e){message(e);}finally{busy=false;}
      };
      form.createEl("button",{text:"Discard deck changes"}).onclick=()=>{managerDirty=false;panel="";guardedDraw();};
    }
