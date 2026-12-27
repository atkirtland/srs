import { appendReviews, validateEvent, withStoreLock } from "../browser-core.js";
import { cardSuspended } from "../browser-v2.js";
import { cardSettingsEvent, planReset, resetEvent, resetUndoEvent } from "../browser-review.js";

// Reset to new (Anki's Forget) and its undo, for the card browser and card editor.
// Both append events; review logs are never rewritten. An undo restores the state saved
// in the reset, and only while that reset is still the card's latest event.
export function install(ctx) {
    const {api, dataRoot, dirty, homepage, identity, json, notice, store} = ctx;
    // The most recent reset from this view, for its Undo: {resetIds, cards}.
    ctx.lastReset=null;
    Object.assign(ctx, {resetCards, undoResets, runReset});
    const count=(n,what)=>`${n.toLocaleString()} ${what}${n===1?"":"s"}`;
    const skippedText=skipped=>[...skipped].map(([reason,n])=>`${count(n,"card")} ${reason} skipped`).join(" · ");
    async function write(events){
      for(const event of events)validateEvent(event,ctx.manifest.import_id);
      for(const path of await appendReviews(store,`${dataRoot}/reviews`,events)){ctx.reviewFileMap().set(path,api.vault.getAbstractFileByPath(path));dirty.add(path);}
      await ctx.syncIndex();
    }
    async function checkCatalog(){
      if((await json(`${dataRoot}/manifest.json`)).revision!==ctx.manifest.revision)throw Error("Catalog changed; reopen the view");
      await ctx.syncIndex();
    }
    // Returns the reset events written and the cards skipped, by reason.
    function resetCards(cards){
      return withStoreLock(identity,async()=>{
        await checkCatalog();
        const {chosen,skipped}=planReset(cards,ctx.states),events=[],resets=[],now=Date.now();
        for(const {card,position} of chosen){
          const latest=await ctx.index.get("latest",card.id);
          let value;
          try{value=ctx.current(card,latest?null:await ctx.baseline(card),latest);}
          catch{skipped.set("whose schedule can't be read",(skipped.get("whose schedule can't be read")||0)+1);continue;}
          // The reset must sort after the event it replaces, even on a slow clock.
          const reset=resetEvent({card,value,position,now:Math.max(now,(latest?.review_time_ms??0)+1),deviceId:ctx.deviceId,manifest:ctx.manifest});
          events.push(reset);resets.push(reset);
          // A card suspended only by its imported queue would lose that suspension with the
          // new state, so the reset records it as a card setting, as answering does.
          if(card.card_settings?.suspended==null&&cardSuspended(card,value)){
            const row=await ctx.index.get("card_settings",card.id);
            events.push(cardSettingsEvent(card,{suspended:true},{fields:row?.fields,deviceId:ctx.deviceId,now}));
          }
        }
        if(events.length)await write(events);
        return {resets,skipped};
      });
    }
    // Undo the resets that are still each card's latest event. With `resetIds`, only
    // those resets are undone (a later reset of the same card is left alone).
    function undoResets(cards,resetIds=null){
      return withStoreLock(identity,async()=>{
        await checkCatalog();
        const events=[],skipped=new Map(),now=Date.now();
        for(const card of cards){
          const latest=await ctx.index.get("latest",card.id);
          if(latest?.kind!=="reset"||resetIds&&!resetIds.has(latest.id)){skipped.set("changed since the reset",(skipped.get("changed since the reset")||0)+1);continue;}
          events.push(resetUndoEvent({reset:latest,now,deviceId:ctx.deviceId}));
        }
        if(events.length)await write(events);
        return {undone:events.length,skipped};
      });
    }
    // Run a reset ("reset") or undo ("undo") from the card manager, then redraw it.
    async function runReset(action,cards,{resetIds=null}={}){
      // Like Undo, a click during a redraw waits rather than vanishing.
      if(!await ctx.whenIdle()||!ctx.leaveEditor())return;
      ctx.busy=true;homepage.querySelectorAll("button").forEach(button=>button.disabled=true);
      let text;
      try{
        if(action==="reset"){
          const {resets,skipped}=await resetCards(cards);
          const byId=new Map(cards.map(card=>[card.id,card]));
          if(resets.length)ctx.lastReset={resetIds:new Set(resets.map(event=>event.id)),cards:resets.map(event=>byId.get(event.card_id))};
          text=[resets.length?`Reset ${count(resets.length,"card")} to new.`:"No cards reset.",skippedText(skipped)].filter(Boolean).join(" ");
        }else{
          const {undone,skipped}=await undoResets(cards,resetIds);
          if(resetIds&&ctx.lastReset?.resetIds===resetIds)ctx.lastReset=null;
          else if(ctx.lastReset)for(const card of cards)if(ctx.lastReset.cards.some(c=>c.id===card.id))ctx.lastReset=null;
          text=[undone?`Reset undone for ${count(undone,"card")}.`:"Nothing to undo.",skippedText(skipped)].filter(Boolean).join(" ");
        }
        await ctx.draw();notice.textContent=text;
      }catch(e){ctx.message(e);homepage.querySelectorAll("button").forEach(button=>button.disabled=false);}
      finally{ctx.busy=false;if(ctx.pending){ctx.pending=false;ctx.scheduleRefresh();}}
    }
}
