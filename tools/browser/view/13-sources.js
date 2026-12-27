import { US_STATES } from "../us-states.js";
import { canonical, configuredCards, indexRows, parseCSV } from "../browser-core.js";
import { fieldsFromNote, preparePresidents, prepareTaxonomy, renderV2, resolveImageEmbeds, templateScriptParts } from "../browser-v2.js";
import { CONFIGURATION_FILES, composeStudyDocuments, readCatalogPartitions, sourceBlocks, studyFilterNeedsMetadata } from "../browser-study.js";
import { answerIsEmpty } from "../browser-card-browser.js";
import { blockMetadata, metadataFilters, noteBody, sourceNoteUid, sourceTagList, templateFields } from "../browser-sources.js";

export function install(ctx) {
    const {api, dataRoot, root, cache, candidateSources, counters, dirty, measure, store} = ctx;
    Object.assign(ctx, {json, cachedConfiguration, runtimeConfiguration, noteAt, resolveSource, readSources});

    async function json(path) {const text=await store.read(path);if(text===null)throw Error(`Missing SRS file: ${path}`);return JSON.parse(text);}
    async function cachedConfiguration(){if(!ctx.runtimeCache||ctx.runtimeDirty){ctx.runtimeCache=await measure("Configuration",runtimeConfiguration);ctx.runtimeDirty=false;}return ctx.runtimeCache;}
    async function runtimeConfiguration(){
      if(await store.read(`${dataRoot}/catalog.pending.json`)!==null)throw Error("Catalog update in progress; reopen this view to recover it.");
      if(await store.read(`${root}/config/sources.json`)===null)
        throw Error(`Missing SRS configuration in ${root}/config/. Copy the config/*.example.json files (see README), or import from Anki with migration/migrate.py migrate`);
      if(await store.read(`${root}/config/profiles.json`)===null&&await store.read(`${dataRoot}/profiles.json`)!==null)
        throw Error("Scheduling profiles are still in data/profiles.json. Split them once from tools/: uv run python srs.py split-profiles");
      const parts={};
      await Promise.all(Object.entries(CONFIGURATION_FILES).map(async([key,path])=>{parts[key]=await json(`${root}/${path}`);}));
      return {study:composeStudyDocuments(parts),templates:parts.cards,parts};
    }
    async function noteAt(file) {
      let stored=cache.get(file.path);
      if(!stored || !file.stat || stored.mtime!==file.stat.mtime || stored.size!==file.stat.size || dirty.has(file.path)) {
        counters.sourceReads++;
        const text=await api.vault.read(file);
        if(file.path.endsWith(".csv")) stored={rows:indexRows(parseCSV(text))};
        else {
          // Obsidian owns YAML parsing on both supported platforms.
          const metadata=api.metadataCache.getFileCache(file)?.frontmatter || {};
          stored={metadata,body:noteBody(text),text};
        }
        Object.assign(stored,{mtime:file.stat?.mtime,size:file.stat?.size});cache.set(file.path,stored);dirty.delete(file.path);
      }
      return stored;
    }
    async function resolveSource(card,metadataOnly=false) {
      if(!card.template)throw Error("No template in config/cards.json for this card");
      if(!card.template.enabled)throw Error("Template disabled in config/cards.json");
      if(!card.source)throw Error("Unresolved vault source");
      if(card.source.error)throw Error(card.source.error);
      let path=card.source.path;
      if(!path && card.source.candidates) {
        const key=canonical(card.source.candidates);
        if(!candidateSources.has(key)) {
          const identities=new Map();
          for(const file of api.vault.getFiles().filter(f=>card.source.candidates.some(p=>f.path===p||f.path.startsWith(p+"/")))) {
            const note=await noteAt(file);
            const uids=note.rows ? note.rows.keys() : [sourceNoteUid(note.metadata)];
            for(const uid of uids) {
              if(!identities.has(uid))identities.set(uid,[]);
              identities.get(uid).push(file.path);
            }
          }
          candidateSources.set(key,identities);
        }
        const matches=candidateSources.get(key).get(card.note_uid)||[];
        if(matches.length!==1)throw Error(matches.length?"Duplicate vault source identity":"Unresolved vault source");
        path=matches[0];
      }
      const file=api.vault.getAbstractFileByPath(path);
      if(!file)throw Error(`Missing vault source: ${path}`);
      // Membership needs raw properties/tags, never rendered fields or taxonomy preparation.
      const cachedMetadata=metadataOnly&&card.source.kind!=="block"&&!path.endsWith(".csv")?api.metadataCache.getFileCache(file)?.frontmatter:null;
      const data=cachedMetadata?{metadata:cachedMetadata}:await noteAt(file);
      let metadata=data.rows?data.rows.get(card.note_uid):data.metadata;
      if(card.source.prepare==="prepare_taxonomy_notes") {
        if(!ctx.taxonomy) {
          const notes=[];
          for(const f of api.vault.getFiles().filter(f=>f.path.startsWith("wiki/life/")&&f.path.endsWith(".md"))) {
            const parsed=await noteAt(f);
            if(Object.keys(parsed.metadata).length)notes.push({path:f.path,filename:f.basename||f.path.split("/").at(-1).replace(/\.md$/,""),metadata:parsed.metadata});
          }
          ctx.taxonomy=prepareTaxonomy(notes);
        }
        metadata=ctx.taxonomy.get(path)||metadata;
      }
      if(card.source.prepare==="prepare_president_notes") {
        if(!ctx.presidents){
          const notes=[];
          for(const f of api.vault.getFiles().filter(f=>f.path.startsWith("wiki/people/us-presidents/")&&f.path.endsWith(".md"))){
            const parsed=await noteAt(f);
            notes.push({path:f.path,filename:f.basename||f.path.split("/").at(-1).replace(/\.md$/,""),metadata:parsed.metadata});
          }
          ctx.presidents=preparePresidents(notes);
        }
        metadata=ctx.presidents.get(path)||metadata;
      }
      if(card.source.kind==="block") {
        const matches=(data.blocks??=sourceBlocks(data.text)).filter(block=>block.identity===card.note_uid);
        if(matches.length!==1)throw Error(matches.length?"Duplicate block identity":"Missing Markdown block identity");
        metadata=blockMetadata(metadata,matches[0]);
      }
      if(!metadata)throw Error(`Missing source identity: ${card.note_uid}`);
      if(card.source.kind!=="block" && !data.rows && (metadata.anki_note_id || metadata.srs_note_id || metadata.srs_uid)) {
        if(sourceNoteUid(metadata)!==card.note_uid)throw Error("Source identity changed");
      }
      const note={metadata,body:data.body,filename:file.basename||file.path.split("/").at(-1).replace(/\.md$/,""),path,lookups:{us_states:US_STATES}};
      card.properties=metadata;
      card.source_tags=sourceTagList(metadata.tags);
      if(metadataOnly)return {...card,source:{...card.source,path},validation:"unchecked"};
      const fields=fieldsFromNote(card,note);
      const special=templateFields(card,fields,metadata,ctx.manifest);
      const images=text=>resolveImageEmbeds(text,path,
        (target,source)=>api.metadataCache.getFirstLinkpathDest(target,source),
        file=>api.vault.getResourcePath(file));
      const frontText=images(renderV2(card.template.front,special,card.cloze??1,false,ctx.config));
      const backText=images(renderV2(card.template.back,{...special,FrontSide:frontText},card.cloze??1,true,ctx.config));
      templateScriptParts(frontText,ctx.config.allow_javascript);templateScriptParts(backText,ctx.config.allow_javascript);
      if(!frontText.trim())throw Error("Template produced an empty question");
      if(answerIsEmpty(backText,frontText))throw Error("Template produced an empty answer");
      return {...card,source:{...card.source,path},fields,frontText,backText};
    }
    async function readSources() {
      if(ctx.resolvedCards && ctx.resolvedConfig===ctx.configKey && ctx.resolvedGeneration===ctx.sourceGeneration)return ctx.resolvedCards;
      const generation=ctx.sourceGeneration;

      const result=[];
      const filters=metadataFilters(ctx.configuration);
      const prepared=configuredCards(ctx.cards,ctx.config).map(configured=>{
        const rule=ctx.configuration.source_rules[configured.group];
        const card=rule && configured.source ? {...configured,source:{...configured.source,fields:rule.fields,prepare:rule.prepare||null}}:configured;
        return {card,needsMetadata:!card.retired&&filters.some(filter=>studyFilterNeedsMetadata(card,filter,ctx.manifest))};
      });
      // Fetch each directly located text source once, with bounded concurrency.
      // Resolution below still reports source errors on the individual card.
      const files=new Map();
      for(const {card,needsMetadata} of prepared)if(needsMetadata&&!ctx.metadataCache.has(card.id)&&card.source?.path){
        const file=api.vault.getAbstractFileByPath(card.source.path);
        if(file&&(card.source.kind==="block"||file.path.endsWith(".csv")||!api.metadataCache.getFileCache(file)?.frontmatter))files.set(file.path,file);
      }
      await readCatalogPartitions([...files.values()],async file=>{try{await noteAt(file);}catch{}return [];});
      for(const {card,needsMetadata} of prepared){
        try {
          if(needsMetadata){if(!ctx.metadataCache.has(card.id))ctx.metadataCache.set(card.id,await resolveSource({...card},true));result.push(ctx.metadataCache.get(card.id));}
          else result.push({...card,validation:"unchecked"});
        }
        catch(e) {result.push({...card,content_error:e.message});}
      }
      ctx.resolvedCards=result;ctx.resolvedConfig=ctx.configKey;ctx.resolvedGeneration=generation;
      return result;
    }
}
