import { studyDay } from "./browser-core.js";
import { dayNumber, queueKind } from "./browser-v2.js";
import { addStudyLimitActivity, chargeStudyLimit, studyLimitAllows, studyLimitBudgets, studyLimitFields, studyLimitKind, studyLimitedDecks, studyMemberships, studyScopeLimited } from "./browser-study.js";

// In-memory scheduling index. Catalog scans belong to construction, not navigation.
const INDEX_KINDS = ["new", "review", "intraday", "interday"];
const indexZeros = () => ({new:0,review:0,intraday:0,interday:0,total:0,errors:0});
// Anki allocation order: current due day (a review moves it), then id. The
// imported card.anki_due is only the fallback for cards never rescheduled.
const dueDayOf = (card,states) => states?.get(card.id)?.state?.anki_due ?? card.anki_due ?? 0;
const indexOrder = (a,b) => (a.anki_due??0)-(b.anki_due??0)||a.id.localeCompare(b.id);
// `compare` picks the best card; `order` is the tree key and must stay fixed
// while a card is in the tree, so SchedulingIndex caches each card's due day.
export class SchedulingOrder {
  constructor(compare=indexOrder,order=indexOrder){this.root=null;this.compare=compare;this.order=order;}
  priority(id){let h=2166136261;for(let i=0;i<id.length;i++)h=Math.imul(h^id.charCodeAt(i),16777619);return h>>>0;}
  fix(n){if(!n)return n;n.size=1+(n.left?.size||0)+(n.right?.size||0);n.best=n.card;for(const child of [n.left,n.right])if(child&&this.compare(child.best,n.best)<0)n.best=child.best;return n;}
  rotate(n,right){const p=n[right?'left':'right'];n[right?'left':'right']=p[right?'right':'left'];p[right?'right':'left']=this.fix(n);return this.fix(p);}
  insert(card){
    const add=n=>{if(!n)return this.fix({card,priority:this.priority(card.id),left:null,right:null});const cmp=this.order(card,n.card);if(!cmp){n.card=card;return this.fix(n);}const side=cmp<0?'left':'right';n[side]=add(n[side]);return n[side].priority<n.priority?this.rotate(n,cmp<0):this.fix(n);};
    this.root=add(this.root);
  }
  remove(card){
    const del=n=>{if(!n)return null;const cmp=this.order(card,n.card);if(cmp<0)n.left=del(n.left);else if(cmp>0)n.right=del(n.right);else{if(!n.left)return n.right;if(!n.right)return n.left;const right=n.left.priority<n.right.priority;n=this.rotate(n,right);n[right?'right':'left']=del(n[right?'right':'left']);}return this.fix(n);};
    this.root=del(this.root);
  }
  bulk(cards){
    const stack=[];
    for(const card of cards){const node={card,priority:this.priority(card.id),left:null,right:null};let last=null;while(stack.length&&stack.at(-1).priority>node.priority)last=stack.pop();node.left=last;if(stack.length)stack.at(-1).right=node;stack.push(node);}
    this.root=stack[0]||null;const finish=n=>{if(n){finish(n.left);finish(n.right);this.fix(n);}};finish(this.root);
  }
  // In-order walk; stops when fn returns false.
  each(fn){const walk=n=>!n||walk(n.left)&&fn(n.card)!==false&&walk(n.right);walk(this.root);}
  rank(card){let n=this.root,total=0;while(n){if(this.order(n.card,card)<=0){total+=1+(n.left?.size||0);n=n.right;}else n=n.left;}return total;}
  bestThrough(bound){
    if(!bound)return this.root?.best;
    let n=this.root,best;const take=c=>{if(c&&(!best||this.compare(c,best)<0))best=c;};
    while(n){if(this.order(n.card,bound)<=0){take(n.left?.best);take(n.card);n=n.right;}else n=n.left;}return best;
  }
}
// Scopes are (study deck or null for all cards, group). Each keeps per-kind orders of
// its cards; counts without a daily limit in play are the order counters, and counts
// under study-deck limits come from a greedy allocation in reviewQueueV2's order.
export class SchedulingIndex {
  constructor(cards,states,manifest,activity,now,memberships){
    this.cards=new Map(cards.map(c=>[c.id,c]));this.states=states;this.manifest=manifest;this.now=now;this.today=dayNumber(now,manifest.timing);
    this.scopes=new Map();this.reverse=new Map();this.introduced=new Set();this.kinds=new Map();this.wakes=[];this.versions=new Map();
    this.stats={catalogCards:0,cardUpdates:0,countUpdates:0,queueReads:0};this.buried=new Set();this.ordering=new Map();this.building=true;
    this.study=manifest.study;this.limited=studyLimitedDecks(this.study);this.studied=new Map();this.scopeLimits=new Map();
    this.ignoreReviewLimit=Boolean(manifest.scheduling.collection?.newCardsIgnoreReviewLimit);
    this.deckOrder=Object.entries(this.study?.decks||{}).sort(([,a],[,b])=>a.name.localeCompare(b.name));
    // Study decks holding each card, as a Set.
    this.cardDecks=new Map();
    if(this.study)for(const [id,ids] of memberships||studyMemberships(cards,this.study,manifest))for(const cid of ids){if(!this.cardDecks.has(cid))this.cardDecks.set(cid,new Set());this.cardDecks.get(cid).add(id);}
    const startDay=new Map(cards.map(c=>[c.id,dueDayOf(c,states)]));
    for(const card of [...cards].sort((a,b)=>startDay.get(a.id)-startDay.get(b.id)||a.id.localeCompare(b.id))){
      this.stats.catalogCards++;
      const keys=[];for(const id of [null,...(this.cardDecks.get(card.id)||[])])for(const group of ['',...(card.group?[card.group]:[])]){
        const key=JSON.stringify([id,group]);keys.push(key);
        if(!this.scopes.has(key))this.scopes.set(key,{id,group,...indexZeros(),counts:null,orders:Object.fromEntries(INDEX_KINDS.map(k=>[k,new SchedulingOrder((a,b)=>this.compareDue(a,b),(a,b)=>this.compareKey(a,b))]))});
      }
      this.reverse.set(card.id,keys);this.change(card,1);this.scheduleWake(card);
    }
    this.building=false;
    for(const scope of this.scopes.values())for(const order of Object.values(scope.orders)){order.bulk(order.pending||[]);delete order.pending;}
    for(const event of activity)this.addActivity(event);
  }
  key(id,group=''){return JSON.stringify([id??null,group||'']);}
  change(card,delta){
    if(card.retired)return;
    const kind=delta>0?queueKind(card,this.states.get(card.id),this.manifest,this.now,this.today):this.kinds.get(card.id);
    if(delta>0){this.kinds.set(card.id,kind);const state=this.states.get(card.id)?.state;this.ordering.set(card.id,{priority:kind==='intraday'?(state.due>this.now?4:0):kind==='interday'?1:kind==='review'?2:3,due:state?.due||0,day:dueDayOf(card,this.states)});}
    for(const key of this.reverse.get(card.id)||[]){
      const scope=this.scopes.get(key);scope.total+=delta;if(card.content_error)scope.errors+=delta;
      if(!kind)continue;
      scope[kind]+=delta;const order=scope.orders[kind];
      if(delta<0)order.remove(card);else if(!this.buried.has(card.id)){if(this.building)(order.pending??=[]).push(card);else order.insert(card);}
    }
  }
  addActivity(event){
    if(event.kind==='anki_state'||event.kind==='historical_review'||event.kind==='scheduling_baseline'||event.kind==='card_settings'||studyDay(event.review_time_ms,this.manifest.timing)!==studyDay(this.now,this.manifest.timing))return;
    const card=this.cards.get(event.card_id);if(!card||event.was_new&&this.introduced.has(card.id))return;
    if(event.was_new)this.introduced.add(card.id);
    const kind=this.limited.size&&studyLimitKind(event);
    if(kind)addStudyLimitActivity(this.studied,[...(this.cardDecks.get(card.id)||[])].filter(id=>this.limited.has(id)),kind);
  }
  // Whether a daily limit can affect this scope's counts (see studyLimitAllows).
  limitedScope(scope){
    if(!this.scopeLimits.has(scope.id))this.scopeLimits.set(scope.id,studyScopeLimited(this.study,this.limited,scope.id));
    return this.scopeLimits.get(scope.id);
  }
  counts(id=null,group=''){
    const scope=this.scopes.get(this.key(id,group));if(!scope)return {...indexZeros(),fresh:0,learning:0};
    if(!scope.counts){
      this.stats.countUpdates++;
      const counts=this.limitedScope(scope)?this.limitedAllocation(scope).counts:scope;
      scope.counts={...indexZeros(),total:scope.total,errors:scope.errors,...Object.fromEntries(INDEX_KINDS.map(k=>[k,counts[k]]))};
      Object.assign(scope.counts,{fresh:scope.counts.new,learning:scope.counts.intraday+scope.counts.interday});
    }
    return scope.counts;
  }
  // Greedy allocation under study-deck limits, in reviewQueueV2's order: kind by kind,
  // then current due day. Buried cards are not in the orders.
  limitedAllocation(scope){
    const ignore=this.ignoreReviewLimit,budgets=studyLimitBudgets(this.limited,this.studied,ignore),cards=[],counts=indexZeros();
    // The scope's own and its parents' limits hold every card in it.
    const shared=[];for(let id=scope.id;id!=null;id=this.study.decks[id]?.parent_id)if(budgets.has(id))shared.push(budgets.get(id));
    for(const kind of ["intraday","interday","review","new"]){
      const fields=studyLimitFields(kind,ignore);
      scope.orders[kind].each(card=>{
        if(shared.some(b=>fields.some(f=>b[f]<=0)))return false;
        const holds=this.cardDecks.get(card.id)||new Set();
        if(!studyLimitAllows(budgets,this.study,scope.id,holds,kind,ignore))return;
        chargeStudyLimit(budgets,holds,kind,ignore);
        counts[kind]++;cards.push(card);
      });
    }
    return {cards,counts};
  }
  tree(group=''){
    const nodes=new Map();for(const [id,deck] of this.deckOrder)nodes.set(id,{id,...deck,...this.counts(id,group),children:[]});
    const roots=[];for(const node of nodes.values())(nodes.get(node.parent_id)?.children||roots).push(node);
    return roots;
  }
  compareKey(a,b){return this.ordering.get(a.id).day-this.ordering.get(b.id).day||a.id.localeCompare(b.id);}
  compareDue(a,b){
    const x=this.ordering.get(a.id),y=this.ordering.get(b.id);
    return x.priority-y.priority||x.due-y.due||a.id.localeCompare(b.id);
  }
  bury(id){
    if(this.buried.has(id))return;this.buried.add(id);
    const card=this.cards.get(id),kind=this.kinds.get(id);if(!kind)return;
    for(const key of this.reverse.get(id)||[])this.scopes.get(key).orders[kind].remove(card);
  }
  clearBuried(){
    const ids=[...this.buried];this.buried.clear();
    for(const id of ids){const card=this.cards.get(id),kind=this.kinds.get(id);if(!card||!kind)continue;
      for(const key of this.reverse.get(id)||[])this.scopes.get(key).orders[kind].insert(card);
    }
  }
  // Counts are recomputed on the next read. A daily limit couples every scope that shares one.
  invalidate(){for(const scope of this.scopes.values())scope.counts=null;}
  queue(id=null,group=''){
    this.stats.queueReads++;const scope=this.scopes.get(this.key(id,group));if(!scope)return {...this.counts(id,group),cards:[]};
    let best;const take=c=>{if(c&&(!best||this.compareDue(c,best)<0))best=c;};
    if(this.limitedScope(scope))this.limitedAllocation(scope).cards.forEach(take);
    else for(const kind of INDEX_KINDS)take(scope.orders[kind].root?.best);
    return {...this.counts(id,group),cards:best?[best]:[]};
  }
  update(card,value,event){
    const previous=this.cards.get(card.id);this.change(previous,-1);this.cards.set(card.id,card);if(value)this.states.set(card.id,value);this.change(card,1);this.scheduleWake(card);if(event)this.addActivity(event);this.stats.cardUpdates++;
    this.invalidate();
  }
  scheduleWake(card){
    const version=(this.versions.get(card.id)||0)+1;this.versions.set(card.id,version);
    const state=this.states.get(card.id)?.state,q=state?.queue??card.queue,due=state?.due??card.due_ms;
    const times=q===1||q===4?[due-(this.manifest.scheduling.collection.collapseTime??1200)*1000+(q===1?1:0),due]:[2,3].includes(q)&&state?.anki_due===undefined&&card.anki_due===undefined?[due]:[];
    for(const time of times)if(time>this.now){const entry={time,id:card.id,version};this.wakes.push(entry);let i=this.wakes.length-1;while(i){const p=(i-1)>>1;if(this.wakes[p].time<=time)break;this.wakes[i]=this.wakes[p];i=p;}this.wakes[i]=entry;}
  }
  advance(now){
    if(dayNumber(now,this.manifest.timing)!==this.today)return false;
    this.now=now;
    while(this.wakes[0]?.time<=now){const first=this.wakes[0],last=this.wakes.pop();if(this.wakes.length){this.wakes[0]=last;let i=0;while(true){let c=i*2+1;if(c>=this.wakes.length)break;if(c+1<this.wakes.length&&this.wakes[c+1].time<this.wakes[c].time)c++;if(this.wakes[i].time<=this.wakes[c].time)break;[this.wakes[i],this.wakes[c]]=[this.wakes[c],this.wakes[i]];i=c;}}if(this.versions.get(first.id)===first.version)this.update(this.cards.get(first.id));}
    return true;
  }
  get nextWake(){return this.wakes[0]?.time??Infinity;}
}
