    // Remove an undone answer from the in-memory snapshot. The answer was the card's
    // latest event, so its previous state is either `latest` or the state before it.
    function forgetAnswer(target,latest){
      const id=target.event.card_id;
      analytics?.remove(target.event);
      // A scan still in flight may visit the retracted answer after this point.
      if(analyticsLoad){analyticsLoad=null;analyticsGeneration++;}
      if(!snapshotCache)return;
      if(latest)snapshotCache.latest.set(id,latest);else snapshotCache.latest.delete(id);
      snapshotCache.activity=snapshotCache.activity.filter(event=>event.id!==target.event.id);
      snapshotCache.activityIds?.delete(target.event.id);
      const card=runtimeCards?.[runtimePositions.get(id)];
      if(card&&states)states.set(id,latest?current(card,target.previousState?.state,latest):target.previousState);
      schedulingIndex=null;
    }
    undoButton.onclick=async()=>{
      if(!undoReview())return;
      if(!leaveEditor())return;
      cardMenu.open=false;
      if(!await whenIdle()){notice.textContent="Still saving; try Undo again in a moment.";return;}
      if(!undoReview())return;
      busy=true;undoButton.disabled=true;
      try{
        const target=undoReview();
        await withStoreLock(identity,async()=>{
          await syncIndex();
          if((await index.get("latest",target.event.card_id))?.id!==target.event.id)throw Error("This card has another review now; undo is unavailable.");
          const text=await store.read(target.path);
          const remaining=withoutLastLogEvent(text,target.event.id);
          await api.vault.modify(api.vault.getAbstractFileByPath(target.path),remaining);
          if(await store.read(target.path)!==remaining)throw Error("Could not verify undo; refresh the reviewer.");
          const updated=api.vault.getAbstractFileByPath(target.path);
          reviewFileMap().set(target.path,updated);
          // Retracting keeps the index; a shortened log would otherwise force a full rebuild.
          const latest=await index.retract(target.event,target.path,text,remaining,updated?.stat,[target.priorLatest]);
          if(latest===false){dirty.add(target.path);indexDirty=true;await syncIndex();}
          else{
            if(updated?.stat)indexedStats.set(target.path,`${updated.stat.mtime}:${updated.stat.size}`);
            dirty.delete(target.path);forgetAnswer(target,latest);
          }
        });
        undoStack.pop();selectedDeck=target.deck;
        // Undo returns to the session the answer came from, if it is still running.
        if(target.onDemand!==onDemand)onDemand=null;
        onDemand?.done.delete(target.event.card_id);
        panel="";managing=false;reviewing=true;skipped.delete(target.event.card_id);
        await draw();notice.textContent="Last review undone.";
      }catch(error){
        // The log moved past this answer, so every older one is out of reach too.
        undoStack.length=0;message(error);
      }
      finally{busy=false;undoButton.disabled=!undoReview();if(pending){pending=false;scheduleRefresh();}}
    };
