import { canonical, configuredCards, withStoreLock } from "./browser-core.js";
import { composeStudyDocuments, CONFIGURATION_FILES, validateStudyFilter } from "./browser-study.js";
import { filterToQuery, parseQuery, queryToFilter } from "./browser-query.js";
import { templateFields } from "./browser-sources.js";
import { renderV2 } from "./browser-v2.js";

// Publish dependencies before their consumers on creation, in reverse on removal.
// Check each file again inside Vault.process, including during rollback.
export async function saveDocuments(ctx, next) {
  composeStudyDocuments(next);
  configuredCards([],next.cards);
  const before=ctx.configFiles, vault=ctx.api.vault;
  const removingSource=Object.keys(before.sources.rules).some(id=>!Object.hasOwn(next.sources.rules,id));
  const removingProfile=Object.keys(before.profiles.profiles).some(id=>!Object.hasOwn(next.profiles.profiles,id));
  const order=[...(removingProfile?[]:["weights","profiles"]),...(removingSource?["sources","cards"]:["cards","sources"]),
    "assignments","decks",...(removingProfile?["profiles","weights"]:[])];
  const changed=order.filter(k=>canonical(before[k])!==canonical(next[k]));
  const stale="Configuration changed. Discard changes and reload the reviewer.";
  async function write(key,from,to){
    const path=ctx.root+"/"+CONFIGURATION_FILES[key],file=vault.getAbstractFileByPath(path);
    const update=text=>{
      if(canonical(JSON.parse(text))!==canonical(from[key]))throw Error(stale);
      return JSON.stringify(to[key],null,2)+"\n";
    };
    if(vault.process)await vault.process(file,update);
    else await vault.modify(file,update(await vault.read(file)));
  }
  await withStoreLock(ctx.identity,async()=>{
    if(canonical((await ctx.runtimeConfiguration()).parts)!==canonical(before))throw Error(stale);
    const done=[];
    try{
      for(const key of changed){await write(key,before,next);done.push(key);}
    }catch(error){
      for(const key of done.reverse()){
        try{await write(key,next,before);}
        catch(e){throw Error(error.message+" Could not restore "+CONFIGURATION_FILES[key]+": "+e.message);}
      }
      throw error;
    }
  });
  ctx.runtimeDirty=true;
  ctx.markChanged(changed.map(k=>ctx.root+"/"+CONFIGURATION_FILES[k]));
  ctx.resetQueues();
}

export function editor(ctx,title){
  ctx.managerDirty=true;
  const home=ctx.homepage;
  home.empty();
  home.createEl("h2",{text:title});
  const form=home.createDiv({cls:"srs-card-editor"});
  const actions=home.createDiv({cls:"srs-source-actions"});
  const error=home.createEl("p",{cls:"srs-error",attr:{role:"alert"}});
  const discard=actions.createEl("button",{text:"Discard changes"});
  discard.onclick=()=>{if(!ctx.busy){ctx.managerDirty=false;ctx.guardedDraw();}};
  function save(label,edit,message,confirmText){
    actions.createEl("button",{text:label,cls:confirmText?"mod-warning":"mod-cta"}).onclick=async()=>{
      if(ctx.busy||confirmText&&!globalThis.confirm(confirmText))return;
      ctx.busy=true;
      try{
        const next=structuredClone(ctx.configFiles);
        edit(next);
        await saveDocuments(ctx,next);
        ctx.managerDirty=false;
        await ctx.draw();
        ctx.notice.textContent=message;
      }catch(e){error.textContent=e.message;ctx.message(e);}
      finally{ctx.busy=false;}
    };
  }
  return {form,save};
}

export function field(parent,label,value="",type="text"){
  const wrap=parent.createEl("label",{text:label});
  const select=Array.isArray(type);
  const input=wrap.createEl(select?"select":type==="textarea"?"textarea":"input",{attr:{"aria-label":label}});
  if(select)for(const [id,text] of type)input.createEl("option",{text}).value=id;
  else if(type!=="textarea")input.type=type;
  if(type==="checkbox")input.checked=!!value;
  else input.value=value??"";
  return input;
}
export function profileChoices(ctx){
  return Object.entries(ctx.configuration.profiles).map(([id,p])=>[id,p.name||id]);
}
function condition(parent,label,original){
  let text;
  try{text=filterToQuery(original||{})||"-*";}catch{text=JSON.stringify(original);}
  const input=field(parent,label,text);
  return ()=>{
    const raw=input.value.trim();
    if(raw===text)return original;
    if(!raw)throw Error(label+" needs a query. Use * for all.");
    const filter=raw.startsWith("{")?JSON.parse(raw):queryToFilter(parseQuery(raw));
    validateStudyFilter(filter);
    return filter;
  };
}
function rows(parent,title,items,render,sortable=false){
  const list=parent.createDiv(),rows=[];
  function add(item){
    const box=list.createDiv({cls:"srs-profile"});
    const row={box,read:render(box,item)};
    rows.push(row);
    if(sortable)box.createEl("button",{text:"Move up"}).onclick=()=>{
      const i=rows.indexOf(row);
      if(i<1)return;
      list.insertBefore(box,rows[i-1].box);
      rows.splice(i,1);rows.splice(i-1,0,row);
    };
    box.createEl("button",{text:"Remove "+title}).onclick=()=>{rows.splice(rows.indexOf(row),1);box.remove();};
  }
  items.forEach(add);
  parent.createEl("button",{text:"Add "+title}).onclick=()=>add();
  return ()=>rows.map(r=>r.read());
}
export function assignments(ctx){
  const {form,save}=editor(ctx,"Profile assignment rules");
  form.createEl("p",{text:"First match wins. Card overrides take priority. Use * for all cards, or a query such as group:markdown-blocks tag:personal."});
  const read=rows(form,"assignment",ctx.configFiles.assignments.rules,(box,rule)=>{
    const profile=field(box,"Assigned profile",rule?.profile??ctx.configuration.default_profile,profileChoices(ctx));
    const filter=condition(box,"Match cards",rule?.filter??{});
    return ()=>({...rule,profile:profile.value,filter:filter()});
  },true);
  save("Save assignments",next=>{next.assignments.rules=read();},"Profile assignments saved.");
}

const transforms="text markdown_body capitalize functional_group_name ph_front ph_units title_or_filename first_alias chinese_alias wikilink_label comma_separated_labels image image_list optional_image sound country_flags chemical_structure markdown_link_list indian_union_territory us_state_name classical_back".split(" ").map(k=>[k,k]);
function required(input,label){
  const value=input.value.trim();
  if(!value)throw Error("Invalid or missing "+label);
  return value;
}
function unique(items,key,label){
  if(!items.length||new Set(items.map(x=>x[key])).size!==items.length)throw Error("Provide at least one "+label+" and use unique names.");
}
const csv=input=>input.value.split(",").map(x=>x.trim()).filter(Boolean);
function optional(obj,key,value){
  if(value==null||value===""||Array.isArray(value)&&!value.length)delete obj[key];
  else obj[key]=value;
}
export function sourceEditor(ctx,id){
  const {form,save}=editor(ctx,id?"Edit source and templates":"New source and templates");
  ctx.content.scrollTop=0;
  const {sources,cards}=ctx.configFiles;
  const rule=id?sources.rules[id]:{},group=id?cards.groups[id]:null,settings=id?cards.rules[id]:null;
  const key=field(form,"Source ID",id);
  key.placeholder="personal-notes";
  key.disabled=!!id;
  const kind=field(form,"Read from",rule.kind||"notes",[["notes","Markdown properties or CSV rows"],["block","Markdown blocks"]]);
  const paths=field(form,"Vault paths, one per line",rule.sources?.join("\n"),"textarea");
  fieldHint(form,"Use vault-relative folders, Markdown files or individual CSV files. Blocks use $front and $back. Markdown notes need srs_note_id or an Anki ID.");
  fieldHint(form,"Create your own Markdown notes, Markdown blocks, or CSV files at the paths you enter. For CSV files, include a header row with the column names used in the field mappings below.");
  const recursive=field(form,"Include subfolders",rule.recursive,"checkbox");
  const profile=field(form,"Initial profile",settings?.profile??ctx.configuration.default_profile,profileChoices(ctx));
  const more=form.createEl("details");
  more.createEl("summary",{text:"Source conditions and duplicate checks"});
  const filter=condition(more,"Source query",rule.filter);
  const prop=field(more,"Required property",rule.required_property);
  const lists=["required_any_property","filenames","duplicate_fields"].map((k,i)=>[k,field(more,["Any of these properties","Filenames without extension","CSV duplicate columns"][i]+" (comma-separated)",rule[k]?.join(", "))]);
  const prep=field(more,"Preparation",rule.prepare,[["","None"],["prepare_taxonomy_notes","Taxonomy"],["prepare_president_notes","Presidents"]]);
  form.createEl("h3",{text:"Field mappings"});
  const defaults=[{name:"Front",source:"front",required:true},{name:"Back",source:"back",required:true}];
  const initial=[];
  const fields=rows(form,"field",rule.fields??defaults,(box,f={})=>{
    const name=field(box,"Field name",f.name),source=field(box,"Property, column or block field",f.source);
    initial.push(source);
    const transform=field(box,"Transform",f.transform??"text",transforms);
    const must=field(box,"Required",f.required,"checkbox");
    const missing=field(box,"Missing source",f.missing_source,[["","Default"],["blank","Blank"],["omit","Omit"]]);
    return ()=>{
      const result={...f,name:required(name,"field name"),source:required(source,"source column"),transform:transform.value};
      if(must.checked||"required" in f)result.required=must.checked;
      if(missing.value||"missing_source" in f)result.missing_source=missing.value||null;
      return result;
    };
  });
  if(!id)kind.onchange=()=>defaults.forEach((f,i)=>{
    const input=initial[i];
    if([f.source,"$"+f.source].includes(input.value))input.value=(kind.value==="block"?"$":"")+f.source;
  });
  form.createEl("h3",{text:"Card templates"});
  fieldHint(form,"Use {{Field}} on either side and {{FrontSide}} on the back. Conditions accept queries or filter objects. * matches everything. Keep existing keys to preserve card identity.");
  const basic={key:"basic",front:"{{Front}}",back:"{{FrontSide}}\n\n---\n\n{{Back}}",required_fields:["Front"]};
  const templates=rows(form,"template",group?.templates??[basic],(box,t={})=>{
    const key=field(box,"Template key",t.key);
    key.placeholder="basic or reverse";
    key.disabled=!!id&&!!t.key;
    const name=field(box,"Template name",t.name);
    const selected=field(box,"Generate for this source",!t.key||!settings||settings.templates.includes(t.key),"checkbox");
    const enabled=field(box,"Enabled",t.enabled!==false,"checkbox");
    const front=field(box,"Front",t.front,"textarea"),back=field(box,"Back",t.back,"textarea");
    const needed=field(box,"Required fields (comma-separated)",t.required_fields?.join(", "));
    const when=condition(box,"Generate when",t.when);
    return ()=>{
      const template={...t,key:required(key,"template key"),front:front.value,back:back.value,required_fields:csv(needed),enabled:enabled.checked};
      optional(template,"name",name.value.trim());optional(template,"when",when());
      return {template,selected:selected.checked};
    };
  });
  const saved="Source and templates saved. Sync the source to update generated cards.";
  save("Save source and templates",next=>{
    const k=required(key,"source ID");
    if(!id&&/[\/\\]/.test(k))throw Error("Use a source ID without path separators.");
    if(!id&&k in Object.prototype)throw Error("Reserved source ID");
    if(!id&&[sources.rules,cards.groups,cards.rules].some(map=>Object.hasOwn(map,k)))throw Error("Source ID already exists");
    const src={...rule,sources:paths.value.split("\n").map(p=>p.trim()).filter(Boolean),recursive:recursive.checked,fields:fields()};
    if(src.sources.some(p=>p.includes("\\")||p.split("/").some(part=>!part||part==="."||part==="..")||kind.value==="block"&&p.endsWith(".csv")))throw Error("Check vault paths. Blocks require Markdown sources.");
    unique(src.fields,"name","field");
    if(src.fields.some(f=>f.name==="__proto__"))throw Error("Reserved field name");
    optional(src,"kind",kind.value==="block"?"block":null);
    optional(src,"filter",filter());optional(src,"required_property",prop.value.trim());optional(src,"prepare",prep.value);
    for(const [k,input] of lists)optional(src,k,csv(input));
    const entries=templates(),all=entries.map(e=>e.template);
    unique(all,"key","template");
    if(id&&ctx.cards.some(c=>c.group===id&&!c.retired&&!all.some(t=>t.key===c.template_key)))throw Error("Disable generation and sync before removing a template with active cards.");
    if(!src.sources.length)throw Error("Enter at least one vault path.");
    const sample=Object.fromEntries(src.fields.map(f=>[f.name,"sample"]));
    for(const t of all){
      if(t.required_fields.some(n=>!Object.hasOwn(sample,n)))throw Error("Unknown required field in "+t.key);
      if(t.enabled){
        if(!t.front.trim()||!t.back.trim())throw Error("Fill both sides of "+t.key);
        const special=templateFields({template:t},sample,{tags:["sample"]});
        const front=renderV2(t.front,special,1,false,cards);
        renderV2(t.back,{...special,FrontSide:front},1,true,cards);
      }
    }
    next.sources.rules[k]=src;
    next.cards.groups[k]={...group,templates:all};
    const selected=entries.filter(e=>e.selected).map(e=>e.template.key);
    const previous=settings?.templates??[];
    next.cards.rules[k]={...settings,profile:profile.value,templates:[...previous.filter(k=>selected.includes(k)),...selected.filter(k=>!previous.includes(k))]};
  },saved);
  if(id)save("Delete source",next=>{
    if(ctx.cards.some(c=>c.group===id&&!c.retired))throw Error("Disable generation for all templates and sync before deleting a source with active cards.");
    delete next.sources.rules[id];delete next.cards.groups[id];delete next.cards.rules[id];
  },"Source removed. Sync all to reconcile the catalog.","Remove "+id+" and its templates? Vault notes and review history will stay in place. Check dependent deck filters.");
}
function fieldHint(form,text){form.createEl("p",{cls:"srs-muted",text});}

export function profileManager(ctx,available){
  const {homepage,configuration}=ctx;
  const choices=profileChoices(ctx);
  homepage.createEl("button",{text:"Assignment rules"}).onclick=()=>assignments(ctx);
  homepage.createEl("button",{text:"New profile"}).onclick=()=>{
    const {form,save}=editor(ctx,"New scheduling profile");
    const name=field(form,"Profile name");
    const base=field(form,"Copy settings and weights from",configuration.default_profile,choices);
    const use=field(form,"Make default",false,"checkbox");
    save("Create profile",next=>{
      const id=crypto.randomUUID();
      next.profiles.profiles[id]={...structuredClone(next.profiles.profiles[base.value]),name:required(name,"profile name")};
      next.weights.profiles[id]=structuredClone(next.weights.profiles[base.value]);
      if(use.checked)next.profiles.default_profile=id;
    },"Profile created.");
  };
  homepage.createEl("p",{text:"Changes apply to future answers. Existing due dates stay the same. Daily limits are set on decks. Fuzz is disabled and the scheduler determines the minimum interval."});
  for(const [id,p] of Object.entries(configuration.profiles)){
    const row=homepage.createEl("details",{cls:"srs-profile"});
    const isDefault=id===configuration.default_profile;
    row.createEl("summary",{text:p.name||id});
    if(isDefault)row.createEl("p",{text:"Default profile"});
    const settings=p.settings;
    const weights=row.createEl("details");weights.createEl("summary",{text:settings.weights.length+" FSRS parameters"});
    weights.createEl("pre",{text:JSON.stringify(settings.weights)});
    row.createEl("p",{text:"Train on desktop from tools/: uv run python srs.py train --profile "+id+" --apply"});
    const form=row.createDiv({cls:"srs-card-editor"});
    const input=(title,value,type)=>field(form,p.name+": "+title,value,type);
    const name=input("Name",p.name);
    const retention=input("Desired retention (0–1)",settings.desired_retention,"number");
    retention.step="any";
    const maximum=input("Maximum interval in days",settings.maximum_interval,"number");
    const learning=input("Learning steps in minutes",settings.learning_steps.join(", "));
    const relearning=input("Relearning steps in minutes",settings.relearning_steps.join(", "));
    const short=input("Allow short-term scheduling with steps",settings.short_term_with_steps,"checkbox");
    const use=input("Default profile",isDefault,"checkbox");use.disabled=isDefault;
    const remove=form.createEl("button",{text:"Delete profile",cls:"mod-warning"});
    remove.disabled=isDefault;
    const submit=form.createEl("button",{text:"Save profile",cls:"mod-cta"});
    form.createEl("button",{text:"Discard profile changes"}).onclick=()=>{ctx.managerDirty=false;ctx.guardedDraw();};
    const dirty=()=>{
      ctx.managerDirty=true;
      for(const b of homepage.querySelectorAll("button"))b.disabled=true;
      for(const i of homepage.querySelectorAll("input"))i.disabled=true;
      for(const b of form.querySelectorAll("button"))b.disabled=false;
      for(const i of form.querySelectorAll("input"))i.disabled=false;
      use.disabled=isDefault;remove.disabled=true;
      ctx.notice.textContent="Save or discard profile changes before navigating.";
    };
    for(const i of form.querySelectorAll("input"))i.oninput=dirty;
    async function apply(deleting){
      if(ctx.busy)return;
      ctx.busy=true;
      try{
        const next=structuredClone(ctx.configFiles);
        if(deleting){
          if(isDefault||configuration.profile_rules.some(r=>r.profile===id)||Object.values(configuration.source_rules).some(r=>r.profile===id)
            ||available.some(c=>c.card_settings?.profile===id||c.profile_id===id))
            throw Error("Profile in use. Check default, assignments, sources and card profiles.");
          if(!globalThis.confirm("Delete "+p.name+" and its trained weights?"))return;
          delete next.profiles.profiles[id];delete next.weights.profiles[id];
        }else{
          const profile=next.profiles.profiles[id];
          profile.name=required(name,"profile name");
          const steps=input=>input.value.trim()?input.value.split(",").map(Number):[];
          Object.assign(profile.settings,{desired_retention:Number(retention.value),maximum_interval:Number(maximum.value),
            learning_steps:steps(learning),relearning_steps:steps(relearning)});
          if(short.checked||"short_term_with_steps" in settings)profile.settings.short_term_with_steps=short.checked;
          if(use.checked)next.profiles.default_profile=id;
        }
        await saveDocuments(ctx,next);
        ctx.managerDirty=false;await ctx.draw();
        ctx.notice.textContent=deleting?"Profile deleted.":"Profile saved. Existing due dates are preserved.";
      }catch(e){ctx.message(e);}finally{ctx.busy=false;}
    }
    submit.onclick=()=>apply(false);remove.onclick=()=>apply(true);
  }
}
