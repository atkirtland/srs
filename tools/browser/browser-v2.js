// Browser implementation bundled into ../view.js by build.py. No runtime tooling.
function effectiveSettings(card, manifest) {
  if(manifest.study){
    const id=studyProfileId(card,manifest.study,manifest),profile=manifest.study.profiles[id];
    const deck=manifest.scheduling.decks[card.deck_id];
    const retention=profile.imported_preset===deck?.normal?.config_id ? deck.normal.desired_retention : undefined;
    return {...profile.settings,preset_id:id,desired_retention:retention??profile.settings.desired_retention};
  }
  if (!manifest.scheduling) return manifest.scheduler;
  const meta = manifest.scheduling;
  const deck = meta.decks[card.deck_id];
  const preset = meta.presets[deck.normal.config_id || "1"];
  const s = preset.settings;
  const field = ["fsrs_params_6", "fsrs_params_5", "fsrs_params_4"].find(k => s[k]?.length);
  return {
    algorithm: "FSRS-6", weights: s[field] || [], parameter_field: field,
    parameter_policy: meta.parameter_policy, source_anki_version: meta.source_anki_version,
    preset_id: preset.id, desired_retention: deck.normal.desired_retention ?? s.desired_retention,
    maximum_interval: s.maximum_review_interval, minimum_interval: s.minimum_lapse_interval,
    learning_steps: s.learn_steps, relearning_steps: s.relearn_steps,
    new_cards_per_day: s.new_per_day, enable_fuzz: false,
    short_term_with_steps: Boolean(meta.collection.fsrsShortTermWithStepsEnabled)
  };
}
function renderV2(template, fields, ordinal = 0, answer = false, options = {}) {
  if (options.allow_javascript !== true && /<script\b|\bon\w+\s*=|javascript:/i.test(template)) throw Error("Unsupported template operation: JavaScript (enable allow_javascript in config/cards.json)");
  const token = /{{([#/^]?)([^{}]+)}}/g;
  const stack = [{visible: true, name: null}];
  let output = "", offset = 0;
  const value = expression => {
    const parts = expression.split(":"), key = parts.pop();
    if (!Object.hasOwn(fields, key)) throw Error(`Missing template field: ${key}`);
    let v = String(fields[key] ?? "");
    for (const filter of parts.reverse()) {
      if (filter === "cloze") v = v.replace(/{{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?}}/g,
        (_, n, body, hint) => +n === ordinal + 1 ? answer ? body : `[${hint || "…"}]` : body);
      else if (filter === "text") v = v.replace(/<[^>]*>/g, "");
      else if (filter === "type") throw Error("Unsupported template operation: type-answer input");
      else throw Error(`Unsupported template filter: ${filter}`);
    }
    return v;
  };
  for (const match of template.matchAll(token)) {
    if (stack.at(-1).visible) output += template.slice(offset, match.index);
    const [, marker, key] = match;
    if (marker === "#" || marker === "^") {
      const present = value(key).trim() !== "";
      stack.push({name: key, visible: stack.at(-1).visible && (marker === "#" ? present : !present)});
    } else if (marker === "/") {
      if (stack.length === 1 || stack.pop().name !== key) throw Error(`Unbalanced template section: ${key}`);
    } else if (stack.at(-1).visible) output += value(key);
    offset = match.index + match[0].length;
  }
  if (stack.length !== 1 || /{{|}}/.test(template.replace(token, ""))) throw Error("Unsupported template syntax");
  return output + template.slice(offset);
}
function templateScriptParts(content, allowJavascript = false) {
  const scripts=[];
  const html=content.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,(_,attributes,code)=>{
    if(allowJavascript!==true)throw Error("Template JavaScript is disabled");
    if(/\bsrc\s*=/i.test(attributes))throw Error("External template scripts are unsupported; use inline JavaScript");
    if(/\btype\s*=\s*["']?module\b/i.test(attributes))throw Error("Module template scripts are unsupported; use inline JavaScript");
    scripts.push(code);return "";
  });
  return {html,scripts};
}
function runTemplateScripts(container, scripts, documentRoot = globalThis.document) {
  if(!scripts.length)return;
  // Scope common Anki DOM lookups to the displayed side, including duplicate
  // question/answer IDs. This is a convenience, not an execution sandbox.
  const scopedDocument=new Proxy(documentRoot,{get(target,key){
    if(key==="getElementById")return id=>[...container.querySelectorAll("[id]")].find(el=>el.id===id)||null;
    if(key==="querySelector"||key==="querySelectorAll")return container[key].bind(container);
    const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
  }});
  for(const code of scripts)new Function("document",code).call(container,scopedDocument);
}
// Markdown renderers do not expand wikilink embeds inside HTML template blocks.
function resolveImageEmbeds(content, sourcePath, resolveFile, resourcePath) {
  const escape = value => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return content.replace(/!\[\[([^\]\n]+)\]\]/g, (embed, reference) => {
    const [target, size] = reference.split("|");
    const path = target.split("#")[0];
    if (!/\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(path)) return embed;
    const file = resolveFile(path, sourcePath);
    if (!file) throw Error(`Missing vault image: ${path}`);
    const dimensions = size?.match(/^(\d+)(?:x(\d+))?$/);
    return `<img src="${escape(resourcePath(file))}" alt="${escape(path.split("/").at(-1))}"${dimensions ? ` width="${dimensions[1]}"${dimensions[2] ? ` height="${dimensions[2]}"` : ""}` : ""}>`;
  });
}
function transformField(name, value, note) {
  const text = v => v == null ? "" : String(v).trim();
  const list = v => Array.isArray(v) ? v : [v];
  const label = v => text(v).replace(/^!?\[\[([^\]|#]+)(?:[|#]([^\]]*))?\]\]$/, (_, p, l) => l || p.split("/").at(-1).replace(/\.md$/, ""));
  const media = v => list(v).filter(x => text(x)).map(x => {
    const m = text(x).match(/^!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/);
    if (!m) throw Error(`Expected vault media reference: ${text(x)}`);
    return `![[${m[1]}]]`;
  }).join("\n");
  switch (name) {
    case "text": case "markdown_body": return text(value);
    case "capitalize": return text(value).replace(/^./, x => x.toUpperCase());
    case "functional_group_name": return text(value).replace(/-group$/i, "").replace(/^./, x => x.toUpperCase());
    case "ph_front": return text(note.metadata.name_zh) || text(note.metadata.name_en) || note.filename;
    case "ph_units": return "pH";
    case "title_or_filename": return (Array.isArray(value) ? text(value[0]) : text(value)) || note.filename;
    case "first_alias": if (!Array.isArray(value) || !text(value[0])) throw Error("Missing first alias"); return text(value[0]);
    case "chinese_alias": {const v = list(value).find(x => /\p{Script=Han}/u.test(text(x))); if (!v) throw Error("Missing Chinese alias"); return text(v);}
    case "wikilink_label": return label(value);
    case "comma_separated_labels": return list(value).map(label).filter(Boolean).join(", ");
    case "image": case "image_list": case "optional_image": case "sound": return media(value);
    case "country_flags": return [note.metadata.flag_blur, value].filter(x => text(x)).map(media).join("\n");
    case "image_or_text": return Array.isArray(value) || /^!?\[\[/.test(text(value)) ? media(value) : text(value);
    case "chemical_structure": {const v = note.metadata.structure_image || note.metadata.structure_latex || note.metadata.structure; return v ? transformField("image_or_text", v, note) : "";}
    case "markdown_link_list": return list(value).map(text).filter(Boolean).join("\n\n");
    case "indian_union_territory": return note.path.split("/").at(-2) === "union-territories" ? "Yes" : "No";
    case "us_state_name": {const v = note.lookups?.us_states?.[note.filename.toLowerCase()]; if (!v) throw Error("Unknown US state filename"); return v;}
    case "classical_back": {const composer = label(note.metadata.composer); if (!composer) throw Error("Missing composer"); return `${composer} - ${text(value)}${note.metadata.info ? "\n\n" + text(note.metadata.info) : ""}`;}
    default: throw Error(`Unsupported source transformation: ${name}`);
  }
}
function fieldsFromNote(card, note) {
  const specs = card.source.fields || Object.entries(card.source.field_map || {}).map(([anki, source]) => ({anki, source, transform: "text", required: false}));
  const fields = {};
  for (const spec of specs) {
    let value = spec.source === "$filename" ? note.filename : spec.source === "$body" ? note.body : note.metadata[spec.source];
    if (value === undefined && spec.required && !["blank", "omit"].includes(spec.missing_source) && spec.transform !== "optional_image")
      throw Error(`Missing source field: ${spec.source}`);
    fields[spec.anki] = transformField(spec.transform, value, note);
  }
  for (const key of card.template.required_fields) if (!String(fields[key] ?? "").trim()) throw Error(`Missing required field: ${key}`);
  return fields;
}
function prepareTaxonomy(notes) {
  const normalized = s => s.normalize("NFC").toLowerCase().replace(/\.md$/i, "");
  const exact = new Map(), stems = new Map(), parents = new Map();
  for (const note of notes) {
    const key = normalized(note.path.replace(/^.*?wiki\/life\//, ""));
    exact.set(key,note);const stem=normalized(note.filename);
    stems.set(stem,[...(stems.get(stem)||[]),note]);parents.set(note.path,[]);
  }
  for(const parent of notes) for(const item of [parent.metadata.child,parent.metadata.children].flat().filter(Boolean)) {
    const m=String(item).match(/^!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/);
    if(!m)throw Error(`Invalid taxonomy child: ${item}`);
    const target=normalized(m[1].replace(/^wiki\/life\//,""));
    let child=exact.get(target);
    if(!child){const matches=stems.get(target.split("/").at(-1))||[];if(matches.length>1)throw Error(`Ambiguous taxonomy child: ${item}`);child=matches[0];}
    if(child)parents.get(child.path).push(parent);
  }
  const output=new Map();
  for(const note of notes) {
    const byRank=new Map(),seen=new Set();
    const visit=(n,visiting)=>{
      if(visiting.has(n.path))throw Error("Cycle in taxonomy ancestry");
      if(seen.has(n.path))return;seen.add(n.path);
      const m=n.filename.match(/^(\S+)\s+(.+)$/);if(!m)throw Error("Taxonomy filename must be '<rank> <scientific name>'");
      const key=m[1].toLowerCase();byRank.set(key,[...new Set([...(byRank.get(key)||[]),m[2]])]);
      for(const p of parents.get(n.path))visit(p,new Set([...visiting,n.path]));
    };visit(note,new Set());
    const [rank,...scientific]=note.filename.split(" ");
    const get=r=>(byRank.get(r)||[]).join("; ");
    const kingdom=get("kingdom");let family=get("family");
    if(kingdom.toLowerCase()==="plantae")family=[family,get("subfamily"),get("tribe")].filter(Boolean).join(" - ");
    const familyDisplay=family&&kingdom?`${family} (${kingdom})`:family||(kingdom?`(${kingdom})`:"");
    output.set(note.path,{...note.metadata,$taxonomy_rank:rank,$taxonomy_scientific_name:scientific.join(" "),$taxonomy_genus:get("genus"),$taxonomy_family:familyDisplay});
  }
  return output;
}
function dayNumber(now, timing) {
  return Math.round((Date.parse(studyDay(now, timing)) - Date.parse(timing.day_zero)) / 86400000);
}
function cardSuspended(card, value) {
  return card.card_settings?.suspended ?? ((value?.state?.queue ?? card.queue) === -1);
}
function queueKind(card, value, manifest, now, today = dayNumber(now, manifest.timing)) {
  if (card.retired || card.card_settings?.suspended === true) return null;
  const state = value?.state;
  let q = state?.queue ?? card.queue;
  if (q === -1 && card.card_settings?.suspended === false)
    q = card.card_type === 0 ? 0 : card.card_type === 2 ? 2 : card.scheduling?.due > 1e9 ? 1 : 3;
  const lastUnburied = manifest.scheduling?.collection.lastUnburied ?? 0;
  if ((q === -2 || q === -3) && (today > lastUnburied || today + 7 < lastUnburied))
    q = card.card_type === 0 ? 0 : card.card_type === 2 ? 2 : card.scheduling?.due > 1e9 ? 1 : 3;
  if (q < 0) return null;
  if (q === 0) return "new";
  if (q === 1) return (state?.due ?? card.due_ms) < now + (manifest.scheduling?.collection.collapseTime ?? 1200) * 1000 ? "intraday" : null;
  if (q === 4) return (state?.due ?? card.due_ms) <= now + (manifest.scheduling?.collection.collapseTime ?? 1200) * 1000 ? "intraday" : null;
  if (q === 2 || q === 3) {
    const dueDay = state?.anki_due ?? card.anki_due;
    const due = dueDay !== undefined ? dueDay <= today : state?.due <= now;
    return due ? q === 3 ? "interday" : "review" : null;
  }
  return null;
}
function deckTree(cards, states, manifest, now, activity = [], aggregates = null) {
  const meta = manifest.scheduling;
  if (!meta) return [];
  const today = dayNumber(now, manifest.timing);
  const nodes = new Map(Object.values(meta.decks).map(deck => [deck.id, {...deck, children: [],
    new: 0, review: 0, intraday: 0, interday: 0, errors: 0, total: 0}]));
  if(aggregates)for(const [id,raw] of aggregates.raw){const node=nodes.get(id);if(node)for(const key of ["new","review","intraday","interday","errors","total"])node[key]=raw[key]||0;}
  for (const c of cards) {
    if (c.retired) continue;
    const node = nodes.get(c.deck_id);
    if (!node) continue;
    node.total++;
    if (c.content_error) node.errors++;
    const kind = queueKind(c, states.get(c.id), manifest, now, today);
    if (kind) node[kind]++;
  }
  const roots = [];
  for (const n of nodes.values()) (nodes.get(n.parent_id)?.children || roots).push(n);
  const added = aggregates?.added || new Map(), introduced = new Set();
  const byCard = new Map(cards.map(c => [c.id, c]));
  const currentDay = studyDay(now, manifest.timing);
  for (const event of activity) {
    if (event.kind === "anki_state" || event.kind === "historical_review" || event.kind === "scheduling_baseline" || studyDay(event.review_time_ms, manifest.timing) !== currentDay) continue;
    const card = byCard.get(event.card_id);
    if (!card) continue;
    if (event.was_new && introduced.has(card.id)) continue;
    if (event.was_new) introduced.add(card.id);
    let node = nodes.get(card.deck_id);
    while (node) {
      const value = added.get(node.id) || {new: 0, review: 0};
      if (event.was_new) value.new++;
      else if (!event.early && (event.was_review ?? event.state.state === State.Review)) value.review++;
      added.set(node.id, value);
      node = nodes.get(node.parent_id);
    }
  }
  const visit = (n, parent) => {
    const preset = meta.presets[n.normal.config_id || "1"]?.settings;
    let limits = {new: 9999, review: 9999};
    if (preset) {
      const limit = (kind, fallback) => {
        const override = n.normal[`${kind}_limit_today`];
        return override && (override.today ?? 0) === today ? override.limit ?? 0 : n.normal[`${kind}_limit`] ?? fallback;
      };
      const counts = n.common.last_day_studied === today ? n.common : {};
      const extra = added.get(n.id) || {};
      const studiedNew = (counts.new_studied || 0) + (extra.new || 0);
      const studiedReview = (counts.review_studied || 0) + (extra.review || 0);
      limits.review = Math.max(0, limit("review", preset.reviews_per_day) - studiedReview - (meta.collection.newCardsIgnoreReviewLimit ? 0 : studiedNew));
      limits.new = Math.max(0, limit("new", preset.new_per_day) - studiedNew);
      if (!meta.collection.newCardsIgnoreReviewLimit) limits.new = Math.min(limits.new, limits.review);
    }
    if (parent && meta.collection.applyAllParentLimits) {
      limits.new = Math.min(limits.new, parent.new); limits.review = Math.min(limits.review, parent.review);
    }
    n.children.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    for (const child of n.children) {
      visit(child, limits);
      for (const kind of ["new", "review", "intraday", "interday", "errors", "total"]) n[kind] += child[kind];
    }
    n.interday = Math.min(n.interday, limits.review);
    n.review = Math.min(n.review, limits.review - n.interday);
    n.new = Math.min(n.new, limits.new);
    if (!meta.collection.newCardsIgnoreReviewLimit) n.new = Math.min(n.new, limits.review - n.interday - n.review);
    n.learning = n.intraday + n.interday;
  };
  roots.sort((a,b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  roots.forEach(n => visit(n, null));
  return roots.filter(n => !(n.id === "1" && n.total === 0 && !n.children.length && roots.length > 1));
}
function reviewQueueV2(cards, states, events, manifest, now, group, introducedCount, deckId = null, skipped = new Set(), cardFilter = null, precomputedTree = null, context = null) {
  if (!manifest.scheduling) return reviewQueue(cards, states, events, manifest, now, group, introducedCount);
  const tree = precomputedTree || deckTree(cards, states, manifest, now, events);
  const nodesById = context?.nodesById || new Map(), kinds = context?.kinds || new Map(), today = dayNumber(now, manifest.timing);
  const kindOf = c => {
    if (!kinds.has(c.id)) kinds.set(c.id, queueKind(c, states.get(c.id), manifest, now, today));
    return kinds.get(c.id);
  };
  const find = nodes => {for (const n of nodes) {nodesById.set(n.id,n); find(n.children);}};
  if(!nodesById.size)find(tree);
  const node = nodesById.get(deckId);
  const selected = node ? [node] : tree;
  const allowed = new Map();
  // Study-deck limits are shared by every root, so allocate kind by kind across
  // roots; native allowances are per root, which keeps the old result without them.
  const limited = studyLimitedDecks(manifest.study), ignoreReview = Boolean(manifest.scheduling.collection?.newCardsIgnoreReviewLimit);
  let cardDecks = null, studyBudgets = null;
  if (limited.size) {
    cardDecks = studyLimitCardDecks(limited, context?.memberships || studyMemberships(cards, manifest.study, manifest));
    const studied = new Map(), introduced = new Set(), currentDay = studyDay(now, manifest.timing);
    for (const event of events || []) {
      if (event.kind === "anki_state" || event.kind === "historical_review" || event.kind === "scheduling_baseline" || event.kind === "card_settings" || studyDay(event.review_time_ms, manifest.timing) !== currentDay) continue;
      if (event.was_new && introduced.has(event.card_id)) continue;
      if (event.was_new) introduced.add(event.card_id);
      const kind = studyLimitKind(event);
      if (kind) addStudyLimitActivity(studied, cardDecks.get(event.card_id), kind);
    }
    studyBudgets = studyLimitBudgets(limited, studied, ignoreReview);
  }
  const rootOf = new Map(), budgets = new Map();
  for (const n of selected) {
    const gather = p => {rootOf.set(p.id, n); p.children.forEach(gather);}; gather(n);
    budgets.set(n.id, {new:n.new,review:n.review,interday:n.interday,intraday:n.intraday});
  }
  const eligible = cards.filter(c => rootOf.has(c.deck_id) && (!group || c.group === group) && (!cardFilter || cardFilter(c)) && states.has(c.id));
  const dueDay = c => states.get(c.id)?.state?.anki_due ?? c.anki_due ?? 0;
  eligible.sort((a,b) => Number(skipped.has(a.id))-Number(skipped.has(b.id)) || dueDay(a) - dueDay(b) || a.id.localeCompare(b.id));
  const used = new Map();
  for (const kind of ["intraday", "interday", "review", "new"]) for (const c of eligible) {
    if (kindOf(c) !== kind) continue;
    const n = rootOf.get(c.deck_id), budget = budgets.get(n.id);
    if (budget[kind] <= 0) continue;
    let path = manifest.scheduling.decks[c.deck_id], ok = true;
    const ancestors = [];
    while (path) {
      ancestors.push(path.id);
      const entry = used.get(path.id) || {new:0,review:0,interday:0,intraday:0};
      const target = nodesById.get(path.id);
      if (target && entry[kind] >= target[kind]) ok = false;
      if (path.id === n.id) break;
      path = manifest.scheduling.decks[path.parent_id];
    }
    if (!ok || studyBudgets && !takeStudyLimit(studyBudgets, cardDecks.get(c.id), kind, ignoreReview)) continue;
    for (const id of ancestors) {const entry = used.get(id) || {new:0,review:0,interday:0,intraday:0};entry[kind]++;used.set(id,entry);}
    budget[kind]--; allowed.set(c.id,c);
  }
  const chosen = [...allowed.values()];
  const priority = c => {
    const kind=kindOf(c);
    return kind==="intraday" ? (states.get(c.id).state.due>now?4:0) : kind==="interday"?1:kind==="review"?2:3;
  };
  chosen.sort((a,b)=>priority(a)-priority(b) || (states.get(a.id).state.due||0)-(states.get(b.id).state.due||0) || a.id.localeCompare(b.id));
  return {cards: chosen, fresh: chosen.filter(c => kindOf(c) === "new").length,
    learning:chosen.filter(c => ["intraday","interday"].includes(kindOf(c))).length,
    review:chosen.filter(c => kindOf(c) === "review").length, tree};
}
function reviewIntervalLabel(state, now, timing) {
  if (state.queue === 2) return `${state.scheduled_days}d`;
  if (state.queue === 3) return `${state.anki_due - dayNumber(now, timing)}d`;
  const minutes = Math.max(0, Math.round((state.due - now) / 60000));
  return minutes < 1440 ? `${minutes}m` : `${Math.round(minutes / 1440)}d`;
}
function studyDayStart(day, timing) {
  const target = Date.parse(timing.day_zero) + day * 86400000 + timing.rollover_hour * 3600000;
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {timeZone:timing.timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(guess)).map(x=>[x.type,x.value]));
    guess += target - Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second);
  }
  return guess;
}

function groupContentErrors(cards) {
  const categories=new Map();
  for(const card of cards){
    const category=card.group||"Other",type=card.anki_notetype||"Card",error=card.content_error;
    if(!error)continue;
    if(!categories.has(category))categories.set(category,new Map());
    const groups=categories.get(category),key=JSON.stringify([type,error]);
    if(!groups.has(key))groups.set(key,{type,error,cards:[]});
    groups.get(key).cards.push(card);
  }
  return [...categories].sort(([a],[b])=>a.localeCompare(b)).map(([category,groups])=>({category,
    groups:[...groups.values()].sort((a,b)=>a.type.localeCompare(b.type)||a.error.localeCompare(b.error)).map(group=>({...group,
      cards:group.cards.sort((a,b)=>(a.note_uid||a.id).localeCompare(b.note_uid||b.id)||a.id.localeCompare(b.id))}))}));
}

function preparePresidents(notes) {
  const orders=new Map();
  for(const note of notes)for(const term of note.metadata.terms||[]){
    const order=Number(term.order);if(!Number.isInteger(order)||order<1)throw Error("Invalid president term order");
    const name=String(note.metadata.name||note.filename);
    if(orders.has(order)&&orders.get(order)!==name)throw Error(`Duplicate president order: ${order}`);
    orders.set(order,name);
  }
  return new Map(notes.map(note=>{
    const terms=note.metadata.terms||[],join=key=>[...new Set(terms.flatMap(t=>[t[key]].flat()).filter(v=>v!=null&&String(v).trim()).map(String))].join(", ");
    const adjacent=delta=>[...new Set(terms.map(t=>orders.get(Number(t.order)+delta)).filter(name=>name&&name!==String(note.metadata.name||note.filename)))].join(", ") || (terms.some(t=>Number(t.order)===(delta<0?1:Math.max(...orders.keys())))?"None":"");
    return [note.path,{...note.metadata,Order:join("order"),"Vice President(s)":join("vice_presidents"),
      "Term Years":join("term_years"),Term:join("dates"),Party:join("party"),Predecessor:adjacent(-1),Successor:adjacent(1)}];
  }));
}

// Checkpoints contain validation outcomes only, never rendered note content.
class ContentCheckProgress {
  constructor(storage,key){
    this.storage=storage;this.key=key;this.signature=null;this.results=new Map();this.active=false;this.deck=null;this.group="";
    try{const saved=JSON.parse(storage.getItem(key)||"null");if(saved?.version===2){this.signature=saved.signature;this.results=new Map(saved.results);this.active=saved.active===true;this.deck=saved.deck;this.group=saved.group||"";}}catch{}
  }
  bind(signature){if(this.signature!==signature){this.signature=signature;this.results.clear();this.active=false;this.save();}}
  save(){try{this.storage.setItem(this.key,JSON.stringify({version:2,signature:this.signature,results:[...this.results],active:this.active,deck:this.deck,group:this.group}));}catch{}}
  invalidate(){this.signature=null;this.results.clear();this.active=false;this.save();}
}

// Deliberate horizontal swipes only; scrolling and slow drags do not rate cards.
function reviewSwipe(dx,dy,elapsed){
  return elapsed<=700&&Math.abs(dx)>=80&&Math.abs(dx)>Math.abs(dy)*2.5?(dx<0?"left":"right"):null;
}
function compactReviewAnswer(front,back,includesFront){
  if(includesFront){front.hidden=true;return;}
  // Hide repeated question blocks, retaining the full answer and changed clozes.
  const selector="p,li,h1,h2,h3,h4,h5,h6,pre,table,div";
  const signature=node=>node.innerHTML.trim().replace(/\s+/g," ");
  const answers=new Set([...back.querySelectorAll(selector)].map(signature).filter(Boolean));
  for(const node of front.querySelectorAll(selector)){
    if(answers.has(signature(node)))node.hidden=true;
  }
  const images=new Set([...back.querySelectorAll("img")].map(n=>n.outerHTML));
  for(const node of front.querySelectorAll("img")){
    if(images.has(node.outerHTML))node.hidden=true;
  }
}

// Scheduling snapshots and manual/rescheduling Anki entries are not recall attempts.
function reviewObservation(event){
  return (event.kind==="answer" || event.kind==="historical_review" && [0,1,2].includes(event.review_type)) &&
    [1,2,3,4].includes(event.rating) && Number.isFinite(event.review_time_ms);
}
// Events are counted once by id, so a report built by a full scan can be kept current
// with `add` (answers saved later the same study day) and `remove` (undone answers).
// weekCards maps week -> card id -> attempt count; `.has(id)` and `.size` read as a set.
function reviewAnalytics(now,days,timing){
  const cards=new Map(), daily=new Map(), weekCards=new Map(), ids=new Set(), today=dayNumber(now,timing), start=today-days+1;
  let limit=now;
  const apply=(event,sign)=>{
    const day=dayNumber(event.review_time_ms,timing),week=Math.floor((today-day)/7);
    if(!weekCards.has(week))weekCards.set(week,new Map());
    const weekly=weekCards.get(week),count=(weekly.get(event.card_id)||0)+sign;
    if(count>0)weekly.set(event.card_id,count);else weekly.delete(event.card_id);
    if(!weekly.size)weekCards.delete(week);
    for(const [map,key] of [[cards,event.card_id],[daily,day]]){
      let m=map.get(key);if(!m){m={attempts:0,again:0,hard:0,correct:0,correctDuration:0,duration:0,recallAttempts:0,recalled:0};map.set(key,m);}
      const duration=Math.max(0,Number(event.duration_ms)||0);
      m.attempts+=sign;m.again+=event.rating===1?sign:0;m.hard+=event.rating===2?sign:0;m.duration+=sign*duration;
      if(event.rating>1){m.correct+=sign;m.correctDuration+=sign*Math.min(duration,AUDIT.durationCap);}
      if(event.kind==="historical_review"?event.review_type===1:event.was_review===true&&event.early!==true){m.recallAttempts+=sign;m.recalled+=event.rating>1?sign:0;}
      if(m.attempts<=0)map.delete(key);
    }
  };
  const visit=event=>{
    if(!reviewObservation(event)||event.review_time_ms>limit||event.review_time_ms<now-(days+2)*86400000)return;
    const day=dayNumber(event.review_time_ms,timing);
    if(day<start||day>today||ids.has(event.id))return;
    ids.add(event.id);apply(event,1);
  };
  return {cards,daily,weekCards,visit,
    add(event,at=Date.now()){limit=Math.max(limit,at);visit(event);},
    remove(event){if(ids.delete(event.id))apply(event,-1);}};
}

// Thresholds for reviewAudit. Answer times above durationCap count as the cap, so a
// card left open on screen does not look slow. Lapse and stability limits use the
// card's current FSRS state; the other signals use the analytics period.
const AUDIT={durationCap:60000,forgotten:4,leechLapses:8,leechStability:21,stuckReps:10,stuckStability:14,
  recallAttempts:5,recallShortfall:0.15,slowSamples:3,slowMinimum:15000,slowFactor:2.5,hardAttempts:5,hardShare:0.4};
const AUDIT_REASONS={
  forgotten:{label:"Forgotten often",description:`${AUDIT.forgotten}+ Again answers in the period`,
    advice:"Check that the question has one clear answer. Add context, an example, or a mnemonic, or split it into smaller cards."},
  leech:{label:"Leech",description:`${AUDIT.leechLapses}+ lifetime lapses and still under ${AUDIT.leechStability} days of stability`,
    advice:"Repeated reviews have not worked. Rewrite the card from scratch, connect it to something you know, or suspend it if it is not worth learning."},
  stuck:{label:"Not sticking",description:`${AUDIT.stuckReps}+ reviews and still under ${AUDIT.stuckStability} days of stability`,
    advice:"Memory is not growing between reviews. Make the card simpler or more specific, or add a cue that separates it from similar cards."},
  underRecall:{label:"Below target recall",description:`Review recall at least ${Math.round(AUDIT.recallShortfall*100)} points below desired retention`,
    advice:"FSRS expects you to remember this more often than you do. The question may be ambiguous, or confused with a similar card."},
  slow:{label:"Slow to answer",description:`Correct answers take ${AUDIT.slowFactor}× longer than usual for its source (at least ${AUDIT.slowMinimum/1000}s)`,
    advice:"The card probably asks for several facts or a list. Split it into one card per fact, or ask for a smaller part."},
  oftenHard:{label:"Often Hard",description:`At least ${Math.round(AUDIT.hardShare*100)}% Hard answers in the period`,
    advice:"Recall is borderline. Add a cue, simplify the answer, or split the card."},
  duplicate:{label:"Duplicate question",description:"Another note's card shows the same question with a different answer",
    advice:"The question alone cannot tell you which answer is wanted. Add context that tells the cards apart, or merge them into one card."}
};
function auditText(html){return String(html||"").replace(/<[^>]*>/g," ").replace(/&nbsp;/g," ").replace(/\s+/g," ").trim().toLocaleLowerCase();}
// Card id -> reason keys (in AUDIT_REASONS order) for cards that cost review time
// without building memory. `retention(card)` gives the card's desired retention.
// Duplicate questions are found only among cards with rendered `frontText`.
function reviewAudit(cards,report,states,retention){
  const found=new Map(),add=(id,key)=>{const reasons=found.get(id);if(reasons)reasons.add(key);else found.set(id,new Set([key]));};
  const source=card=>card.source_id||card.group||card.anki_notetype||"Other";
  const speed=m=>m?.correct>=AUDIT.slowSamples?m.correctDuration/m.correct:null;
  // "Slow" is relative to the typical correct-answer time for the same source.
  const speeds=new Map();
  for(const card of cards){const v=speed(report?.cards.get(card.id));if(v!==null&&!card.retired){const list=speeds.get(source(card));if(list)list.push(v);else speeds.set(source(card),[v]);}}
  const medians=new Map([...speeds].map(([key,list])=>{list.sort((a,b)=>a-b);return [key,list[Math.floor(list.length/2)]];}));
  const questions=new Map();
  for(const card of cards){
    if(card.retired)continue;
    const m=report?.cards.get(card.id),s=states.get(card.id)?.state;
    if(m?.again>=AUDIT.forgotten)add(card.id,"forgotten");
    if(s&&(s.state===State.Review||s.state===State.Relearning)&&Number.isFinite(s.stability)){
      if(s.lapses>=AUDIT.leechLapses&&s.stability<AUDIT.leechStability)add(card.id,"leech");
      else if(s.reps>=AUDIT.stuckReps&&s.stability<AUDIT.stuckStability)add(card.id,"stuck");
    }
    if(m?.recallAttempts>=AUDIT.recallAttempts){const target=retention(card);if(Number.isFinite(target)&&m.recalled/m.recallAttempts<target-AUDIT.recallShortfall)add(card.id,"underRecall");}
    const v=speed(m);if(v!==null&&v>=Math.max(AUDIT.slowMinimum,AUDIT.slowFactor*medians.get(source(card))))add(card.id,"slow");
    if(m?.attempts>=AUDIT.hardAttempts&&m.hard/m.attempts>=AUDIT.hardShare)add(card.id,"oftenHard");
    const question=card.frontText&&auditText(card.frontText);
    if(question){const list=questions.get(question);if(list)list.push(card);else questions.set(question,[card]);}
  }
  for(const list of questions.values())
    if(list.length>1&&new Set(list.map(c=>c.note_id||c.note_uid)).size>1&&new Set(list.map(c=>auditText(c.backText))).size>1)
      for(const card of list)add(card.id,"duplicate");
  const order=Object.keys(AUDIT_REASONS);
  return new Map([...found].map(([id,reasons])=>[id,order.filter(key=>reasons.has(key))]));
}
