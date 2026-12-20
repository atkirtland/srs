    // `suspended` lists cards that were suspended when chosen; only those may be
    // reviewed while suspended, so suspending a card mid-session still removes it.
    function startOnDemand(ids,label,suspended=[]){
      onDemand={ids,members:new Set(ids),done:new Set(),suspended:new Set(suspended),label};
      panel="";managing=false;managerDirty=false;reviewing=true;guardedDraw();
    }
    function sessionKind(card){const s=states.get(card.id)?.state;return !s||s.state===State.New?"new":s.state===State.Review?"review":"intraday";}
    // Unanswered cards in list order; answered cards return only while a learning
    // step is in reach. Due learning cards go first, like Anki's filtered decks.
    function onDemandQueue(){
      const now=Date.now(),due=[],ahead=[],remaining=[],n={new:0,learning:0,review:0,errors:0};let waiting=0;
      for(const id of onDemand.ids){
        const card=runtimeCards?.[runtimePositions.get(id)],value=states.get(id);
        if(!card||card.retired||skipped.has(id)||(cardSuspended(card,value)&&!onDemand.suspended.has(id)))continue;
        if(onDemand.done.has(id)){
          const q=value?.state?.queue;
          if(q!==1&&q!==4)continue;
          if(queueKind(card,value,manifest,now)!=="intraday")waiting++;
          else (value.state.due<=now?due:ahead).push(card);
        }else remaining.push(card);
        const kind=sessionKind(card);n[kind==="intraday"?"learning":kind]++;if(card.content_error)n.errors++;
      }
      const byDue=(a,b)=>states.get(a.id).state.due-states.get(b.id).state.due;
      return {...n,waiting,cards:[...due.sort(byDue),...remaining,...ahead.sort(byDue)]};
    }
    function openCardSettings(card) {
      if(!leaveEditor())return;
      panel="";managing=true;editedCardId=card.id;managerDirty=false;guardedDraw();
    }
    function leaveEditor() {
      if(managerDirty){notice.textContent="You have unsaved changes. Save them or use the discard/close action before navigating.";return false;}
      return true;
    }
    function showDecks(queue,available) {
      homepage.createEl("h2",{text:"Decks"});
      homepage.createEl("p",{text:"Choose a deck to study, or browse its cards. Counts include subdecks.",cls:"srs-muted"});
      const filters=homepage.createDiv({cls:"srs-deck-filters"});
      const search=filters.createEl("input",{type:"search",value:deckQuery,attr:{placeholder:"Find a deck…","aria-label":"Find a deck"}});
      const expand=filters.createEl("button",{text:"Expand all"}),collapse=filters.createEl("button",{text:"Collapse all"});
      filters.createEl("button",{text:"New deck"}).onclick=()=>{editingDeckId=null;panel="deck";guardedDraw();};
      const list=homepage.createDiv({cls:"srs-deck-list"});
      function render() {
        list.empty();const query=deckQuery.trim().toLocaleLowerCase();
        const matches=node=>node.name.toLocaleLowerCase().includes(query)||node.children.some(matches);
        // The strictest limit among a deck and its ancestors applies to it; ties go to the deck's own.
        const effective=(n,inherited)=>Object.fromEntries(["new","review"].map(kind=>{
          const own=n[`${kind}_limit`],above=inherited?.[kind];
          return [kind,own!=null&&(!above||own<=above.value)?{value:own,own:true}:above&&{value:above.value,own:false}];
        }));
        const build=(nodes,container,inherited=null)=>{for(const n of nodes) {
          const limits=effective(n,inherited);
          if(query && !matches(n))continue;
          const details=container.createEl("details",{cls:"srs-deck"});
          details.open=Boolean(query)||expandedDecks.has(n.id);
          details.ontoggle=()=>{if(query)return;if(details.open)expandedDecks.add(n.id);else expandedDecks.delete(n.id);};
          const summary=details.createEl("summary",{attr:{"aria-label":n.name}});
          summary.createEl("span",{text:n.name.split("::").at(-1),cls:"srs-deck-name"});
          const badges=summary.createDiv({cls:"srs-deck-counts"});showCounts(badges,n,null,limits);
          const buttons=summary.createDiv({cls:"srs-deck-actions"});
          buttons.createEl("button",{text:"Review",attr:{"aria-label":`Review ${n.name}`}}).onclick=e=>{e.preventDefault();selectedDeck=n.id;onDemand=null;reviewing=true;guardedDraw();};
          buttons.createEl("button",{text:"Browse cards",attr:{"aria-label":`Browse cards in ${n.name}`}}).onclick=e=>{
            e.preventDefault();managerQuery=deckTerm(n.id);editedCardId=null;managing=true;guardedDraw();
          };
          buttons.createEl("button",{text:"Edit",attr:{"aria-label":`Edit deck ${n.name}`}}).onclick=e=>{e.preventDefault();editingDeckId=n.id;panel="deck";guardedDraw();};
          const children=details.createDiv({cls:"srs-subdecks"});build(n.children,children,limits);
          if(!n.children.length)details.open=false;
        }};build(queue.tree,list);
        if(!list.children.length)list.createEl("p",{text:"No decks match. Try another name.",cls:"srs-empty"});
      }
      search.oninput=()=>{deckQuery=search.value;render();};
      expand.onclick=()=>{const add=nodes=>{for(const n of nodes){expandedDecks.add(n.id);add(n.children);}};add(queue.tree);render();};
      collapse.onclick=()=>{expandedDecks.clear();deckQuery="";search.value="";render();};
      render();showErrors(available);
    }
