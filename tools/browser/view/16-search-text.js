import { noteSearchText } from "../browser-card-browser.js";

export function install(ctx) {
    const {api, noteAt} = ctx;
    // Note text for plain-text search in Cards. Rendered card text (contentCache) is only
    // there for cards reviewed, previewed or content-checked this session, so search also
    // reads each note's own field values from a "note text" source.
    //
    // A source is {prepare(cards), text(card), covers(card)}:
    //   prepare(cards): async; loads what text() needs for these cards. Called each time
    //     Cards opens, so it must be cheap when nothing changed.
    //   text(card): the note's search text, or "" when the source has none for it.
    //   covers(card): whether text() holds all of the note's own text (false: search
    //     needs rendered content to see it all, e.g. a Markdown note's body).
    // To change how notes are searched (e.g. a cache kept across restarts), write another
    // source with these three functions and assign it to noteTextSource.

    // Raw fields: CSV rows (read through noteAt, so each file is read once and again only
    // after it changes) and Markdown frontmatter (from Obsidian's metadata cache, no read).
    // Note bodies and [!srs] blocks need the file text, so they aren't covered.
    function rawFieldTextSource(){
      const rows=new Map();
      const sourcePath=(card,extension)=>card.source?.kind!=="block"&&card.source?.path?.toLowerCase().endsWith(extension)?card.source.path:null;
      const csvPath=card=>sourcePath(card,".csv");
      return {
        async prepare(cards){
          rows.clear();
          for(const path of new Set(cards.map(csvPath).filter(Boolean))){
            const file=api.vault.getAbstractFileByPath(path);if(!file)continue;
            try{rows.set(path,(await noteAt(file)).rows);}catch{}
          }
        },
        text(card){
          const path=csvPath(card);
          if(path)return noteSearchText(rows.get(path)?.get(card.note_uid));
          const markdown=sourcePath(card,".md");
          if(markdown){
            const file=api.vault.getAbstractFileByPath(markdown);
            return noteSearchText(file&&api.metadataCache.getFileCache(file)?.frontmatter);
          }
          return "";
        },
        covers(card){const path=csvPath(card);return Boolean(path&&rows.get(path)?.has(card.note_uid));}
      };
    }
    const noteTextSource=rawFieldTextSource();Object.assign(ctx,{noteTextSource});
}
