import { appendReviews, validateEvent, withStoreLock } from "../browser-core.js";
import { cardSuspended } from "../browser-v2.js";
import { cardSettingsEvent, planReset, planSuspension, resetEvent, resetUndoEvent } from "../browser-review.js";

// Bulk card actions for the card browser and card editor: Reset to new (Anki's Forget),
// Suspend and Unsuspend, and their undo. All append events; review logs are never
// rewritten. An undo applies only while the action is still the card's latest change.
export function install(ctx) {
    const {api, dataRoot, dirty, homepage, identity, json, notice, store} = ctx;
    // The most recent bulk action from this view, for its Undo:
    // {kind:"reset", resetIds, cards} or {kind:"suspend"|"unsuspend", previous, cards}.
    ctx.lastBulk=null;
    Object.assign(ctx, {resetCards, undoResets, runReset, runSuspension, undoLastSuspension});
    const count=(n,what)=>`${n.toLocaleString()} ${what}${n===1?"":"s"}`;
    const skippedText=skipped=>[...skipped].map(([reason,n])=>`${count(n,"card")} ${reason} skipped`).join(" · ");
    const bump=(skipped,reason)=>skipped.set(reason,(skipped.get(reason)||0)+1);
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
          catch{bump(skipped,"whose schedule can't be read");continue;}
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
          if(latest?.kind!=="reset"||resetIds&&!resetIds.has(latest.id)){bump(skipped,"changed since the reset");continue;}
          events.push(resetUndoEvent({reset:latest,now,deviceId:ctx.deviceId}));
        }
        if(events.length)await write(events);
        return {undone:events.length,skipped};
      });
    }
    // Suspend (true) or unsuspend (false) cards in one append. `previous` maps each event
    // id to its card and the card's earlier explicit setting (null: the imported default).
    function suspendCards(cards,suspend){
      return withStoreLock(identity,async()=>{
        await checkCatalog();
        // Plan from the settings as stored now: the cards passed in may predate a sync.
        const rows=new Map(),fresh=[];
        for(const card of cards){
          const row=await ctx.index.get("card_settings",card.id);rows.set(card.id,row);
          fresh.push({...card,card_settings:Object.fromEntries(Object.entries(row?.fields||{}).filter(([,field])=>field.value!==null).map(([key,field])=>[key,field.value]))});
        }
        const {chosen,skipped}=planSuspension(fresh,ctx.states,suspend),events=[],previous=new Map(),now=Date.now();
        for(const card of chosen){
          const row=rows.get(card.id);
          const event=cardSettingsEvent(card,{suspended:suspend},{fields:row?.fields,deviceId:ctx.deviceId,now});
          events.push(event);previous.set(event.id,{card,value:row?.fields?.suspended?.value??null});
        }
        if(events.length)await write(events);
        return {previous,skipped};
      });
    }
    // Restore each card's earlier setting, unless its suspension changed again since.
    function undoSuspension(previous){
      return withStoreLock(identity,async()=>{
        await checkCatalog();
        const events=[],skipped=new Map(),now=Date.now();
        for(const [eventId,{card,value}] of previous){
          const row=await ctx.index.get("card_settings",card.id);
          if(row?.fields?.suspended?.id!==eventId){bump(skipped,"changed since");continue;}
          events.push(cardSettingsEvent(card,{suspended:value},{fields:row.fields,deviceId:ctx.deviceId,now}));
        }
        if(events.length)await write(events);
        return {undone:events.length,skipped};
      });
    }
    // Run one action from the card manager, then redraw it with the action's summary.
    async function run(work){
      // Like Undo, a click during a redraw waits rather than vanishing.
      if(!await ctx.whenIdle()||!ctx.leaveEditor())return;
      ctx.busy=true;homepage.querySelectorAll("button").forEach(button=>button.disabled=true);
      try{const text=await work();await ctx.draw();notice.textContent=text;}
      catch(e){ctx.message(e);homepage.querySelectorAll("button").forEach(button=>button.disabled=false);}
      finally{ctx.busy=false;if(ctx.pending){ctx.pending=false;ctx.scheduleRefresh();}}
    }
    // A reset ("reset") or its undo ("undo").
    function runReset(action,cards,{resetIds=null}={}){
      return run(async()=>{
        if(action==="reset"){
          const {resets,skipped}=await resetCards(cards);
          const byId=new Map(cards.map(card=>[card.id,card]));
          if(resets.length)ctx.lastBulk={kind:"reset",resetIds:new Set(resets.map(event=>event.id)),cards:resets.map(event=>byId.get(event.card_id))};
          return [resets.length?`Reset ${count(resets.length,"card")} to new.`:"No cards reset.",skippedText(skipped)].filter(Boolean).join(" ");
        }
        const {undone,skipped}=await undoResets(cards,resetIds);
        const last=ctx.lastBulk?.kind==="reset"?ctx.lastBulk:null;
        if(last&&(resetIds?last.resetIds===resetIds:cards.some(card=>last.cards.some(c=>c.id===card.id))))ctx.lastBulk=null;
        return [undone?`Reset undone for ${count(undone,"card")}.`:"Nothing to undo.",skippedText(skipped)].filter(Boolean).join(" ");
      });
    }
    function runSuspension(suspend,cards){
      return run(async()=>{
        const {previous,skipped}=await suspendCards(cards,suspend),done=previous.size;
        if(done)ctx.lastBulk={kind:suspend?"suspend":"unsuspend",previous,cards:[...previous.values()].map(entry=>entry.card)};
        const verb=suspend?"Suspended":"Unsuspended";
        return [done?`${verb} ${count(done,"card")}.`:`No cards ${verb.toLowerCase()}.`,skippedText(skipped)].filter(Boolean).join(" ");
      });
    }
    function undoLastSuspension(){
      const last=ctx.lastBulk;
      if(last?.kind!=="suspend"&&last?.kind!=="unsuspend")return;
      return run(async()=>{
        const {undone,skipped}=await undoSuspension(last.previous);
        if(ctx.lastBulk===last)ctx.lastBulk=null;
        return [undone?`${last.kind==="suspend"?"Suspension":"Unsuspension"} undone for ${count(undone,"card")}.`:"Nothing to undo.",skippedText(skipped)].filter(Boolean).join(" ");
      });
    }
}
