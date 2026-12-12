    async function showCardManager(available) {
      homepage.createEl("h3",{text:"Cards"});
      // Sessions take only due cards unless these toggles add others.
      const sessionBar=homepage.createDiv({cls:"srs-on-demand"});
      const reviewMatches=sessionBar.createEl("button",{text:"Review these cards"});
      const toggles=sessionBar.createSpan({cls:"srs-review-include"});
      toggles.createSpan({text:"Also review:",cls:"srs-muted"});
      const includeToggle=(key,text)=>{
        const label=toggles.createEl("label");const box=label.createEl("input",{type:"checkbox"});label.createSpan({text});
        box.checked=reviewInclude[key];box.onchange=()=>{reviewInclude[key]=box.checked;renderList();};
      };
      includeToggle("new","New cards");includeToggle("notDue","Not yet due");includeToggle("suspended","Suspended");
      const sessionInfo=sessionBar.createEl("span",{cls:"srs-muted"});
      let sessionCards=[],sessionSuspended=[],confirmLarge=false;
      // Filters are laid out as labelled fields: text fields search one value each,
      // and fields with known values (decks, templates, tags…) are pickers.
      const filters=homepage.createDiv({cls:"srs-browser-filters"});
      const field=(parent,text)=>{const label=parent.createEl("label",{cls:"srs-filter-field"});label.createSpan({text,cls:"srs-filter-label"});return label;};
      const select=(parent,text,options,value,aria=text)=>{const el=field(parent,text).createEl("select",{attr:{"aria-label":aria}});for(const [v,t] of options)el.createEl("option",{value:v,text:t});el.value=value;return el;};
      const textFields=filters.createDiv({cls:"srs-filter-row"});
      const textInputs={};
      for(const [key,text,placeholder,aria] of [["text","Any field","Search everything","Search cards"],["front","Question","Question text"],["back","Answer","Answer text"],["path","Source note","Path or folder"],["id","Card or note ID","ID"]]){
        const input=textInputs[key]=field(textFields,text).createEl("input",{type:"search",value:managerFilters[key],attr:{placeholder,"aria-label":aria||text}});
        input.oninput=()=>{managerFilters[key]=input.value;renderList();};
      }
      // Notes that produce cards: a resolved source file, or a candidate path that is a file.
      const notePaths=new Set(),candidatePaths=new Set();
      for(const c of available){if(c.source?.path)notePaths.add(c.source.path);else for(const p of c.source?.candidates||[])candidatePaths.add(p);}
      for(const p of candidatePaths)if(api.vault.getAbstractFileByPath(p)?.stat)notePaths.add(p);
      const noteListId=`srs-note-paths-${Math.random().toString(36).slice(2)}`;
      textInputs.path.setAttribute("list",noteListId);
      const noteList=textFields.createEl("datalist",{attr:{id:noteListId}});
      for(const path of [...notePaths].sort())noteList.createEl("option",{value:path});
      const pickers=filters.createDiv({cls:"srs-filter-row"});
      const deck=select(pickers,"Deck",[["","All decks"],...Object.entries(studyConfig?.decks||manifest.scheduling?.decks||{}).sort(([,a],[,b])=>a.name.localeCompare(b.name)).map(([id,d])=>[id,d.name])],managerDeck,"Card deck");
      const group=select(pickers,"Template group",[["","All groups"],...[...new Set(available.map(c=>c.group).filter(Boolean))].sort().map(g=>[g,g])],managerFilters.group);
      const template=field(pickers,"Template").createEl("select",{attr:{"aria-label":"Template"}});
      // Template keys repeat across groups, so the list follows the chosen group.
      const fillTemplates=()=>{
        template.empty();template.createEl("option",{value:"",text:"All templates"});
        const keys=[...new Set(available.filter(c=>!managerFilters.group||c.group===managerFilters.group).map(c=>c.template_key).filter(Boolean))].sort();
        for(const key of keys)template.createEl("option",{value:key,text:key});
        if(!keys.includes(managerFilters.template))managerFilters.template="";
        template.value=managerFilters.template;
      };fillTemplates();
      const status=select(pickers,"Status",[["all","All cards"],["active","Active"],["suspended","Suspended"],["errors","Content errors"]],managerFilters.status,"Card status");
      const dueField=field(pickers,"Due");
      const due=dueField.createEl("select",{attr:{"aria-label":"Due date"}});
      for(const [value,text] of [["all","Any due date"],["overdue","Overdue"],["today","Due today or earlier"],["tomorrow","Due tomorrow"],["week","Due within 7 days"],["month","Due within 30 days"],["new","New (not yet scheduled)"],["range","Due between dates…"]])due.createEl("option",{value,text});
      due.value=managerFilters.due;
      const dueRange=dueField.createSpan({cls:"srs-due-range"});
      const dueFrom=dueRange.createEl("input",{type:"date",value:managerFilters.dueFrom,attr:{"aria-label":"Due on or after"}});
      dueRange.createSpan({text:"–"});
      const dueTo=dueRange.createEl("input",{type:"date",value:managerFilters.dueTo,attr:{"aria-label":"Due on or before"}});
      dueRange.hidden=managerFilters.due!=="range";
      const metrics=[["all","All cards"],["reviewed","Reviewed in period"],["difficult","3+ Again answers"],["time","Has recorded review time"],["attention","Needs attention"],
        ...Object.keys(AUDIT_REASONS).map(key=>[`attention:${key}`,attentionLabel(`attention:${key}`)])];
      if(!metrics.some(([value])=>value===managerMetric))metrics.push([managerMetric,"Chart selection"]);
      const metric=select(pickers,"Review history",metrics,managerMetric,"Review filter");
      const sort=select(pickers,"Sort by",[["again","Most Again answers"],["due","Due date (soonest first)"],["duration","Most time spent"],["attempts","Most attempts"],["lapses","Most lifetime lapses"],["name","Card name"]],managerSort,"Sort cards");
      // Tags: source-note tags (frontmatter until content is checked, which adds block and
      // row tags) plus card-specific tags. Picked tags show as chips; clicking one excludes it.
      const frontmatterTags=new Map();
      const sourceTags=card=>{
        if(card.source_tags)return card.source_tags;
        const path=card.source?.path;if(!path?.endsWith(".md"))return [];
        if(!frontmatterTags.has(path)){
          const file=api.vault.getAbstractFileByPath(path);
          frontmatterTags.set(path,frontmatterTagList(file&&api.metadataCache.getFileCache(file)?.frontmatter?.tags));
        }
        return frontmatterTags.get(path);
      };
      const cardTags=card=>browserCardTags(sourceTags(card),card);
      const tagCounts=new Map();
      for(const card of available)if(!card.retired)for(const tag of cardTags(card))tagCounts.set(tag,(tagCounts.get(tag)||0)+1);
      const tagRow=filters.createDiv({cls:"srs-filter-row srs-tag-filter"});
      const tagField=field(tagRow,"Tags");
      const tagListId=`srs-tags-${Math.random().toString(36).slice(2)}`;
      const tagInput=tagField.createEl("input",{type:"search",attr:{"aria-label":"Add tag filter",placeholder:tagCounts.size?`Pick from ${tagCounts.size.toLocaleString()} tags`:"No tags found",list:tagListId}});
      const tagList=tagField.createEl("datalist",{attr:{id:tagListId}});
      for(const [tag,n] of [...tagCounts].sort(([a],[b])=>a.localeCompare(b)))tagList.createEl("option",{value:tag,attr:{label:`${n.toLocaleString()} card${n===1?"":"s"}`}});
      const tagMode=select(tagRow,"Match",[["all","All picked tags"],["any","Any picked tag"]],managerFilters.tagMode,"Tag match");
      const chips=tagRow.createDiv({cls:"srs-tag-chips"});
      const renderChips=()=>{
        chips.empty();
        for(const pick of managerFilters.tags){
          const chip=chips.createSpan({cls:`srs-tag-chip${pick.exclude?" srs-tag-excluded":""}`});
          const toggle=chip.createEl("button",{text:`${pick.exclude?"not ":""}#${pick.tag}`,attr:{title:pick.exclude?"Click to require this tag":"Click to exclude this tag","aria-pressed":String(pick.exclude)}});
          toggle.onclick=()=>{pick.exclude=!pick.exclude;renderChips();renderList();};
          chip.createEl("button",{text:"×",attr:{"aria-label":`Remove tag ${pick.tag}`}}).onclick=()=>{managerFilters.tags=managerFilters.tags.filter(p=>p!==pick);renderChips();renderList();};
        }
        tagMode.disabled=managerFilters.tags.filter(p=>!p.exclude).length<2;
      };
      const addTag=()=>{
        const tag=tagInput.value.trim().replace(/^#/,"");if(!tag)return;
        if(!managerFilters.tags.some(p=>p.tag===tag))managerFilters.tags.push({tag,exclude:false});
        tagInput.value="";renderChips();renderList();
      };
      // Picking from the list fills the input in one step; typed tags are added with Enter.
      tagInput.oninput=e=>{if(e.inputType!=="insertText"&&tagCounts.has(tagInput.value.trim().replace(/^#/,"")))addTag();};
      tagInput.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();addTag();}};
      renderChips();
      const clear=tagRow.createEl("button",{text:"Clear filters",cls:"srs-clear-filters"});
      // Statistics load in the background so the editor opens at once (e.g. from Card settings).
      let report=analyticsCurrent(),audit=auditCards(available,report),reportError=null,editorStats=null;
      const statsStatus=tagRow.createEl("span",{cls:"srs-muted srs-stats-status"});
      const showStatsStatus=()=>{statsStatus.textContent=reportError?`Review statistics unavailable: ${reportError.message}`:
        report?`Review statistics: last ${analyticsDays} study days`:`Loading review statistics for the last ${analyticsDays} study days…`;};
      showStatsStatus();
      const summary=homepage.createDiv({cls:"srs-card-summary",attr:{role:"status","aria-live":"polite"}});
      const browser=homepage.createDiv({cls:"srs-card-browser"});
      const list=browser.createDiv({cls:"srs-card-list"}), editor=browser.createDiv({cls:"srs-card-editor"});
      const emptyEditor=()=>{editor.empty();editor.createEl("p",{text:"Select a card to preview its question and answer, suspend it, or edit its tags.",cls:"srs-empty"});};
      emptyEditor();
      const entries=available.map(card=>({card,fields:browserSearchFields(card,cardTags(card),manifest.scheduling?.decks[card.deck_id]?.name)}));
      const searchContent=homepage.createEl("button",{text:"Search card content"});
      searchContent.onclick=()=>checkContent(managerDeck,true);
      const unchecked=available.filter(c=>inScope(c,managerDeck)&&!contentCache.has(c.id)).length;
      if(unchecked)homepage.createEl("p",{text:`${unchecked} unchecked cards; content search and error results are incomplete until you check content.`,cls:"srs-muted"});
      const rowButtons=new Map();
      const dueDay=card=>cardDueDay(card,states.get(card.id),manifest.timing);
      const label=card=>(card.frontText||card.note_uid||card.id).replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim().slice(0,140);
      // Cards an on-demand session can never answer, and why.
      const unavailable=card=>card.retired?"retired":card.content_error?"with content errors":skipped.has(card.id)?"buried":null;
      const reviewable=card=>!unavailable(card);
      function updateReview(shown){
        confirmLarge=false;
        const plan=planBrowserSession(shown,{include:reviewInclude,unavailable,valueOf:card=>states.get(card.id),manifest,now:Date.now()});
        sessionCards=plan.ids;sessionSuspended=plan.suspended;
        const waiting=!report&&managerMetric!=="all";
        reviewMatches.disabled=waiting||!sessionCards.length;
        reviewMatches.textContent=`Review these ${sessionCards.length.toLocaleString()} cards`;
        sessionInfo.textContent=waiting?"Waiting for review statistics…":
          [...plan.skipped].map(([reason,n])=>`${n.toLocaleString()} ${reason} skipped`).join(" · ");
      }
      reviewMatches.onclick=()=>{
        if(!sessionCards.length||!leaveEditor())return;
        if(sessionCards.length>ON_DEMAND_CONFIRM&&!confirmLarge){
          confirmLarge=true;reviewMatches.textContent=`Confirm: review ${sessionCards.length.toLocaleString()} cards`;
          sessionInfo.textContent="Answers reschedule these cards. Cards answered early gain less memory stability than on-time reviews.";return;
        }
        const deckName=studyConfig?.decks[managerDeck]?.name||manifest.scheduling?.decks[managerDeck]?.name;
        startOnDemand([...sessionCards],browserSessionLabel(deckName,managerFilters),sessionSuspended);
      };
      async function edit(card) {
        const token=operation;editedCardId=card.id;card=await rendered(card);if(disposed||token!==operation||editedCardId!==card.id)return;
        if(!leaveEditor())return;
        for(const [id,button] of rowButtons)button.setAttribute("aria-pressed",String(id===card.id));
        editedCardId=card.id;managerDirty=false;editor.empty();
        editor.createEl("h4",{text:label(card)});
        editor.createEl("p",{text:manifest.scheduling?.decks[card.deck_id]?.name||card.group||"",cls:"srs-muted"});
        if(!card.content_error) {
          const preview=editor.createDiv({cls:"srs-card-preview"});
          preview.createEl("h5",{text:"Question"});displayCardContent(preview,card.frontText);
          preview.createEl("h5",{text:"Answer"});displayCardContent(preview,card.backText);
        }
        const metadata=editor.createEl("details",{cls:"srs-card-metadata"});
        metadata.createEl("summary",{text:"Card details"});
        metadata.createEl("p",{text:`${card.anki_notetype||"Card"} · ${card.template_key||`ordinal ${card.anki_ordinal}`}`});
        metadata.createEl("p",{text:`Card ID: ${card.id}`});
        if(card.source?.path)editor.createEl("a",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
        const cardActions=editor.createDiv();
        // Choosing one card is explicit, so it can be reviewed even if suspended or not due.
        if(reviewable(card))cardActions.createEl("button",{text:"Review now"}).onclick=()=>{if(leaveEditor())startOnDemand([card.id],label(card),[card.id]);};
        if(card.source?.path)cardActions.createEl("button",{text:"Browse cards from this note"}).onclick=()=>{managerFilters.path=textInputs.path.value=card.source.path;renderList();};
        if(card.content_error)editor.createEl("p",{text:card.content_error,cls:"srs-errors"});
        const statsLine=editor.createEl("p"),attention=editor.createDiv({cls:"srs-attention"});
        editorStats=()=>{const stats=report?.cards.get(card.id),state=states.get(card.id)?.state,lapses=`${state?.lapses||0} lifetime lapses`;
          const memory=Number.isFinite(state?.stability)?` · stability ${state.stability.toFixed(1)} days · difficulty ${state.difficulty.toFixed(1)}`:"";
          statsLine.textContent=(report?`${stats?.attempts||0} attempts · ${stats?.again||0} Again · ${stats?.hard||0} Hard · ${((stats?.duration||0)/60000).toFixed(1)} min in period · ${lapses}`:lapses)+memory;
          attention.empty();const reasons=audit?.get(card.id);if(!reasons)return;
          attention.createEl("h5",{text:"Needs attention"});
          for(const key of reasons){const p=attention.createEl("p");p.createEl("strong",{text:`${AUDIT_REASONS[key].label}: `});p.createSpan({text:`${AUDIT_REASONS[key].description}. ${AUDIT_REASONS[key].advice}`});}};
        editorStats();
        const history=editor.createEl("details");history.createEl("summary",{text:"Review history"});
        let historyLoaded=false;history.ontoggle=async()=>{if(!history.open||historyLoaded)return;historyLoaded=true;
          try{const events=await index.reviewsFor(card.id);history.createEl("p",{text:`${events.length} attempts (latest 100 shown)`});
          for(const event of events.slice(0,100))history.createEl("p",{text:`${new Date(event.review_time_ms).toLocaleString()} · ${["Again","Hard","Good","Easy"][event.rating-1]} · ${((event.duration_ms||0)/1000).toFixed(1)}s · ${event.kind==="historical_review"?"Anki":"Local"}`});
          }catch(e){history.createEl("p",{text:e.message});historyLoaded=false;}};
        const suspension=editor.createEl("label",{text:"Suspended "});
        const suspended=suspension.createEl("input",{type:"checkbox"});
        const originalSuspended=cardSuspended(card,states.get(card.id));suspended.checked=originalSuspended;
        const tagLabel=editor.createEl("label",{text:"Card tags (comma-separated)"});
        const tags=tagLabel.createEl("input",{type:"text",value:(card.card_settings?.tags||[]).join(", ")});
        let profileSelect;
        if(studyConfig){
          const profileLabel=editor.createEl("label",{text:"Scheduling profile"});
          profileSelect=profileLabel.createEl("select",{attr:{"aria-label":"Card scheduling profile"}});
          profileSelect.createEl("option",{value:"",text:`Automatic (${studyConfig.profiles[studyProfileId({...card,card_settings:{...card.card_settings,profile:null}},studyConfig,manifest)].name})`});
          for(const [id,p] of Object.entries(studyConfig.profiles))profileSelect.createEl("option",{value:id,text:p.name||id});
          profileSelect.value=card.card_settings?.profile||"";
        }
        const changed=editor.createDiv({cls:"srs-muted",attr:{role:"status"}});
        suspended.onchange=tags.oninput=()=>{managerDirty=true;changed.textContent="Unsaved changes";};
        if(profileSelect)profileSelect.onchange=()=>{managerDirty=true;changed.textContent="Unsaved changes";};
        const buttons=editor.createDiv();
        buttons.createEl("button",{text:"Save card settings",cls:"mod-cta"}).onclick=()=>{
          const changes={}, nextTags=[...new Set(tags.value.split(",").map(t=>t.trim()).filter(Boolean))];
          if(profileSelect && profileSelect.value!==(card.card_settings?.profile||""))changes.profile=profileSelect.value||null;
          if(suspended.checked!==originalSuspended)changes.suspended=suspended.checked;
          if(canonical(nextTags)!==canonical(card.card_settings?.tags||[]))changes.tags=nextTags;
          return saveCardSettings(card,changes);
        };
        buttons.createEl("button",{text:"Use imported defaults"}).onclick=()=>saveCardSettings(card,{suspended:null,tags:null,...(studyConfig?{profile:null}:{})});
        buttons.createEl("button",{text:"Close settings"}).onclick=()=>{emptyEditor();editedCardId=null;managerDirty=false;for(const button of rowButtons.values())button.setAttribute("aria-pressed","false");};
      }
      function renderList() {
        list.empty();rowButtons.clear();
        const deckName=manifest.scheduling?.decks[managerDeck]?.name,today=dayNumber(Date.now(),manifest.timing);
        const inDeck=card=>studyConfig ? !managerDeck || deckMatches(card,managerDeck) : !deckName || manifest.scheduling.decks[card.deck_id]?.name===deckName || manifest.scheduling.decks[card.deck_id]?.name.startsWith(deckName+"::");
        const matches=entries.filter(({card,fields})=>!card.retired&&metricMatches(card,managerMetric,report,audit)&&dueFilterMatches(dueDay(card),managerFilters,today,manifest.timing)&&
          browserPickersMatch(card,states.get(card.id),managerFilters)&&browserFilterMatches(fields,managerFilters)&&inDeck(card));
        const sortBy={label,dueDay,lapses:card=>states.get(card.id)?.state?.lapses,stats:card=>report?.cards.get(card.id)};
        matches.sort((a,b)=>compareBrowserCards(managerSort,a.card,b.card,sortBy));
        summary.textContent=!report&&managerMetric!=="all"?"Loading review statistics…":`${matches.length.toLocaleString()} matching cards`;
        updateReview(matches.map(m=>m.card));
        if(!matches.length&&(report||managerMetric==="all"))list.createEl("p",{text:"No cards match these filters. Try a different search or deck.",cls:"srs-empty"});
        let offset=0, more;
        const page=()=>{
          if(more)more.remove();
          const now=Date.now();
          for(const {card} of matches.slice(offset,offset+50)) {
            const {kind,suspended,day}=browserRowStatus(card,states.get(card.id),manifest,now);
            const row=list.createDiv({cls:`srs-card-row srs-row-${kind}${suspended?" srs-row-suspended":""}`});
            const button=row.createEl("button",{text:label(card),attr:{"aria-label":`Edit ${label(card)}`,"aria-pressed":String(editedCardId===card.id)}});
            rowButtons.set(card.id,button);button.onclick=()=>edit(card);
            const stats=report?.cards.get(card.id);
            if(report)row.createEl("small",{text:`${stats?.attempts||0} attempts · ${stats?.again||0} Again · ${((stats?.duration||0)/60000).toFixed(1)} min`});
            const reasons=audit?.get(card.id);
            if(reasons)row.createEl("small",{text:reasons.map(key=>AUDIT_REASONS[key].label).join(" · "),cls:"srs-attention-badge"});
            if(card.content_error)row.createEl("small",{text:"Content error",cls:"srs-error-badge"});
            row.createEl("span",{text:`${suspended?"Suspended":"Active"} · ${day===null?"New":`Due ${dateOfStudyDay(day,manifest.timing)}`} · ${card.group?card.group+"/":""}${card.template_key||card.anki_ordinal} · ${manifest.scheduling?.decks[card.deck_id]?.name||""}${card.card_settings?.tags?.length?" · "+card.card_settings.tags.join(", "):""}`});
          }
          offset+=50;
          if(offset<matches.length){more=list.createEl("button",{text:"Show more cards"});more.onclick=page;}
        };page();
      }
      metric.onchange=()=>{managerMetric=metric.value;renderList();};sort.onchange=()=>{managerSort=sort.value;renderList();};
      status.onchange=()=>{managerFilters.status=status.value;renderList();};
      deck.onchange=()=>{managerDeck=deck.value;renderList();};
      group.onchange=()=>{managerFilters.group=group.value;fillTemplates();renderList();};
      template.onchange=()=>{managerFilters.template=template.value;renderList();};
      tagMode.onchange=()=>{managerFilters.tagMode=tagMode.value;renderList();};
      due.onchange=()=>{managerFilters.due=due.value;dueRange.hidden=managerFilters.due!=="range";renderList();};
      dueFrom.onchange=()=>{managerFilters.dueFrom=dueFrom.value;renderList();};
      dueTo.onchange=()=>{managerFilters.dueTo=dueTo.value;renderList();};
      // Clearing keeps the deck and sort; the review-history filter returns to all cards.
      clear.onclick=()=>{managerFilters=blankBrowserFilters();managerMetric="all";editedCardId=null;guardedDraw();};
      renderList();
      const selected=available.find(card=>card.id===editedCardId);if(selected)edit(selected);
      if(!report)loadAnalytics({quiet:true}).then(loaded=>{
        if(!list.isConnected)return;
        report=loaded;audit=auditCards(available,report);showStatsStatus();renderList();editorStats?.();
      },error=>{if(list.isConnected){reportError=error;showStatsStatus();}});
    }
