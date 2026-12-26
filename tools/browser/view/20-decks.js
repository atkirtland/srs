import { State } from "../vendor/ts-fsrs-5.2.3.js";
import { cardSuspended, queueKind } from "../browser-v2.js";

export function install(ctx) {
    const {homepage, notice, deckOpen, skipped, showCounts, showErrors} = ctx;
    Object.assign(ctx, {startOnDemand, sessionKind, onDemandQueue, openCardSettings, leaveEditor, showDecks});
    // `suspended` lists cards that were suspended when chosen; only those may be
    // reviewed while suspended, so suspending a card mid-session still removes it.
    function startOnDemand(ids,label,suspended=[]){
      ctx.onDemand={ids,members:new Set(ids),done:new Set(),suspended:new Set(suspended),label};
      ctx.panel="";ctx.managing=false;ctx.managerDirty=false;ctx.reviewing=true;ctx.guardedDraw();
    }
    function sessionKind(card){const s=ctx.states.get(card.id)?.state;return !s||s.state===State.New?"new":s.state===State.Review?"review":"intraday";}
    // Unanswered cards in list order; answered cards return only while a learning
    // step is in reach. Due learning cards go first, like Anki's filtered decks.
    function onDemandQueue(){
      const now=Date.now(),due=[],ahead=[],remaining=[],n={new:0,learning:0,review:0,errors:0};let waiting=0;
      for(const id of ctx.onDemand.ids){
        const card=ctx.runtimeCards?.[ctx.runtimePositions.get(id)],value=ctx.states.get(id);
        if(!card||card.retired||skipped.has(id)||(cardSuspended(card,value)&&!ctx.onDemand.suspended.has(id)))continue;
        if(ctx.onDemand.done.has(id)){
          const q=value?.state?.queue;
          if(q!==1&&q!==4)continue;
          if(queueKind(card,value,ctx.manifest,now)!=="intraday")waiting++;
          else (value.state.due<=now?due:ahead).push(card);
        }else remaining.push(card);
        const kind=sessionKind(card);n[kind==="intraday"?"learning":kind]++;if(card.content_error)n.errors++;
      }
      const byDue=(a,b)=>ctx.states.get(a.id).state.due-ctx.states.get(b.id).state.due;
      return {...n,waiting,cards:[...due.sort(byDue),...remaining,...ahead.sort(byDue)]};
    }
    function openCardSettings(card) {
      if(!leaveEditor())return;
      ctx.panel="";ctx.managing=true;ctx.editedCardId=card.id;ctx.managerDirty=false;ctx.guardedDraw();
    }
    function leaveEditor() {
      if(ctx.managerDirty){notice.textContent="You have unsaved changes. Save them or use the discard/close action before navigating.";return false;}
      return true;
    }
    function showDecks(queue,available) {
      homepage.createEl("h2",{text:"Decks"});
      homepage.createEl("p",{text:"Choose a deck to study, or browse its cards. Counts include subdecks.",cls:"srs-muted"});
      const filters=homepage.createDiv({cls:"srs-deck-filters"});
      const search=filters.createEl("input",{type:"search",value:ctx.deckQuery,attr:{placeholder:"Find a deck…","aria-label":"Find a deck"}});
      const expand=filters.createEl("button",{text:"Expand all"}),collapse=filters.createEl("button",{text:"Collapse all"});
      filters.createEl("button",{text:"New deck"}).onclick=()=>{ctx.editingDeckId=null;ctx.panel="deck";ctx.guardedDraw();};
      const list=homepage.createDiv({cls:"srs-deck-list"});
      function render() {
        list.empty();const query=ctx.deckQuery.trim().toLocaleLowerCase();
        const matches=node=>node.name.toLocaleLowerCase().includes(query)||node.children.some(matches);
        // The strictest limit among a deck and its ancestors applies to it; ties go to the deck's own.
        const effective=(n,inherited)=>Object.fromEntries(["new","review"].map(kind=>{
          const own=n[`${kind}_limit`],above=inherited?.[kind];
          return [kind,own!=null&&(!above||own<=above.value)?{value:own,own:true}:above&&{value:above.value,own:false}];
        }));
        // Counts are what studying the deck would show now, after daily limits, so a deck
        // opens by default while one of its subdecks still has cards left today.
        const due=n=>(n.new??n.fresh??0)+(n.learning||0)+(n.review||0)>0;
        const build=(nodes,container,inherited=null)=>{for(const n of nodes) {
          const limits=effective(n,inherited);
          if(query && !matches(n))continue;
          // Decks with nothing left today are drawn compact and muted, so the ones with work stand out.
          const details=container.createEl("details",{cls:due(n)?"srs-deck":"srs-deck srs-deck-done"});
          // Opening or closing a deck yourself overrides the default until reload.
          let shown=n.children.length>0&&(Boolean(query)||(deckOpen.get(n.id)??n.children.some(due)));
          details.open=shown;
          details.ontoggle=()=>{if(query||details.open===shown)return;shown=details.open;deckOpen.set(n.id,shown);};
          const summary=details.createEl("summary",{attr:{"aria-label":n.name}});
          summary.createEl("span",{text:n.name.split("::").at(-1),cls:"srs-deck-name"});
          const badges=summary.createDiv({cls:"srs-deck-counts"});showCounts(badges,n,null,limits);
          const buttons=summary.createDiv({cls:"srs-deck-actions"});
          buttons.createEl("button",{text:"Review",attr:{"aria-label":`Review ${n.name}`}}).onclick=e=>{e.preventDefault();ctx.selectedDeck=n.id;ctx.onDemand=null;ctx.reviewing=true;ctx.guardedDraw();};
          buttons.createEl("button",{text:"Browse cards",attr:{"aria-label":`Browse cards in ${n.name}`}}).onclick=e=>{
            e.preventDefault();ctx.managerQuery=ctx.deckTerm(n.id);ctx.editedCardId=null;ctx.managing=true;ctx.guardedDraw();
          };
          buttons.createEl("button",{text:"Edit",attr:{"aria-label":`Edit deck ${n.name}`}}).onclick=e=>{e.preventDefault();ctx.editingDeckId=n.id;ctx.panel="deck";ctx.guardedDraw();};
          const children=details.createDiv({cls:"srs-subdecks"});build(n.children,children,limits);
        }};build(queue.tree,list);
        if(!list.children.length)list.createEl("p",{text:"No decks match. Try another name.",cls:"srs-empty"});
      }
      search.oninput=()=>{ctx.deckQuery=search.value;render();};
      const setAll=(open)=>{const set=nodes=>{for(const n of nodes){deckOpen.set(n.id,open);set(n.children);}};set(queue.tree);};
      expand.onclick=()=>{setAll(true);render();};
      collapse.onclick=()=>{setAll(false);ctx.deckQuery="";search.value="";render();};
      render();showErrors(available);
    }
}
