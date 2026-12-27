import { AUDIT_REASONS, dayNumber } from "../browser-v2.js";
import { planReset, planSuspension } from "../browser-review.js";
import { browserCardTags, browserRowStatus, browserRowText, browserSearchFields, cardAnswerPart, cardDueDay, cardTitle, compareBrowserCards, planBrowserSession } from "../browser-card-browser.js";
import { QUERY_HELP, parseQuery, queryDeckProblem, queryDeckRef, queryDeckScope, queryNeedsReport, queryPredicate, querySuggestions, queryValue, resolveQueryDeck, toggleQueryTerm } from "../browser-query.js";
import { sourceTagList } from "../browser-sources.js";

export function install(ctx) {
    const {
      dv, api, homepage, deckMatches, inScope, ON_DEMAND_CONFIRM, reviewInclude, skipped, checkContent,
      rendered, noteTextSource, leaveEditor, startOnDemand, analyticsCurrent, auditCards,
      loadAnalytics
    } = ctx;
    Object.assign(ctx, {browserStudyCard, deckTerm, managerScope, queryHelp, queryInput, showCardManager});
    // Deck matching in the browser and the deck editor sees source tags and properties
    // even before content is checked: Markdown frontmatter stands in for them.
    const frontmatterCache=new Map();Object.assign(ctx,{frontmatterCache});
    function sourceFrontmatter(card){
      const path=card.source?.path;if(!path?.endsWith(".md")||card.source?.kind==="block")return null;
      if(!frontmatterCache.has(path)){const file=api.vault.getAbstractFileByPath(path);frontmatterCache.set(path,(file&&api.metadataCache.getFileCache(file)?.frontmatter)||null);}
      return frontmatterCache.get(path);
    }
    function browserStudyCard(card){
      if(card.source_tags&&card.properties)return card;
      const metadata=sourceFrontmatter(card);
      return {...card,source_tags:card.source_tags??sourceTagList(metadata?.tags),properties:card.properties??metadata??{}};
    }
    function deckTerm(id){return id?`deck:${queryValue(queryDeckRef(ctx.configuration.decks,id))}`:"";}
    function managerScope(){try{return queryDeckScope(parseQuery(ctx.managerQuery),value=>resolveQueryDeck(ctx.configuration.decks,value));}catch{return "";}}
    function queryHelp(parent,deckOnly){
      const help=parent.createEl("details",{cls:"srs-query-help"});
      help.createEl("summary",{text:deckOnly?"Search terms for decks":"Search terms"});
      help.createEl("p",{text:"Terms combine with AND. Write OR between alternatives, - before a term to exclude it, and parentheses to group. Quote values with spaces.",cls:"srs-muted"});
      const table=help.createEl("table");const head=table.createEl("tr");
      for(const text of deckOnly?["Term","Selects"]:["Term","Selects","In decks"])head.createEl("th",{text});
      for(const [term,meaning,deck] of QUERY_HELP){
        if(deckOnly&&!deck)continue;
        const row=table.createEl("tr");row.createEl("td").createEl("code",{text:term});row.createEl("td",{text:meaning});
        if(!deckOnly)row.createEl("td",{text:deck?"Yes":"No"});
      }
    }
    // A query box with suggestions for the word at the cursor. `vocab` is called lazily.
    // Enter calls `onSubmit` (Tab accepts a suggestion).
    function queryInput(parent,{value,label,placeholder,vocab,onInput,onSubmit}){
      const box=parent.createDiv({cls:"srs-query-box"});
      const input=box.createEl("input",{type:"search",value,attr:{placeholder,"aria-label":label,spellcheck:"false",autocomplete:"off"}});
      const list=box.createDiv({cls:"srs-query-suggestions",attr:{role:"listbox","aria-label":`${label} suggestions`}});list.hidden=true;
      let current=null,known=null;
      const accept=item=>{
        input.value=input.value.slice(0,current.start)+item.insert+input.value.slice(current.end);
        const at=current.start+item.insert.length;list.hidden=true;onInput(input.value);
        input.focus?.();input.setSelectionRange?.(at,at);
      };
      const suggest=()=>{
        list.empty();current=querySuggestions(input.value,input.selectionStart??input.value.length,known??=vocab());
        list.hidden=!current.items.length;
        for(const item of current.items){
          const option=list.createEl("button",{cls:"srs-query-suggestion",attr:{role:"option",type:"button"}});
          option.createSpan({text:item.label});if(item.detail)option.createSpan({text:item.detail,cls:"srs-muted"});
          option.onmousedown=e=>e.preventDefault?.();option.onclick=()=>accept(item);
        }
      };
      input.oninput=()=>{onInput(input.value);suggest();};
      input.onkeydown=e=>{
        if(e.key==="Escape"&&!list.hidden){list.hidden=true;e.preventDefault();}
        else if(e.key==="Tab"&&!list.hidden&&current?.items.length){e.preventDefault();accept(current.items[0]);}
        else if(e.key==="Enter"&&onSubmit){e.preventDefault?.();list.hidden=true;onSubmit(input.value);}
      };
      input.onblur=()=>{list.hidden=true;};
      return input;
    }
    async function showCardManager(available) {
      homepage.createEl("h3",{text:"Cards"});frontmatterCache.clear();
      // Draws run one at a time, so the screen can wait here for note text (see 16-search-text.js).
      const loading=homepage.createEl("p",{text:"Loading note fields…",cls:"srs-muted",attr:{role:"status"}});
      await noteTextSource.prepare(available);loading.hidden=true;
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
      // One query selects cards (QUERY.md lists the terms). Deck-legal queries save as decks.
      const filters=homepage.createDiv({cls:"srs-browser-filters"});
      const notePaths=new Set(),candidatePaths=new Set();
      for(const c of available){if(c.source?.path)notePaths.add(c.source.path);else for(const p of c.source?.candidates||[])candidatePaths.add(p);}
      for(const p of candidatePaths)if(api.vault.getAbstractFileByPath(p)?.stat)notePaths.add(p);
      const cardTags=card=>browserCardTags(browserStudyCard(card).source_tags,card);
      const vocab=()=>{
        const tagCounts=new Map(),count=(map,key)=>key&&map.set(key,(map.get(key)||0)+1),groups=new Map(),templates=new Map();
        for(const card of available)if(!card.retired){for(const tag of cardTags(card))count(tagCounts,tag);count(groups,card.group);count(templates,card.template_key);}
        const counted=map=>[...map].sort(([a],[b])=>a.localeCompare(b)).map(([v,n])=>[v,`${n.toLocaleString()} card${n===1?"":"s"}`]);
        return {tag:counted(tagCounts),group:counted(groups),rule:counted(groups),template:counted(templates),path:[...notePaths].sort(),
          deck:Object.keys(ctx.configuration.decks).map(id=>queryDeckRef(ctx.configuration.decks,id)).sort()};
      };
      const searchRow=filters.createDiv({cls:"srs-query-row"});
      // Searching every card is slow, so typing only marks the search pending; Enter or Search runs it.
      const runSearch=()=>{ctx.managerQuery=search.value;renderList();};
      const search=queryInput(searchRow,{value:ctx.managerQuery,label:"Search cards",placeholder:'Search: tag:bio -is:suspended due:<=7 "cell"',vocab,
        onInput:value=>showQueryStatus(value!==ctx.managerQuery),onSubmit:runSearch});
      searchRow.createEl("button",{text:"Search",cls:"mod-cta"}).onclick=runSearch;
      const sort=searchRow.createEl("select",{attr:{"aria-label":"Sort cards"}});
      for(const [value,text] of [["again","Most Again answers"],["due","Due date (soonest first)"],["duration","Most time spent"],["attempts","Most attempts"],["lapses","Most lifetime lapses"],["name","Card name"]])sort.createEl("option",{value,text:`Sort: ${text}`});
      sort.value=ctx.managerSort;
      const quick=filters.createDiv({cls:"srs-quick-filters"});
      const quickButtons=[];
      for(const [term,text] of [["is:due","Due"],["is:new","New"],["is:suspended","Suspended"],["is:attention","Needs attention"],["is:error","Content errors"]]){
        const button=quick.createEl("button",{text,attr:{title:term,"aria-pressed":"false"}});quickButtons.push([term,button]);
        button.onclick=()=>{search.value=toggleQueryTerm(search.value,term);runSearch();};
      }
      const saveDeck=quick.createEl("button",{text:"Save as deck"});
      // A bulk action applies to every matching card, after a confirming second click.
      const bulkAction=quick.createEl("select",{attr:{"aria-label":"Bulk action",title:"An action for every matching card"}});
      for(const [value,text] of [["","Bulk action…"],["suspend","Suspend"],["unsuspend","Unsuspend"],["reset","Reset to new"]])bulkAction.createEl("option",{value,text});
      bulkAction.value=ctx.managerBulkAction||"";
      const bulkApply=quick.createEl("button",{text:"Apply…",attr:{title:"Apply the chosen action to every matching card"}});
      const clear=quick.createEl("button",{text:"Clear search",cls:"srs-clear-filters"});
      const queryStatus=filters.createEl("p",{cls:"srs-query-status",attr:{role:"status"}});
      const bulkStatus=filters.createDiv({cls:"srs-bulk-status srs-muted",attr:{role:"status"}});
      let shownCards=[],bulkPlan=null;
      const plural=n=>`${n.toLocaleString()} card${n===1?"":"s"}`;
      // Each action: how it plans the shown cards, its confirm label, what it does, and how it runs.
      const bulkActions={
        suspend:{plan:()=>planSuspension(shownCards,ctx.states,true),confirm:n=>`Confirm: suspend ${plural(n)}`,
          explain:"These cards leave every review queue until unsuspended. Their schedules are kept, and Undo restores each card's previous setting.",
          run:cards=>ctx.runSuspension(true,cards)},
        unsuspend:{plan:()=>planSuspension(shownCards,ctx.states,false),confirm:n=>`Confirm: unsuspend ${plural(n)}`,
          explain:"These cards return to review with their schedules unchanged; overdue cards are due at once. Undo restores each card's previous setting.",
          run:cards=>ctx.runSuspension(false,cards)},
        reset:{plan:()=>{const plan=planReset(shownCards,ctx.states);return {chosen:plan.chosen.map(item=>item.card),skipped:plan.skipped};},
          confirm:n=>`Confirm: reset ${plural(n)} to new`,
          explain:"These cards lose their schedule and join the end of the new queue, limited by each deck's daily new-card limit. Review history, repetition and lapse counts are kept, and Undo reset restores the schedules.",
          run:cards=>ctx.runReset("reset",cards)},
      };
      const showLastBulk=()=>{
        bulkStatus.empty();const last=ctx.lastBulk;
        if(!last)return;
        if(last.kind==="reset"){
          bulkStatus.createSpan({text:`Last reset: ${plural(last.cards.length)} returned to new. `});
          bulkStatus.createEl("button",{text:"Undo reset"}).onclick=()=>ctx.runReset("undo",last.cards,{resetIds:last.resetIds});
        }else{
          bulkStatus.createSpan({text:`Last bulk action: ${plural(last.cards.length)} ${last.kind}ed. `});
          bulkStatus.createEl("button",{text:`Undo ${last.kind}`}).onclick=()=>ctx.undoLastSuspension();
        }
      };
      // New results or another action drop any pending confirmation and its message.
      const cancelBulk=()=>{bulkPlan=null;bulkApply.textContent="Apply…";showLastBulk();};
      showLastBulk();
      bulkAction.onchange=()=>{ctx.managerBulkAction=bulkAction.value;cancelBulk();};
      bulkApply.onclick=()=>{
        if(bulkPlan){const {action,cards}=bulkPlan;bulkPlan=null;return action.run(cards);}
        const action=bulkActions[bulkAction.value];
        bulkStatus.empty();
        if(!action){bulkStatus.textContent="Choose a bulk action first.";return;}
        const plan=action.plan(),skippedText=[...plan.skipped].map(([reason,n])=>`${n.toLocaleString()} ${reason}`).join(" · ");
        if(!plan.chosen.length){bulkStatus.textContent=`No matching cards to change${skippedText?` (${skippedText})`:""}.`;return;}
        bulkPlan={action,cards:plan.chosen};bulkApply.textContent=action.confirm(plan.chosen.length);
        bulkStatus.textContent=`${action.explain}${skippedText?` Skipped: ${skippedText}.`:""}`;
      };
      // The last search's error stays visible until the box is edited; then it says the results are stale.
      let queryError="";
      const showQueryStatus=pending=>{
        queryStatus.className=`srs-query-status ${!pending&&queryError?"srs-error":"srs-muted"}`;
        queryStatus.textContent=pending?"Press Enter or Search to update the results.":queryError;
      };
      queryHelp(filters,false);
      // Statistics load in the background so the editor opens at once (e.g. from Card settings).
      let report=analyticsCurrent(),audit=auditCards(available,report),reportError=null,editorStats=null;
      const statsStatus=filters.createEl("span",{cls:"srs-muted srs-stats-status"});
      const showStatsStatus=()=>{statsStatus.textContent=reportError?`Review statistics unavailable: ${reportError.message}`:
        report?`Review statistics: last ${ctx.analyticsDays} study days`:`Loading review statistics for the last ${ctx.analyticsDays} study days…`;};
      showStatsStatus();
      const summary=homepage.createDiv({cls:"srs-card-summary",attr:{role:"status","aria-live":"polite"}});
      const browser=homepage.createDiv({cls:"srs-card-browser"});
      const list=browser.createDiv({cls:"srs-card-list"}), editor=browser.createDiv({cls:"srs-card-editor"});
      const emptyEditor=()=>{editor.empty();editor.createEl("p",{text:"Select a card to preview its question and answer, suspend it, or edit its tags.",cls:"srs-empty"});};
      emptyEditor();
      const entries=available.map(card=>({card,fields:browserSearchFields(card,cardTags(card),noteTextSource.text(card))}));
      const searchContent=homepage.createEl("button",{text:"Search card content"});
      const scope=managerScope();
      searchContent.onclick=()=>checkContent(managerScope(),true);
      // Free words always search note fields where the note text source has them; other cards
      // need their rendered text, which Search card content produces.
      const unchecked=available.filter(c=>inScope(c,scope)&&!ctx.contentCache.has(c.id)&&!noteTextSource.covers(c)).length;
      if(unchecked)homepage.createEl("p",{text:`${unchecked.toLocaleString()} cards are searched by their properties only. Search card content to search their full text; front:, back: and content errors always need it.`,cls:"srs-muted"});
      const rowButtons=new Map();
      const dueDay=card=>cardDueDay(card,ctx.states.get(card.id),ctx.manifest.timing);
      const label=cardTitle;
      // Cards an on-demand session can never answer, and why.
      const unavailable=card=>card.retired?"retired":card.content_error?"with content errors":skipped.has(card.id)?"buried":null;
      const reviewable=card=>!unavailable(card);
      function updateReview(shown){
        confirmLarge=false;
        const plan=planBrowserSession(shown,{include:reviewInclude,unavailable,valueOf:card=>ctx.states.get(card.id),manifest:ctx.manifest,now:Date.now()});
        sessionCards=plan.ids;sessionSuspended=plan.suspended;
        const waiting=!report&&queryNeedsReport(tree);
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
        startOnDemand([...sessionCards],ctx.managerQuery.trim()||"Card browser results",sessionSuspended);
      };
      async function edit(card) {
        const token=ctx.operation;ctx.editedCardId=card.id;card=await rendered(card);if(ctx.disposed||token!==ctx.operation||ctx.editedCardId!==card.id)return;
        if(!leaveEditor())return;
        for(const [id,button] of rowButtons)button.setAttribute("aria-pressed",String(id===card.id));
        ctx.editedCardId=card.id;ctx.managerDirty=false;
        editorStats=ctx.showCardEditor(editor,card,{title:label(card),reviewable:reviewable(card),stats:()=>({report,audit}),
          browseNote:path=>{search.value=`${search.value.replace(/(^|\s)-?path:("(?:[^"\\]|\\.)*"|\S+)/g,"$1").trim()} path:${queryValue(path)}`.trim();runSearch();},
          close:()=>{emptyEditor();ctx.editedCardId=null;ctx.managerDirty=false;for(const button of rowButtons.values())button.setAttribute("aria-pressed","false");}});
      }
      // The last query that parsed stays in force while the box holds a broken one.
      let tree=null;
      const fieldsById=new Map(entries.map(entry=>[entry.card.id,entry.fields])),studyCards=new Map();
      const studyCard=card=>{if(!studyCards.has(card.id))studyCards.set(card.id,browserStudyCard(card));return studyCards.get(card.id);};
      // Rows show the rendered question and answer, shrunk, once their card renders. Visible
      // rows render in the background; a new search abandons the previous one's rendering.
      // Template scripts run only in the preview pane and in review.
      const showSide=(parent,html)=>{const side=parent.createDiv({cls:"srs-row-side"});dv.el("div",String(html||"").replace(/<script\b[\s\S]*?<\/script\s*>/gi,""),{container:side});};
      let rowToken=0;
      async function fillRows(items,token){
        for(const [i,{card,button,answer}] of items.entries()){
          const cached=ctx.contentCache.has(card.id),result=await rendered(card);
          if(ctx.disposed||token!==rowToken)return;
          answer.empty();
          if(result.content_error){answer.textContent=`Content error: ${result.content_error}`;answer.className="srs-row-answer srs-error-badge";}
          else{button.textContent=label(result);button.setAttribute("aria-label",`Edit ${label(result)}`);
            showSide(answer,result.frontText);showSide(answer,cardAnswerPart(result.backText,result.frontText));}
          if(!cached&&i%10===9)await new Promise(resolve=>setTimeout(resolve,0));
        }
      }
      function renderList() {
        const token=++rowToken;
        const today=dayNumber(Date.now(),ctx.manifest.timing);
        let predicate;
        try{
          const parsed=parseQuery(ctx.managerQuery);
          predicate=queryPredicate(parsed,{manifest:ctx.manifest,timing:ctx.manifest.timing,today,report,audit,studyCard,fields:card=>fieldsById.get(card.id),
            value:card=>ctx.states.get(card.id),morningDueDay:ctx.dueEnv?.dueDay,inDeck:deckMatches,resolveDeck:value=>resolveQueryDeck(ctx.configuration.decks,value)});
          tree=parsed;
        }catch(e){queryError=e.message;showQueryStatus(false);return;}
        const problem=tree&&queryDeckProblem(tree);
        queryError="";showQueryStatus(false);
        saveDeck.disabled=!tree||Boolean(problem);
        saveDeck.title=!tree?"Type a search to save it as a deck":problem?`Can't save as a deck: ${problem}`:"Create a study deck that selects these cards";
        for(const [term,button] of quickButtons)button.setAttribute("aria-pressed",String(new RegExp(`(^|\\s)${term}(?=\\s|$)`).test(ctx.managerQuery)));
        list.empty();rowButtons.clear();const rowCards=new Map();
        const matches=entries.filter(({card})=>!card.retired&&predicate(card));
        shownCards=matches.map(m=>m.card);
        cancelBulk();
        const sortBy={label,dueDay,lapses:card=>ctx.states.get(card.id)?.state?.lapses,stats:card=>report?.cards.get(card.id)};
        matches.sort((a,b)=>compareBrowserCards(ctx.managerSort,a.card,b.card,sortBy));
        summary.textContent=!report&&queryNeedsReport(tree)?"Loading review statistics…":`${matches.length.toLocaleString()} matching cards`;
        updateReview(matches.map(m=>m.card));
        if(!matches.length&&(report||!queryNeedsReport(tree)))list.createEl("p",{text:"No cards match this search.",cls:"srs-empty"});
        let offset=0, more;
        const page=()=>{
          if(more)more.remove();
          const now=Date.now(),items=[];
          for(const {card} of matches.slice(offset,offset+50)) {
            const {kind,suspended,day}=browserRowStatus(card,ctx.states.get(card.id),ctx.manifest,now);
            const row=list.createDiv({cls:`srs-card-row srs-row-${kind}${suspended?" srs-row-suspended":""}`});
            const button=row.createEl("button",{text:label(card),attr:{"aria-label":`Edit ${label(card)}`,"aria-pressed":String(ctx.editedCardId===card.id)}});
            rowButtons.set(card.id,button);rowCards.set(card.id,card);
            // The whole row selects the card; the title button keeps it reachable by keyboard.
            button.onclick=e=>{e?.stopPropagation?.();edit(card);};row.onclick=()=>edit(card);
            const answer=row.createDiv({cls:"srs-row-answer"});
            items.push({card,button,answer});
            const stats=report?.cards.get(card.id);
            if(report)row.createEl("small",{text:`${stats?.attempts||0} attempts · ${stats?.again||0} Again · ${((stats?.duration||0)/60000).toFixed(1)} min`});
            const reasons=audit?.get(card.id);
            if(reasons)row.createEl("small",{text:reasons.map(key=>AUDIT_REASONS[key].label).join(" · "),cls:"srs-attention-badge"});
            if(card.content_error)row.createEl("small",{text:"Content error",cls:"srs-error-badge"});
            row.createEl("span",{text:browserRowText(card,{suspended,day},ctx.manifest)});
          }
          offset+=50;
          if(offset<matches.length){more=list.createEl("button",{text:"Show more cards"});more.onclick=page;}else more=null;
          fillRows(items,token);
        };page();
        // Up and Down move through the rows, previewing each card, as in Anki's browser.
        list.onkeydown=e=>{
          if(e.key!=="ArrowDown"&&e.key!=="ArrowUp")return;
          let ids=[...rowButtons.keys()];if(!ids.length)return;
          e.preventDefault?.();
          const at=ids.indexOf(ctx.editedCardId),next=at<0?0:at+(e.key==="ArrowDown"?1:-1);
          if(next<0)return;
          if(next>=ids.length){if(!more)return;page();ids=[...rowButtons.keys()];}
          const id=ids[next],button=rowButtons.get(id);
          button.focus?.();button.scrollIntoView?.({block:"nearest"});edit(rowCards.get(id));
        };
      }
      sort.onchange=()=>{ctx.managerSort=sort.value;renderList();};
      saveDeck.onclick=()=>{if(search.value!==ctx.managerQuery)runSearch();if(saveDeck.disabled||!leaveEditor())return;ctx.pendingDeckQuery=ctx.managerQuery.trim();ctx.editingDeckId=null;ctx.managing=false;ctx.panel="deck";ctx.guardedDraw();};
      // Clearing keeps the sort.
      clear.onclick=()=>{ctx.managerQuery="";ctx.editedCardId=null;ctx.guardedDraw();};
      renderList();
      const selected=available.find(card=>card.id===ctx.editedCardId);if(selected)edit(selected);
      if(!report)loadAnalytics({quiet:true}).then(loaded=>{
        if(!list.isConnected)return;
        report=loaded;audit=auditCards(available,report);showStatsStatus();renderList();editorStats?.();
      },error=>{if(list.isConnected){reportError=error;showStatsStatus();}});
    }
}
