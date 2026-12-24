    function writeCardSettings(card,changes) {
      return withStoreLock(identity,async()=>{
        if((await json(`${dataRoot}/manifest.json`)).revision!==manifest.revision)throw Error("Catalog changed; reopen the view");
        await syncIndex();
        const row=await index.get("card_settings",card.id);
        const event=cardSettingsEvent(card,changes,{fields:row?.fields,deviceId,now:Date.now()});
        validateEvent(event,manifest.import_id);
        const logPath=await appendReview(store,`${dataRoot}/reviews`,event);
        reviewFileMap().set(logPath,api.vault.getAbstractFileByPath(logPath));
        dirty.add(logPath);await syncIndex();
      });
    }
    async function saveCardSettings(card,changes) {
      if(busy)return;
      if(!Object.keys(changes).length){managerDirty=false;notice.textContent="No settings changed.";return;}
      busy=true;homepage.querySelectorAll("button").forEach(button=>button.disabled=true);
      try {
        await writeCardSettings(card,changes);
        managerDirty=false;await draw();notice.textContent="Card settings saved.";
      }catch(e){message(e);homepage.querySelectorAll("button").forEach(button=>button.disabled=false);}
      finally{busy=false;if(pending && !managerDirty){pending=false;scheduleRefresh();}}
    }
    // Suspending from the review screen keeps the session going; Undo restores the
    // card's previous explicit setting (null returns it to the imported default).
    let lastSuspension=null;
    async function suspendFromReview(card) {
      // Like Undo, a tap during the redraw after an answer waits rather than vanishing.
      if(!await whenIdle()||shown!==card)return;
      busy=true;actions.querySelectorAll("button").forEach(b=>b.disabled=true);secondaryActions.querySelectorAll("button").forEach(b=>b.disabled=true);
      try {
        const previous=card.card_settings?.suspended??null,session=onDemand,allowed=session?.suspended.delete(card.id);
        try{await writeCardSettings(card,{suspended:true});}catch(e){if(allowed)session.suspended.add(card.id);throw e;}
        lastSuspension={card,previous,deck:selectedDeck,group:activeGroup,session,allowed};
        await draw();
      }catch(e){clearCard();message(e);notice.textContent+=" — review paused. Refresh to retry.";}
      finally{busy=false;if(pending){pending=false;scheduleRefresh();}}
    }
    async function undoSuspension() {
      const target=lastSuspension;
      if(!target||!await whenIdle()||lastSuspension!==target)return;
      busy=true;
      try {
        await writeCardSettings(target.card,{suspended:target.previous});
        if(target.allowed)target.session.suspended.add(target.card.id);
        lastSuspension=null;selectedDeck=target.deck;
        panel="";managing=false;reviewing=true;
        await draw();notice.textContent="Suspension undone.";
      }catch(e){message(e);}
      finally{busy=false;if(pending){pending=false;scheduleRefresh();}}
    }
    async function draw(){
      const epoch=sessionCache.epoch;readyEpoch=-1;
      await drawContents();
      if(epoch===sessionCache.epoch)readyEpoch=epoch;
    }
    async function drawContents() {
      if(disposed)return;
      clearCard();counts.empty();notice.textContent="";
      host.setAttribute("data-reviewing",String(reviewing&&!managing&&!panel));
      answerFeedback.empty();
      if(!(reviewing&&!managing&&!panel))lastSuspension=null;
      if(lastSuspension){
        answerFeedback.createEl("span",{text:"Card suspended"});
        answerFeedback.createEl("button",{text:"Undo"}).onclick=undoSuspension;
      }else if(reviewing&&!managing&&!panel&&undoReview()){
        const last=undoReview(),label=RATING_LABELS[last.event.rating-1];
        answerFeedback.createEl("span",{text:`Saved: ${label}`,attr:{"data-rating":String(last.event.rating)}});
        answerFeedback.createEl("button",{text:"Undo"}).onclick=()=>undoButton.onclick();
      }
      sizeReviewer();
      content.scrollTop=0;
      home.setAttribute("aria-pressed",String(!panel && !managing && !reviewing));
      profilesButton.setAttribute("aria-pressed",String(panel==="profiles"));
      sourcesButton.setAttribute("aria-pressed",String(panel==="sources"));
      analyticsButton.setAttribute("aria-pressed",String(panel==="analytics"));
      addNoteButton.setAttribute("aria-pressed",String(panel==="add"));
      manage.setAttribute("aria-pressed",String(managing));
      const {snapshot,available}=await prepareRuntime();
      if(panel==="analytics")await loadAnalytics();
      if(panel==="analytics"){showAnalytics(available);return;}
      if(panel==="add"){await showAddNotePanel();return;}
      if(panel){showConfiguration(panel,available);return;}
      if(managing){await showCardManager(available);return;}
      if(!reviewing && manifest.scheduling) {
        const queue={tree:await measure("Deck screen",()=>schedulingIndex.tree(activeGroup))};
        showDecks(queue,available);notice.textContent=`${cards.length.toLocaleString()} cards · ${knownErrors.size.toLocaleString()} known content errors · ${(Math.max(0,schedulingIndex.counts().total-new Set([...contentCache.keys(),...scanProgress.results.keys()]).size)).toLocaleString()} unchecked`;
        return;
      }
      await showReview(available,snapshot);
    }
    // The review screen: the session's next card, its answer buttons and card menu.
    async function showReview(available,snapshot) {
      const queue=onDemand?onDemandQueue():await measure("Selected queue",()=>schedulingIndex?schedulingIndex.queue(selectedDeck,activeGroup):reviewQueueV2(available,states,snapshot.activity,manifest,Date.now(),{group:activeGroup,deckId:selectedDeck,memberships:membershipCache.size?membershipCache:null}));
      if(onDemand){
        context.createEl("h2",{text:`On demand: ${onDemand.label}`});
        context.createEl("button",{text:"Back to cards"}).onclick=()=>{onDemand=null;managing=true;guardedDraw();};
        context.createEl("button",{text:"End session"}).onclick=()=>{onDemand=null;reviewing=false;selectedDeck=null;guardedDraw();};
      }else{
      context.createEl("h2",{text:configuration.decks[selectedDeck]?.name||activeGroup||"All decks"});
      context.createEl("button",{text:"Browse cards"}).onclick=()=>{managerQuery=deckTerm(selectedDeck);editedCardId=null;managing=true;guardedDraw();};
      }

      // Session skips do not change states, event logs, or the displayed counts.
      const renderGeneration=sourceGeneration;
      let card=queue.cards.find(c=>!skipped.has(c.id));
      if(card){card=await measure("Render selected card",()=>rendered(card));const i=runtimePositions.get(card.id);available[i]=card;}
      if(disposed||renderGeneration!==sourceGeneration){pending=true;return;}
      const activeKind=!card?null:onDemand?sessionKind(card):schedulingIndex?.kinds.get(card.id)??queueKind(card,states.get(card.id),manifest,Date.now());
      if(onDemand)showCounts(counts,queue,activeKind);
      else{showCounts(counts,{...queue,errors:schedulingIndex?.counts(selectedDeck,activeGroup).errors??contentProblems(available).length},activeKind);showErrors(available);}
      if(!card){
        front.textContent=emptyQueueMessage(onDemand,queue.waiting);
        if(undoReview()){cardHeader.hidden=false;cardMenu.hidden=false;cardName.textContent="Review complete";reviewInput={revealed:false,run:action=>{if(action==="undo")undoButton.onclick();}};}
        return;
      }
      shown=card;started=Date.now();
      cardHeader.hidden=false;
      cardName.textContent=reviewCardName(card);
      const skip=()=>{skipped.add(card.id);schedulingIndex?.bury(card.id);guardedDraw();};
      secondaryActions.createEl("button",{text:"Bury"}).onclick=skip;
      secondaryActions.createEl("button",{text:"Suspend",attr:{title:"Suspend this card until you unsuspend it in Cards"}}).onclick=()=>suspendFromReview(card);
      cardMenu.hidden=false;
      source.createEl("button",{text:"Card settings"}).onclick=()=>{cardMenu.open=false;openCardSettings(card);};
      if(card.source?.path)source.createEl("button",{text:"Open source"}).onclick=()=>{cardMenu.open=false;api.workspace.openLinkText(card.source.path,"","tab");};
      if(card.source?.path)source.createEl("button",{text:"Sync source file"}).onclick=()=>{cardMenu.open=false;runMaintenance('sync',{sourcePath:card.source.path});};
      if(card.content_error){front.textContent=card.content_error;actions.createEl("button",{text:"Rating unavailable"}).disabled=true;return;}
      displayCardContent(front,card.frontText);
      let adapter;
      try {adapter=createScheduler(effectiveSettings(card,manifest));if(!snapshot.latest.has(card.id)){const value=current(card,await baseline(card));states.set(card.id,value);if(!card.baseline)schedulingIndex?.update(card,value);}}
      catch(e){message(e);actions.createEl("button",{text:"Rating unavailable"}).disabled=true;return;}
      const reveal=actions.createEl("button",{text:"Show answer",cls:"mod-cta"});
      swipeAction=direction=>{if(direction==="left")reveal.onclick();};
      reviewInput={revealed:false,run:action=>{if(action==="reveal")reveal.onclick();else if(action==="undo")undoButton.onclick();}};
      reveal.onclick=()=>{
        if(busy||shown!==card)return;
        try {
          displayCardContent(back,card.backText,true);compactReviewAnswer(front,back,card.template.back.includes("{{FrontSide}}"));actions.empty();content.scrollTop=0;
          if(card.source?.kind==="block" && !String(card.fields?.Back||"").trim()) {
            back.createEl("button",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
          }
          swipeAction=direction=>answer(card,direction==="left"?3:1);
          reviewInput={revealed:true,run:action=>{if(action==="undo")undoButton.onclick();else if(REVIEW_RATINGS.includes(action))answer(card,REVIEW_RATINGS.indexOf(action)+1);}};
          for(const [i,label]of RATING_LABELS.entries()) {
            const now=Date.now();
            const preview=adapter.nextState({card,state:states.get(card.id).state,manifest,now,rating:i+1});
            actions.createEl("button",{text:`${label} (${reviewIntervalLabel(preview,now,manifest.timing)})`,attr:{title:`Shortcut: ${i+1}${i===2?" or Space":""}`}}).onclick=()=>answer(card,i+1);
          }
        }catch(e){swipeAction=null;reviewInput=null;message(e);actions.empty();}
      };
    }
    async function answer(card,rating) {
      if(busy||shown!==card||card.content_error)return;
      busy=true;actions.querySelectorAll("button").forEach(b=>b.disabled=true);
      const session=onDemand;
      // A card suspended only by its imported queue would lose that suspension with
      // the new state, so answering it records the suspension as a card setting.
      const keepSuspended=card.card_settings?.suspended==null&&cardSuspended(card,states.get(card.id));
      try {
        const result=await withStoreLock(identity,async()=>{
          if((await json(`${dataRoot}/manifest.json`)).revision!==manifest.revision)throw Error("Catalog changed; reopen the view");
          const latestConfig=await runtimeConfiguration();
          if(canonical({templates:latestConfig.templates,study:latestConfig.study})!==configKey)return "Configuration changed. Queue refreshed.";
          await syncIndex();
          if(canonical(await index.cardSettingsFor(card.id))!==canonical(card.card_settings))return "Card settings changed. Queue refreshed.";
          const priorLatest=await index.get("latest",card.id),previousState=states.get(card.id);
          const value=current(card,previousState.state,priorLatest);
          if(value.parent!==previousState.parent)return "Card reviewed on another device. Queue refreshed.";
          const live=await resolveSource(card);
          if(canonical(live.fields)!==canonical(card.fields))return "Source changed. Queue refreshed.";
          const now=Date.now(),adapter=createScheduler(effectiveSettings(card,manifest));
          // Only an on-demand session offers cards outside the queue; FSRS uses the real elapsed time.
          const early=queueKind(card,value,manifest,now)===null;
          const next=adapter.nextState({card,state:value.state,manifest,now,rating});
          const schedulerConfigId=await saveSchedulerConfig(store,`${dataRoot}/scheduler-configs`,adapter);
          const event=answerEvent({card,value,next,rating,now,started,early,schedulerConfigId,deviceId,manifest,
            profileId:studyProfileId(card,configuration,manifest)});
          validateEvent(event,manifest.import_id);
          const logPath=await appendReview(store,`${dataRoot}/reviews`,event);
          undoStack.push({event,path:logPath,deck:selectedDeck,group:activeGroup,priorLatest,previousState,onDemand:session});
          if(session?.members.has(card.id))session.done.add(card.id);
          if(undoStack.length>UNDO_LIMIT)undoStack.shift();undoButton.disabled=false;lastSuspension=null;
          reviewFileMap().set(logPath,api.vault.getAbstractFileByPath(logPath));
          dirty.add(logPath);await syncIndex();return null;
        });
        if(!result&&keepSuspended)await writeCardSettings(card,{suspended:true});
        await draw();if(result)notice.textContent=result;
      }catch(e){clearCard();message(e);notice.textContent+=" — review paused. Refresh to retry.";}
      finally{busy=false;if(pending){pending=false;scheduleRefresh();}}
    }
