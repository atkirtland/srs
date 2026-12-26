import { groupContentErrors, runTemplateScripts, templateScriptParts } from "../browser-v2.js";
import { activeCountKind } from "../browser-sources.js";

export function install(ctx) {
    const {
      dv, actions, api, back, cardHeader, cardMenu, context, front, homepage, notice, secondaryActions,
      source, activeGroup, deckMatches
    } = ctx;
    Object.assign(ctx, {message, clearCard, displayCardContent, showCounts, contentProblems, showErrors});
    function message(e) {notice.textContent=String(e.message||e);}
    function clearCard() {ctx.swipeAction=null;ctx.reviewInput=null;ctx.swipeStart=null;context.empty();front.hidden=false;front.empty();back.empty();actions.empty();secondaryActions.empty();source.empty();cardHeader.hidden=true;cardMenu.hidden=true;cardMenu.open=false;homepage.empty();ctx.shown=null;}
    // `answer` marks the side so template classes like srs-question-only can apply.
    function displayCardContent(container,text,answer=false) {
      const {html,scripts}=templateScriptParts(text,ctx.config.allow_javascript);
      const side=container.createDiv({cls:answer?"srs-side-answer":"srs-side-question"});
      dv.el("div",html,{container:side});
      runTemplateScripts(side,scripts);
    }
    // `active` is the current card's queue kind; its count label is highlighted.
    // `limits` optionally maps new/review to {value,own}: the daily limit in force,
    // shown as "/value", bright when set on this deck and muted when inherited.
    function showCounts(el,n,active=null,limits=null) {
      const current=activeCountKind(active);
      const label=(kind,count,word,sep)=>{
        if(sep)el.createEl("span",{text:" · "});
        const span=el.createEl("span",{text:String(count),cls:`srs-${kind}${kind===current?" srs-active":""}`});
        const limit=limits?.[kind];
        if(limit)span.createEl("span",{text:`/${limit.value}`,cls:limit.own?"srs-limit srs-limit-own":"srs-limit srs-limit-inherited",
          attr:{title:limit.own?`Daily ${kind} limit set on this deck`:`Daily ${kind} limit inherited from a parent deck`}});
        span.createEl("span",{text:` ${word}`});
      };
      label("new",n.new ?? n.fresh ?? 0,"new",false);
      label("learning",n.learning||0,"learning",true);
      label("review",n.review||0,"review",true);
      if(n.errors)el.createEl("span",{text:` · ${n.errors} content errors`,cls:"srs-errors"});
    }
    function contentProblems(available) {
      return [...ctx.knownErrors.values()].filter(c=>c.content_error && (!activeGroup || c.group===activeGroup) &&
        (!ctx.selectedDeck || deckMatches(c,ctx.selectedDeck)));
    }
    function showErrors(available) {
      const count=ctx.schedulingIndex?.counts(ctx.selectedDeck,activeGroup).errors??contentProblems(available).length;
      if(!count)return;
      const details=homepage.createEl("details");details.createEl("summary",{text:`Inspect ${count} content errors`});
      let loaded=false;
      details.ontoggle=()=>{
        if(!details.open||loaded)return;loaded=true;
        for(const category of groupContentErrors(contentProblems(available))){
          const section=details.createEl("details");section.createEl("summary",{text:`${category.category} · ${category.groups.reduce((n,g)=>n+g.cards.length,0)} errors`});
          for(const group of category.groups){
            const bucket=section.createEl("details");bucket.createEl("summary",{text:`${group.type} · ${group.error} · ${group.cards.length} cards`});
            let offset=0,more;
            const page=()=>{
              more?.remove();
              for(const card of group.cards.slice(offset,offset+50)){
                const row=bucket.createDiv();row.createEl("p",{text:card.note_uid||card.id});
                if(card.source?.path)row.createEl("a",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
              }
              offset+=50;
              if(offset<group.cards.length){more=bucket.createEl("button",{text:"Show more cards"});more.onclick=page;}
            };
            bucket.ontoggle=()=>{if(bucket.open&&offset===0)page();};
          }
        }
      };
    }
}
