import { appendReview, canonical, saveSchedulerConfig, validateEvent, withStoreLock } from "../browser-core.js";
import { createScheduler } from "../browser-scheduler.js";
import { REVIEW_RATINGS, cardSuspended, compactReviewAnswer, effectiveSettings, queueKind, reviewIntervalLabel, reviewQueueV2 } from "../browser-v2.js";
import { studyProfileId } from "../browser-study.js";
import { RATING_LABELS, answerEvent, cardSettingsEvent, emptyQueueMessage, reviewCardName } from "../browser-review.js";

export function install(ctx) {
    const {
      actions, addNoteButton, analyticsButton, answerFeedback, api, back, cardHeader, cardMenu,
      cardName, content, context, counts, dataRoot, front, home, homepage, host, identity, manage,
      notice, profilesButton, secondaryActions, sizeReviewer, source, sourcesButton, UNDO_LIMIT,
      undoButton, undoReview, undoStack, activeGroup, dirty, measure, scanProgress, sessionCache,
      skipped, store, rendered, runMaintenance, json, resolveSource, runtimeConfiguration, baseline,
      current, reviewFileMap, syncIndex, clearCard, contentProblems, displayCardContent, message,
      showCounts, showErrors, onDemandQueue, openCardSettings, sessionKind, showDecks, loadAnalytics,
      showAnalytics, deckTerm, showCardManager, showAddNotePanel, showConfiguration
    } = ctx;
    Object.assign(ctx, {saveCardSettings, draw});
    function writeCardSettings(card,changes) {
      return withStoreLock(identity,async()=>{
        if((await json(`${dataRoot}/manifest.json`)).revision!==ctx.manifest.revision)throw Error("Catalog changed; reopen the view");
        await syncIndex();
        const row=await ctx.index.get("card_settings",card.id);
        const event=cardSettingsEvent(card,changes,{fields:row?.fields,deviceId:ctx.deviceId,now:Date.now()});
        validateEvent(event,ctx.manifest.import_id);
        const logPath=await appendReview(store,`${dataRoot}/reviews`,event);
        reviewFileMap().set(logPath,api.vault.getAbstractFileByPath(logPath));
        dirty.add(logPath);await syncIndex();
      });
    }
    async function saveCardSettings(card,changes) {
      if(ctx.busy)return;
      if(!Object.keys(changes).length){ctx.managerDirty=false;notice.textContent="No settings changed.";return;}
      ctx.busy=true;homepage.querySelectorAll("button").forEach(button=>button.disabled=true);
      try {
        await writeCardSettings(card,changes);
        ctx.managerDirty=false;await draw();notice.textContent="Card settings saved.";
      }catch(e){message(e);homepage.querySelectorAll("button").forEach(button=>button.disabled=false);}
      finally{ctx.busy=false;if(ctx.pending && !ctx.managerDirty){ctx.pending=false;ctx.scheduleRefresh();}}
    }
    // Suspending from the review screen keeps the session going; Undo restores the
    // card's previous explicit setting (null returns it to the imported default).
    let lastSuspension=null;
    async function suspendFromReview(card) {
      // Like Undo, a tap during the redraw after an answer waits rather than vanishing.
      if(!await ctx.whenIdle()||ctx.shown!==card)return;
      ctx.busy=true;actions.querySelectorAll("button").forEach(b=>b.disabled=true);secondaryActions.querySelectorAll("button").forEach(b=>b.disabled=true);
      try {
        const previous=card.card_settings?.suspended??null,session=ctx.onDemand,allowed=session?.suspended.delete(card.id);
        try{await writeCardSettings(card,{suspended:true});}catch(e){if(allowed)session.suspended.add(card.id);throw e;}
        lastSuspension={card,previous,deck:ctx.selectedDeck,group:activeGroup,session,allowed};
        await draw();
      }catch(e){clearCard();message(e);notice.textContent+=" — review paused. Refresh to retry.";}
      finally{ctx.busy=false;if(ctx.pending){ctx.pending=false;ctx.scheduleRefresh();}}
    }
    async function undoSuspension() {
      const target=lastSuspension;
      if(!target||!await ctx.whenIdle()||lastSuspension!==target)return;
      ctx.busy=true;
      try {
        await writeCardSettings(target.card,{suspended:target.previous});
        if(target.allowed)target.session.suspended.add(target.card.id);
        lastSuspension=null;ctx.selectedDeck=target.deck;
        ctx.panel="";ctx.managing=false;ctx.reviewing=true;
        await draw();notice.textContent="Suspension undone.";
      }catch(e){message(e);}
      finally{ctx.busy=false;if(ctx.pending){ctx.pending=false;ctx.scheduleRefresh();}}
    }
    async function draw(){
      const epoch=sessionCache.epoch;ctx.readyEpoch=-1;
      await drawContents();
      if(epoch===sessionCache.epoch)ctx.readyEpoch=epoch;
    }
    async function drawContents() {
      if(ctx.disposed)return;
      clearCard();counts.empty();notice.textContent="";
      host.setAttribute("data-reviewing",String(ctx.reviewing&&!ctx.managing&&!ctx.panel));
      answerFeedback.empty();
      if(!(ctx.reviewing&&!ctx.managing&&!ctx.panel))lastSuspension=null;
      if(lastSuspension){
        answerFeedback.createEl("span",{text:"Card suspended"});
        answerFeedback.createEl("button",{text:"Undo"}).onclick=undoSuspension;
      }else if(ctx.reviewing&&!ctx.managing&&!ctx.panel&&undoReview()){
        const last=undoReview(),label=RATING_LABELS[last.event.rating-1];
        answerFeedback.createEl("span",{text:`Saved: ${label}`,attr:{"data-rating":String(last.event.rating)}});
        answerFeedback.createEl("button",{text:"Undo"}).onclick=()=>undoButton.onclick();
      }
      sizeReviewer();
      content.scrollTop=0;
      ctx.syncToolbar();
      const {snapshot,available}=await ctx.prepareRuntime();
      if(ctx.panel==="analytics")await loadAnalytics();
      if(ctx.panel==="analytics"){showAnalytics(available);return;}
      if(ctx.panel==="add"){await showAddNotePanel();return;}
      if(ctx.panel){showConfiguration(ctx.panel,available);return;}
      if(ctx.managing){await showCardManager(available);return;}
      if(!ctx.reviewing && ctx.manifest.scheduling) {
        const queue={tree:await measure("Deck screen",()=>ctx.schedulingIndex.tree(activeGroup))};
        showDecks(queue,available);notice.textContent=`${ctx.cards.length.toLocaleString()} cards · ${ctx.knownErrors.size.toLocaleString()} known content errors · ${(Math.max(0,ctx.schedulingIndex.counts().total-new Set([...ctx.contentCache.keys(),...scanProgress.results.keys()]).size)).toLocaleString()} unchecked`;
        return;
      }
      await showReview(available,snapshot);
    }
    // The review screen: the session's next card, its answer buttons and card menu.
    async function showReview(available,snapshot) {
      const queue=ctx.onDemand?onDemandQueue():await measure("Selected queue",()=>ctx.schedulingIndex?ctx.schedulingIndex.queue(ctx.selectedDeck,activeGroup):reviewQueueV2(available,ctx.states,snapshot.activity,ctx.manifest,Date.now(),{group:activeGroup,deckId:ctx.selectedDeck,memberships:ctx.membershipCache.size?ctx.membershipCache:null}));
      if(ctx.onDemand){
        context.createEl("h2",{text:`On demand: ${ctx.onDemand.label}`});
        context.createEl("button",{text:"Back to cards"}).onclick=()=>{ctx.onDemand=null;ctx.managing=true;ctx.guardedDraw();};
        context.createEl("button",{text:"End session"}).onclick=()=>{ctx.onDemand=null;ctx.reviewing=false;ctx.selectedDeck=null;ctx.guardedDraw();};
      }else{
      context.createEl("h2",{text:ctx.configuration.decks[ctx.selectedDeck]?.name||activeGroup||"All decks"});
      context.createEl("button",{text:"Browse cards"}).onclick=()=>{ctx.managerQuery=deckTerm(ctx.selectedDeck);ctx.editedCardId=null;ctx.managing=true;ctx.guardedDraw();};
      }

      // Session skips do not change states, event logs, or the displayed counts.
      const renderGeneration=ctx.sourceGeneration;
      let card=queue.cards.find(c=>!skipped.has(c.id));
      if(card){card=await measure("Render selected card",()=>rendered(card));const i=ctx.runtimePositions.get(card.id);available[i]=card;}
      if(ctx.disposed||renderGeneration!==ctx.sourceGeneration){ctx.pending=true;return;}
      const activeKind=!card?null:ctx.onDemand?sessionKind(card):ctx.schedulingIndex?.kinds.get(card.id)??queueKind(card,ctx.states.get(card.id),ctx.manifest,Date.now());
      if(ctx.onDemand)showCounts(counts,queue,activeKind);
      else{showCounts(counts,{...queue,errors:ctx.schedulingIndex?.counts(ctx.selectedDeck,activeGroup).errors??contentProblems(available).length},activeKind);showErrors(available);}
      if(!card){
        front.textContent=emptyQueueMessage(ctx.onDemand,queue.waiting);
        if(undoReview()){cardHeader.hidden=false;cardMenu.hidden=false;cardName.textContent="Review complete";ctx.reviewInput={revealed:false,run:action=>{if(action==="undo")undoButton.onclick();}};}
        return;
      }
      ctx.shown=card;ctx.started=Date.now();
      cardHeader.hidden=false;
      cardName.textContent=reviewCardName(card);
      const skip=()=>{skipped.add(card.id);ctx.schedulingIndex?.bury(card.id);ctx.guardedDraw();};
      secondaryActions.createEl("button",{text:"Bury"}).onclick=skip;
      secondaryActions.createEl("button",{text:"Suspend",attr:{title:"Suspend this card until you unsuspend it in Cards"}}).onclick=()=>suspendFromReview(card);
      cardMenu.hidden=false;
      source.createEl("button",{text:"Card settings"}).onclick=()=>{cardMenu.open=false;openCardSettings(card);};
      if(card.source?.path)source.createEl("button",{text:"Open source"}).onclick=()=>{cardMenu.open=false;api.workspace.openLinkText(card.source.path,"","tab");};
      if(card.source?.path)source.createEl("button",{text:"Sync source file"}).onclick=()=>{cardMenu.open=false;runMaintenance('sync',{sourcePath:card.source.path});};
      if(card.content_error){front.textContent=card.content_error;actions.createEl("button",{text:"Rating unavailable"}).disabled=true;return;}
      displayCardContent(front,card.frontText);
      let adapter;
      try {adapter=createScheduler(effectiveSettings(card,ctx.manifest));if(!snapshot.latest.has(card.id)){const value=current(card,await baseline(card));ctx.states.set(card.id,value);if(!card.baseline)ctx.schedulingIndex?.update(card,value);}}
      catch(e){message(e);actions.createEl("button",{text:"Rating unavailable"}).disabled=true;return;}
      const reveal=actions.createEl("button",{text:"Show answer",cls:"mod-cta"});
      ctx.swipeAction=direction=>{if(direction==="left")reveal.onclick();};
      ctx.reviewInput={revealed:false,run:action=>{if(action==="reveal")reveal.onclick();else if(action==="undo")undoButton.onclick();}};
      reveal.onclick=()=>{
        if(ctx.busy||ctx.shown!==card)return;
        try {
          displayCardContent(back,card.backText,true);compactReviewAnswer(front,back,card.template.back.includes("{{FrontSide}}"));actions.empty();content.scrollTop=0;
          if(card.source?.kind==="block" && !String(card.fields?.Back||"").trim()) {
            back.createEl("button",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
          }
          ctx.swipeAction=direction=>answer(card,direction==="left"?3:1);
          ctx.reviewInput={revealed:true,run:action=>{if(action==="undo")undoButton.onclick();else if(REVIEW_RATINGS.includes(action))answer(card,REVIEW_RATINGS.indexOf(action)+1);}};
          for(const [i,label]of RATING_LABELS.entries()) {
            const now=Date.now();
            const preview=adapter.nextState({card,state:ctx.states.get(card.id).state,manifest:ctx.manifest,now,rating:i+1});
            actions.createEl("button",{text:`${label} (${reviewIntervalLabel(preview,now,ctx.manifest.timing)})`,attr:{title:`Shortcut: ${i+1}${i===2?" or Space":""}`}}).onclick=()=>answer(card,i+1);
          }
        }catch(e){ctx.swipeAction=null;ctx.reviewInput=null;message(e);actions.empty();}
      };
    }
    async function answer(card,rating) {
      if(ctx.busy||ctx.shown!==card||card.content_error)return;
      ctx.busy=true;actions.querySelectorAll("button").forEach(b=>b.disabled=true);
      const session=ctx.onDemand;
      // A card suspended only by its imported queue would lose that suspension with
      // the new state, so answering it records the suspension as a card setting.
      const keepSuspended=card.card_settings?.suspended==null&&cardSuspended(card,ctx.states.get(card.id));
      try {
        const result=await withStoreLock(identity,async()=>{
          if((await json(`${dataRoot}/manifest.json`)).revision!==ctx.manifest.revision)throw Error("Catalog changed; reopen the view");
          const latestConfig=await runtimeConfiguration();
          if(canonical({templates:latestConfig.templates,study:latestConfig.study})!==ctx.configKey)return "Configuration changed. Queue refreshed.";
          await syncIndex();
          if(canonical(await ctx.index.cardSettingsFor(card.id))!==canonical(card.card_settings))return "Card settings changed. Queue refreshed.";
          const priorLatest=await ctx.index.get("latest",card.id),previousState=ctx.states.get(card.id);
          const value=current(card,previousState.state,priorLatest);
          if(value.parent!==previousState.parent)return "Card reviewed on another device. Queue refreshed.";
          const live=await resolveSource(card);
          if(canonical(live.fields)!==canonical(card.fields))return "Source changed. Queue refreshed.";
          const now=Date.now(),adapter=createScheduler(effectiveSettings(card,ctx.manifest));
          // Only an on-demand session offers cards outside the queue; FSRS uses the real elapsed time.
          const early=queueKind(card,value,ctx.manifest,now)===null;
          const next=adapter.nextState({card,state:value.state,manifest:ctx.manifest,now,rating});
          const schedulerConfigId=await saveSchedulerConfig(store,`${dataRoot}/scheduler-configs`,adapter);
          const event=answerEvent({card,value,next,rating,now,started:ctx.started,early,schedulerConfigId,deviceId:ctx.deviceId,manifest:ctx.manifest,
            profileId:studyProfileId(card,ctx.configuration,ctx.manifest)});
          validateEvent(event,ctx.manifest.import_id);
          const logPath=await appendReview(store,`${dataRoot}/reviews`,event);
          undoStack.push({event,path:logPath,deck:ctx.selectedDeck,group:activeGroup,priorLatest,previousState,onDemand:session});
          if(session?.members.has(card.id))session.done.add(card.id);
          if(undoStack.length>UNDO_LIMIT)undoStack.shift();undoButton.disabled=false;lastSuspension=null;
          reviewFileMap().set(logPath,api.vault.getAbstractFileByPath(logPath));
          dirty.add(logPath);await syncIndex();return null;
        });
        if(!result&&keepSuspended)await writeCardSettings(card,{suspended:true});
        await draw();if(result)notice.textContent=result;
      }catch(e){clearCard();message(e);notice.textContent+=" — review paused. Refresh to retry.";}
      finally{ctx.busy=false;if(ctx.pending){ctx.pending=false;ctx.scheduleRefresh();}}
    }
    ctx.syncToolbar=()=>{
      home.setAttribute("aria-pressed",String(ctx.backupPanel.hidden && !ctx.panel && !ctx.managing && !ctx.reviewing));
      profilesButton.setAttribute("aria-pressed",String(ctx.backupPanel.hidden && ctx.panel==="profiles"));
      sourcesButton.setAttribute("aria-pressed",String(ctx.backupPanel.hidden && ctx.panel==="sources"));
      analyticsButton.setAttribute("aria-pressed",String(ctx.backupPanel.hidden && ctx.panel==="analytics"));
      addNoteButton.setAttribute("aria-pressed",String(ctx.backupPanel.hidden && ctx.panel==="add"));
      manage.setAttribute("aria-pressed",String(ctx.backupPanel.hidden && ctx.managing));
    };
}
