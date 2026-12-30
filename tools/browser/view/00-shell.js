import { REVIEW_INPUT_ACTIONS, bindReviewInput, reviewInputAction, reviewInputId, reviewInputName, reviewKey, reviewSwipe } from "../browser-v2.js";

export function install(ctx) {
    const {dv, input} = ctx;
    Object.assign(ctx, {sizeReviewer, removeSizeListeners});
    const api = dv.app, component = dv.component;Object.assign(ctx,{api,component});
    const root = input?.root || "ankobs-srs", dataRoot = `${root}/data`;Object.assign(ctx,{root,dataRoot});
    const identity = `ankobs-srs:${api.vault.getName()}:${root}`;Object.assign(ctx,{identity});
    // Dataview re-runs this script on the same component when a hidden view is shown
    // after any indexed file changed, after emptying the container but without
    // unloading the previous run. Reattach that live reviewer instead of loading a
    // second copy; only a run that failed to start is replaced.
    const liveViews=component.__srsLiveViews||(component.__srsLiveViews=new Map());Object.assign(ctx,{liveViews});
    const liveKey=`${identity}:${input?.group||""}`;Object.assign(ctx,{liveKey});
    const previousView=liveViews.get(liveKey);
    if(previousView?.reusable()){dv.container.appendChild(previousView.host);previousView.resume();return false;}
    previousView?.dispose();
    const host = dv.container.createDiv({cls:"ankobs-srs"});Object.assign(ctx,{host});
    const notice = host.createDiv({cls:"srs-notice",attr:{role:"status","aria-live":"polite"}}), controls = host.createDiv({cls:"srs-toolbar"});Object.assign(ctx,{notice});
    const home = controls.createEl("button",{text:"Decks"});Object.assign(ctx,{home});
    // Answers this session can still take back, newest last. Each undo removes the
    // newest log line, so they come off strictly in reverse order.
    const undoStack=[],UNDO_LIMIT=50;Object.assign(ctx,{undoStack,UNDO_LIMIT});
    const undoReview=()=>undoStack[undoStack.length-1];Object.assign(ctx,{undoReview});
    const addNoteButton=controls.createEl("button",{text:"Add note",attr:{title:"Add a note to a CSV source file"}});Object.assign(ctx,{addNoteButton});
    const manage = controls.createEl("button",{text:"Cards"});Object.assign(ctx,{manage});
    const analyticsButton=controls.createEl("button",{text:"Analytics"});Object.assign(ctx,{analyticsButton});
    const profilesButton=controls.createEl("button",{text:"Profiles"});Object.assign(ctx,{profilesButton});
    const sourcesButton=controls.createEl("button",{text:"Sources"});Object.assign(ctx,{sourcesButton});
    const tools = controls.createEl("details",{cls:"srs-tools"});
    tools.createEl("summary",{text:"Tools"});
    const toolBody = tools.createDiv();Object.assign(ctx,{toolBody});
    const deviceSelect = toolBody.createEl("select",{attr:{"aria-label":"This device"}});Object.assign(ctx,{deviceSelect});
    const refresh = toolBody.createEl("button",{text:"Reload reviewer"});Object.assign(ctx,{refresh});
    const rebuild = toolBody.createEl("button",{text:"Rebuild local index"});Object.assign(ctx,{rebuild});
    ctx.backup = toolBody.createEl("button",{text:"Backup",attr:{title:"Save an increment or create a full ZIP if a verified base is unavailable."}});
    ctx.fullBackup = toolBody.createEl("button",{text:"Full backup",attr:{title:"Create a standalone ZIP of all saved SRS data and configuration."}});
    ctx.backupStatus = toolBody.createDiv({attr:{role:"status"}});
    const content = host.createDiv({cls:"srs-content"});Object.assign(ctx,{content});
    const context = content.createDiv({cls:"srs-context"});Object.assign(ctx,{context});
    const counts = content.createDiv({cls:"srs-counts"}), homepage = content.createDiv();Object.assign(ctx,{counts,homepage});
    const cardHeader=content.createDiv({cls:"srs-card-header"});Object.assign(ctx,{cardHeader});
    const front=content.createDiv({cls:"srs-front"}), back=content.createDiv({cls:"srs-back"});Object.assign(ctx,{front,back});
    const actions = host.createDiv({cls:"srs-actions"});Object.assign(ctx,{actions});
    const answerFeedback=host.createDiv({cls:"srs-answer-feedback",attr:{role:"status","aria-live":"polite","aria-atomic":"true"}});Object.assign(ctx,{answerFeedback});
    const secondaryActions=host.createDiv({cls:"srs-secondary-actions"});Object.assign(ctx,{secondaryActions});
    ctx.swipeAction=null,ctx.swipeStart=null,ctx.reviewInput=null;
    const interactive="button,a,input,textarea,select,summary,details,[contenteditable],audio,video";
    content.addEventListener("touchstart",event=>{
      ctx.swipeStart=null;
      if(event.touches.length!==1||event.target.closest(interactive)||globalThis.getSelection?.()?.toString())return;
      const t=event.touches[0];ctx.swipeStart={x:t.clientX,y:t.clientY,time:Date.now(),action:ctx.swipeAction};
    },{passive:true});
    content.addEventListener("touchmove",event=>{
      if(!ctx.swipeStart)return;
      if(event.touches.length!==1){ctx.swipeStart=null;return;}
      const t=event.touches[0];
      if(Math.abs(t.clientY-ctx.swipeStart.y)>24&&Math.abs(t.clientY-ctx.swipeStart.y)>Math.abs(t.clientX-ctx.swipeStart.x))ctx.swipeStart=null;
    },{passive:true});
    content.addEventListener("touchcancel",()=>{ctx.swipeStart=null;},{passive:true});
    content.addEventListener("touchend",event=>{
      const start=ctx.swipeStart;ctx.swipeStart=null;
      if(!start||ctx.busy||!start.action||start.action!==ctx.swipeAction||globalThis.getSelection?.()?.toString())return;
      const t=event.changedTouches[0];
      const direction=reviewSwipe(t.clientX-start.x,t.clientY-start.y,Date.now()-start.time);
      if(direction)start.action(direction);
    },{passive:true});
    // Review keys and controller buttons act only on the reviewer in the active tab,
    // so another open note or a second reviewer never receives them. reviewInput is
    // {revealed,run(action)} while a card (or a finished queue with Undo) is shown.
    const reviewBindingsKey=`${identity}:review-inputs`;
    let reviewBindings={},learnInput=null;
    try{const saved=JSON.parse(localStorage.getItem(reviewBindingsKey)||"null");if(saved&&typeof saved==="object"&&!Array.isArray(saved))reviewBindings=saved;}catch{}
    function saveReviewBindings(next){reviewBindings=next;try{localStorage.setItem(reviewBindingsKey,JSON.stringify(next));}catch{}}
    function reviewInputReady(){
      if(!ctx.reviewInput||ctx.busy||!host.isConnected||host.getAttribute("data-reviewing")!=="true"||globalThis.document?.visibilityState==="hidden")return false;
      const leaf=api.workspace?.activeLeaf?.view?.containerEl;
      return !leaf||leaf.contains(host);
    }
    const onReviewKey=event=>{
      if(learnInput&&host.isConnected){
        const id=event.key==="Escape"?"cancel":reviewInputId(event);
        if(!id)return;
        event.preventDefault();event.stopPropagation();learnInput(id);return;
      }
      if(!reviewInputReady())return;
      const action=reviewKey(event,ctx.reviewInput.revealed,reviewBindings);
      if(action){event.preventDefault();event.stopPropagation();ctx.reviewInput.run(action);}
    };
    globalThis.document?.addEventListener?.("keydown",onReviewKey,true);
    // Gamepads have no button events, so poll while one is connected and act on presses.
    const padButtons=new Map();let padFrame=0;
    function onPadButton(index){
      const id=`pad:${index}`;
      if(learnInput&&host.isConnected){learnInput(id);return;}
      if(!reviewInputReady())return;
      const action=reviewInputAction(id,ctx.reviewInput.revealed,reviewBindings);
      if(action)ctx.reviewInput.run(action);
    }
    function pollPads(){
      padFrame=0;
      if(ctx.disposed)return;
      const pads=[...(globalThis.navigator?.getGamepads?.()||[])].filter(Boolean);
      for(const pad of pads){
        const before=padButtons.get(pad.index)||[],now=pad.buttons.map(b=>b.pressed);
        padButtons.set(pad.index,now);
        now.forEach((pressed,i)=>{if(pressed&&!before[i])onPadButton(i);});
      }
      if(pads.length)padFrame=globalThis.requestAnimationFrame(pollPads);
    }
    const startPads=()=>{if(!padFrame&&!ctx.disposed&&globalThis.requestAnimationFrame)padFrame=globalThis.requestAnimationFrame(pollPads);};
    globalThis.addEventListener?.("gamepadconnected",startPads);
    try{if([...(globalThis.navigator?.getGamepads?.()||[])].some(Boolean))startPads();}catch{}
    const reviewButtonsButton=toolBody.createEl("button",{text:"Review buttons",attr:{title:"Set keys or controller buttons for reviewing on this device"}});
    reviewButtonsButton.onclick=()=>{tools.open=false;showReviewButtons();};
    function showReviewButtons(){
      host.querySelector(".srs-review-buttons")?.remove();
      const dialog=host.createDiv({cls:"srs-maintenance-dialog srs-review-buttons",attr:{role:"dialog","aria-modal":"true","aria-label":"Review buttons"}});
      const close=()=>{learnInput=null;dialog.remove();};
      const render=()=>{
        dialog.empty();
        dialog.createEl("h3",{text:"Review buttons"});
        dialog.createEl("p",{cls:"srs-muted",text:"For this device. Built in: Space or Enter shows the answer, then 1–4 rate it (Space or Enter = Good). A standard controller: A shows the answer then rates Good, B Again, X Hard, Y Easy. A key or button you set here replaces its built-in meaning."});
        const table=dialog.createEl("table");
        for(const [action,label]of REVIEW_INPUT_ACTIONS){
          const row=table.createEl("tr");
          row.createEl("th",{text:label});
          const ids=reviewBindings[action]||[];
          row.createEl("td",{text:ids.length?ids.map(reviewInputName).join(", "):"—"});
          const cell=row.createEl("td");
          cell.createEl("button",{text:"Add"}).onclick=()=>{
            dialog.querySelectorAll("button").forEach(b=>b.disabled=true);
            row.children[1].textContent="Press a key or controller button… (Esc to cancel)";
            learnInput=id=>{learnInput=null;if(id!=="cancel")saveReviewBindings(bindReviewInput(reviewBindings,action,id));render();};
          };
          if(ids.length)cell.createEl("button",{text:"Clear"}).onclick=()=>{const next={...reviewBindings};delete next[action];saveReviewBindings(next);render();};
        }
        if(Object.keys(reviewBindings).length)dialog.createEl("button",{text:"Reset to built-in"}).onclick=()=>{saveReviewBindings({});render();};
        dialog.createEl("button",{text:"Done"}).onclick=close;
      };
      render();
    }
    const cardName=cardHeader.createEl("h3",{cls:"srs-card-name"});Object.assign(ctx,{cardName});
    const cardMenu=cardHeader.createEl("details",{cls:"srs-tools srs-card-menu"});Object.assign(ctx,{cardMenu});
    cardMenu.createEl("summary",{text:"⋯",attr:{"aria-label":"Card actions"}});
    const cardMenuBody=cardMenu.createDiv();
    const source=cardMenuBody.createDiv();Object.assign(ctx,{source});
    const undoButton=cardMenuBody.createEl("button",{text:"Undo review"});Object.assign(ctx,{undoButton});
    undoButton.disabled=true;
    cardMenu.hidden=true;
    cardHeader.hidden=true;
    // While reviewing, the reviewer fills the visible part of the note's own scroll
    // container (reading view or Live Preview) and that container stops scrolling,
    // so the toolbar and answer buttons stay put and only the card scrolls. Sizing
    // from the container, not the window, keeps the buttons above Obsidian's mobile
    // navigation bar and header.
    let lockedScroller=null,lockedOverflow="",scrollerObserver=null,topGap=0;
    function unlockScroller(){
      if(!lockedScroller)return;
      lockedScroller.style.overflowY=lockedOverflow;scrollerObserver?.disconnect();lockedScroller=null;
    }
    // Keeps the screen on while the review screen is showing in the active tab.
    // Android releases the lock whenever the app is hidden, so it is taken again
    // each time the reviewer becomes visible.
    let wakeLock=null,wakeLockPending=false;
    function wantsWakeLock(){
      if(ctx.disposed||!host.isConnected||host.getAttribute?.("data-reviewing")!=="true"||globalThis.document?.visibilityState==="hidden")return false;
      const leaf=api.workspace?.activeLeaf?.view?.containerEl;
      return !leaf||leaf.contains(host);
    }
    async function syncWakeLock(){
      const wanted=wantsWakeLock();
      if(!wanted){const lock=wakeLock;wakeLock=null;try{await lock?.release();}catch{}return;}
      if(wakeLockPending||(wakeLock&&!wakeLock.released)||!globalThis.navigator?.wakeLock?.request)return;
      wakeLockPending=true;
      try{
        const lock=await globalThis.navigator.wakeLock.request("screen");
        if(wantsWakeLock()&&!wakeLock)wakeLock=lock;else await lock.release();
      }catch{}
      finally{wakeLockPending=false;}
    }
    function sizeReviewer(){
      syncWakeLock();
      if(ctx.disposed||host.isConnected===false||!host.getBoundingClientRect)return;
      const top=Math.max(0,host.getBoundingClientRect().top);
      host.style?.setProperty("--srs-top",`${top}px`);
      if(host.getAttribute?.("data-reviewing")!=="true"){
        unlockScroller();host.style?.removeProperty?.("--srs-height");
        if(topGap){topGap=0;host.style.marginTop="";}
        return;
      }
      const scroller=host.closest?.(".markdown-preview-view, .cm-scroller")||host.closest?.(".view-content");
      if(scroller!==lockedScroller){
        unlockScroller();
        if(scroller){
          lockedScroller=scroller;lockedOverflow=scroller.style.overflowY;
          if(globalThis.ResizeObserver){scrollerObserver??=new ResizeObserver(()=>sizeReviewer());scrollerObserver.observe(scroller);}
        }
      }
      if(scroller)scroller.style.overflowY="hidden";
      // A hidden tab measures as zero; its observer re-sizes once it is shown.
      const box=host.getBoundingClientRect();if(!box.width&&!box.height)return;
      const band=visibleBand(scroller);
      if(scroller&&Number.isFinite(band.top))scroller.scrollTop+=host.getBoundingClientRect().top-band.top;
      // A reviewer at the very top of the note cannot scroll any lower, so it is
      // pushed below whatever covers the top instead.
      const natural=host.getBoundingClientRect().top-topGap;
      topGap=Number.isFinite(band.top)?Math.max(0,Math.ceil(band.top-natural)):0;
      host.style.marginTop=topGap?`${topGap}px`:"";
      const height=Math.floor(band.bottom-(natural+topGap));
      if(Number.isFinite(height)&&height>=200)host.style.setProperty("--srs-height",`${height}px`);
      else host.style?.removeProperty?.("--srs-height");
    }
    // The part of the screen the reviewer can use. On mobile the note's scroll area
    // runs under the status bar and camera cutout, and Obsidian's header, bottom bar
    // and editing toolbar float over it, so each of those is cut off the top or bottom.
    function visibleBand(scroller){
      const viewport=globalThis.visualViewport,screenHeight=globalThis.innerHeight||Infinity;
      let top=viewport?viewport.offsetTop:0,bottom=viewport?viewport.offsetTop+viewport.height:screenHeight;
      if(scroller){
        const frame=scroller.getBoundingClientRect();
        if(frame.height>0){top=Math.max(top,frame.top);bottom=Math.min(bottom,frame.bottom);}
      }
      const inset=safeInsets();
      top=Math.max(top,inset.top);bottom=Math.min(bottom,screenHeight-inset.bottom);
      const header=host.closest?.(".workspace-leaf-content")?.querySelector?.(".view-header");
      const bars=[header,...(globalThis.document?.querySelectorAll?.(".mobile-navbar, .mobile-toolbar")||[])];
      for(const bar of bars){
        if(!bar?.getBoundingClientRect||host.contains?.(bar))continue;
        const box=bar.getBoundingClientRect(),style=globalThis.getComputedStyle?.(bar);
        if(box.width<=0||box.height<=0||box.bottom<=top||box.top>=bottom)continue;
        if(style&&(style.visibility==="hidden"||style.display==="none"||Number(style.opacity)===0))continue;
        if((box.top+box.bottom)/2<(top+bottom)/2)top=box.bottom;else bottom=box.top;
      }
      return {top:top+4,bottom:bottom-4};
    }
    // Reads the phone's camera-cutout and gesture-bar insets, which only CSS exposes.
    let insetProbe=null;
    function safeInsets(){
      const doc=globalThis.document;
      if(!insetProbe&&doc?.createElement&&doc.body?.appendChild){
        insetProbe=doc.createElement("div");insetProbe.className="srs-inset-probe";doc.body.appendChild(insetProbe);
      }
      const style=insetProbe&&globalThis.getComputedStyle?.(insetProbe);
      return {top:parseFloat(style?.paddingTop)||0,bottom:parseFloat(style?.paddingBottom)||0};
    }
    const onVisible=()=>{if(globalThis.document?.visibilityState!=="hidden")sizeReviewer();};
    globalThis.addEventListener?.("resize",sizeReviewer);
    globalThis.visualViewport?.addEventListener("resize",sizeReviewer);
    globalThis.document?.addEventListener?.("visibilitychange",onVisible);
    if(api.workspace?.on)component.registerEvent(api.workspace.on("resize",sizeReviewer));
    if(api.workspace?.on)component.registerEvent(api.workspace.on("active-leaf-change",()=>syncWakeLock()));
    function removeSizeListeners(){
      globalThis.removeEventListener?.("resize",sizeReviewer);globalThis.visualViewport?.removeEventListener("resize",sizeReviewer);
      globalThis.document?.removeEventListener?.("visibilitychange",onVisible);
      globalThis.document?.removeEventListener?.("keydown",onReviewKey,true);
      globalThis.removeEventListener?.("gamepadconnected",startPads);if(padFrame)globalThis.cancelAnimationFrame?.(padFrame);padFrame=0;learnInput=null;
      unlockScroller();insetProbe?.remove?.();insetProbe=null;
      const lock=wakeLock;wakeLock=null;lock?.release?.().catch?.(()=>{});
    }
}
