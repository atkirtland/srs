import { AUDIT_REASONS, dayNumber, effectiveSettings, reviewAnalytics, reviewAudit } from "../browser-v2.js";
import { metricQuery } from "../browser-query.js";

export function install(ctx) {
    const {homepage, notice} = ctx;
    Object.assign(ctx, {invalidateAnalytics, recordAnalytics, loadAnalytics, showAnalytics});
    // One full scan per period and study day. Answers and undos saved by this view update
    // the report in place (see syncIndex and forgetAnswer); only a rebuilt index rescans.
    ctx.analytics=null, ctx.analyticsLoad=null, ctx.analyticsGeneration=0, ctx.analyticsDays=30, ctx.managerSort="again";
    const analyticsCurrent=()=>ctx.analytics&&ctx.analytics.days===ctx.analyticsDays&&ctx.analytics.day===dayNumber(Date.now(),ctx.manifest.timing)?ctx.analytics:null;Object.assign(ctx,{analyticsCurrent});
    function invalidateAnalytics(){ctx.analytics=null;ctx.analyticsLoad=null;ctx.analyticsGeneration++;}
    function recordAnalytics(events){for(const event of events){ctx.analytics?.add(event);ctx.analyticsLoad?.result.add(event);}}
    function loadAnalytics({quiet=false}={}){
      if(analyticsCurrent())return Promise.resolve(ctx.analytics);
      const day=dayNumber(Date.now(),ctx.manifest.timing);
      if(ctx.analyticsLoad?.days===ctx.analyticsDays&&ctx.analyticsLoad.day===day)return ctx.analyticsLoad.promise;
      const generation=++ctx.analyticsGeneration;
      const result=Object.assign(reviewAnalytics(Date.now(),ctx.analyticsDays,ctx.manifest.timing),{days:ctx.analyticsDays,day});
      if(!quiet)notice.textContent="Analyzing review history…";
      const promise=ctx.index.scanReviews(result.visit).then(()=>{
        if(!quiet&&notice.textContent==="Analyzing review history…")notice.textContent="";
        // A rebuilt index or an undo during the scan makes this result unreliable.
        if(generation!==ctx.analyticsGeneration)return loadAnalytics({quiet});
        ctx.analytics=result;ctx.analyticsLoad=null;return result;
      },error=>{if(generation===ctx.analyticsGeneration)ctx.analyticsLoad=null;throw error;});
      ctx.analyticsLoad={days:ctx.analyticsDays,day,result,promise};
      return promise;
    }
    const retentionOf=card=>{try{return effectiveSettings(card,ctx.manifest).desired_retention;}catch{return NaN;}};
    const auditCards=(available,report)=>report?reviewAudit(available,report,ctx.states,retentionOf):null;Object.assign(ctx,{auditCards});
    const attentionLabel=metric=>metric==="attention"?"Needs attention":`Needs attention: ${AUDIT_REASONS[metric.slice(10)]?.label||metric.slice(10)}`;
    function openAnalyzedCards(metric="all"){
      // Attention lists put the cards costing the most review time first.
      ctx.panel="";ctx.managing=true;ctx.managerQuery=metricQuery(metric);ctx.managerSort=metric==="time"||metric.startsWith("attention")?"duration":"again";
      ctx.editedCardId=null;ctx.guardedDraw();
    }
    function showAnalytics(available){
      homepage.createEl("h2",{text:"Review analytics"});
      const period=homepage.createEl("select",{attr:{"aria-label":"Analytics period"}});
      for(const days of [30,90,365])period.createEl("option",{value:String(days),text:`Last ${days} study days`});
      period.value=String(ctx.analyticsDays);period.onchange=()=>{ctx.analyticsDays=Number(period.value);invalidateAnalytics();ctx.guardedDraw();};
      homepage.createEl("p",{text:"Includes imported Anki and local attempts. Recall measures scheduled review attempts (Hard, Good, or Easy count as recalled); learning attempts count toward time and failures. Manual scheduling entries are excluded.",cls:"srs-muted"});
      const total=[...ctx.analytics.cards.values()].reduce((a,m)=>{for(const k of Object.keys(a))a[k]+=m[k];return a;},{attempts:0,again:0,duration:0,recallAttempts:0,recalled:0});
      homepage.createEl("p",{text:`${total.attempts.toLocaleString()} attempts · ${Math.round(total.duration/60000)} minutes · ${total.recallAttempts?(100*total.recalled/total.recallAttempts).toFixed(1)+"% review recall":"No scheduled review attempts"}`});
      const chart=(title,rows)=>{
        const box=homepage.createDiv({cls:"srs-analytics-chart"});box.createEl("h3",{text:title});
        const max=Math.max(1,...rows.map(r=>r.value));
        for(const r of rows){const button=box.createEl("button",{cls:"srs-chart-row",attr:{"aria-label":`${r.label}: ${r.text}. View cards`}});
          button.createEl("span",{text:r.label});const track=button.createEl("span",{cls:"srs-chart-track"});track.createEl("span",{cls:"srs-chart-bar"}).style.width=`${100*r.value/max}%`;
          button.createEl("span",{text:r.text});button.onclick=()=>openAnalyzedCards(r.metric);
        }
      };
      // Weekly bins keep charts readable on phones; bar labels include sample sizes.
      const weeks=new Map();for(const [day,m] of ctx.analytics.daily){const key=Math.floor((ctx.analytics.day-day)/7);const v=weeks.get(key)||{recalled:0,recallAttempts:0};v.recalled+=m.recalled;v.recallAttempts+=m.recallAttempts;weeks.set(key,v);}
      chart("Review recall by week",[...weeks].sort((a,b)=>b[0]-a[0]).map(([w,m])=>({label:w===0?"Past 7 days":`${w*7+1}–${Math.min((w+1)*7,ctx.analyticsDays)} days ago`,value:m.recallAttempts?100*m.recalled/m.recallAttempts:0,text:m.recallAttempts?`${(100*m.recalled/m.recallAttempts).toFixed(0)}% (${m.recallAttempts})`:"No review attempts",metric:`week:${w}`})));
      const groups=new Map();for(const card of available){const m=ctx.analytics.cards.get(card.id);if(!m)continue;const source=card.source_id||card.group||card.anki_notetype||"Other";groups.set(source,(groups.get(source)||0)+m.duration);}
      chart("Review time by source (top 10)",[...groups].sort((a,b)=>b[1]-a[1]).slice(0,10).map(([source,time])=>({label:source,value:time,text:`${(time/60000).toFixed(1)} min`,metric:`source:${source}`})));
      chart("Again answers per card",[["0",0,0],["1–2",1,2],["3–4",3,4],["5+",5,Infinity]].map(([label,min,max])=>({label,value:[...ctx.analytics.cards.values()].filter(m=>m.again>=min&&m.again<=max).length,text:`${[...ctx.analytics.cards.values()].filter(m=>m.again>=min&&m.again<=max).length} cards`,metric:`fail:${min}:${max}`})));
      homepage.createEl("button",{text:"Browse analyzed cards"}).onclick=()=>openAnalyzedCards("reviewed");
      const audit=auditCards(available,ctx.analytics);
      chart("Cards that need attention",Object.entries(AUDIT_REASONS).map(([key,reason])=>{const n=[...audit.values()].filter(r=>r.includes(key)).length;
        return {label:reason.label,value:n,text:`${n.toLocaleString()} cards`,metric:`attention:${key}`};}));
      const help=homepage.createEl("details");help.createEl("summary",{text:"What these mean"});
      for(const reason of Object.values(AUDIT_REASONS))help.createEl("p",{text:`${reason.label}: ${reason.description}. ${reason.advice}`});
      const unchecked=available.filter(c=>!c.retired&&!c.frontText).length;
      if(unchecked)homepage.createEl("p",{text:`Duplicate questions are found only among cards with checked content (${unchecked.toLocaleString()} unchecked). Use Search card content in Cards to check them.`,cls:"srs-muted"});
      homepage.createEl("button",{text:`Browse ${audit.size.toLocaleString()} cards that need attention`}).onclick=()=>openAnalyzedCards("attention");
    }
}
