import { withStoreLock } from "../browser-core.js";
import { withoutLastLogEvent } from "../browser-review.js";

export function install(ctx) {
    const {
      api, cardMenu, identity, notice, undoButton, undoReview, undoStack, dirty, indexedStats, skipped,
      store, current, reviewFileMap, syncIndex, message, leaveEditor, draw, whenIdle
    } = ctx;
    // Remove an undone answer from the in-memory snapshot. The answer was the card's
    // latest event, so its previous state is either `latest` or the state before it.
    function forgetAnswer(target,latest){
      const id=target.event.card_id;
      ctx.analytics?.remove(target.event);
      // A scan still in flight may visit the retracted answer after this point.
      if(ctx.analyticsLoad){ctx.analyticsLoad=null;ctx.analyticsGeneration++;}
      if(!ctx.snapshotCache)return;
      if(latest)ctx.snapshotCache.latest.set(id,latest);else ctx.snapshotCache.latest.delete(id);
      ctx.snapshotCache.activity=ctx.snapshotCache.activity.filter(event=>event.id!==target.event.id);
      ctx.snapshotCache.activityIds?.delete(target.event.id);
      const card=ctx.runtimeCards?.[ctx.runtimePositions.get(id)];
      if(card&&ctx.states)ctx.states.set(id,latest?current(card,target.previousState?.state,latest):target.previousState);
      ctx.schedulingIndex=null;
    }
    undoButton.onclick=async()=>{
      if(!undoReview())return;
      if(!leaveEditor())return;
      cardMenu.open=false;
      if(!await whenIdle()){notice.textContent="Still saving; try Undo again in a moment.";return;}
      if(!undoReview())return;
      ctx.busy=true;undoButton.disabled=true;
      try{
        const target=undoReview();
        await withStoreLock(identity,async()=>{
          await syncIndex();
          if((await ctx.index.get("latest",target.event.card_id))?.id!==target.event.id)throw Error("This card has another review now; undo is unavailable.");
          const text=await store.read(target.path);
          const remaining=withoutLastLogEvent(text,target.event.id);
          await api.vault.modify(api.vault.getAbstractFileByPath(target.path),remaining);
          if(await store.read(target.path)!==remaining)throw Error("Could not verify undo; refresh the reviewer.");
          const updated=api.vault.getAbstractFileByPath(target.path);
          reviewFileMap().set(target.path,updated);
          // Retracting keeps the index; a shortened log would otherwise force a full rebuild.
          const latest=await ctx.index.retract(target.event,target.path,text,remaining,updated?.stat,[target.priorLatest]);
          if(latest===false){dirty.add(target.path);ctx.indexDirty=true;await syncIndex();}
          else{
            if(updated?.stat)indexedStats.set(target.path,`${updated.stat.mtime}:${updated.stat.size}`);
            dirty.delete(target.path);forgetAnswer(target,latest);
          }
        });
        undoStack.pop();ctx.selectedDeck=target.deck;
        // Undo returns to the session the answer came from, if it is still running.
        if(target.onDemand!==ctx.onDemand)ctx.onDemand=null;
        ctx.onDemand?.done.delete(target.event.card_id);
        ctx.panel="";ctx.managing=false;ctx.reviewing=true;skipped.delete(target.event.card_id);
        await draw();notice.textContent="Last review undone.";
      }catch(error){
        // The log moved past this answer, so every older one is out of reach too.
        undoStack.length=0;message(error);
      }
      finally{ctx.busy=false;undoButton.disabled=!undoReview();if(ctx.pending){ctx.pending=false;ctx.scheduleRefresh();}}
    };
}
