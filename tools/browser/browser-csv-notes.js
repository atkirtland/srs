// Notes kept as CSV rows: where each row sits in its file, writing one row back, adding
// one, and finding rows a new note may duplicate. Edits touch only the row they change,
// so the rest of the file (quoting, line endings, row order) stays byte-for-byte the same.
// The view (view/47-note-form.js) does the vault I/O around these.

// Columns that hold a row's identity. Forms show them but never edit them.
import { parseCSV } from "./browser-core.js";
import { cardSnippet } from "./browser-card-browser.js";

const CSV_IDENTITY_COLUMNS=["anki_note_id","srs_note_id","srs_uid"];

// A row's note_uid, as indexRows computes it, or null for a row without an identity.
export function csvRowUid(row){
  const nid=String(row.anki_note_id||"").trim();
  if(nid)return `anki:${/^[0-9]+$/.test(nid)?BigInt(nid):nid}`;
  const local=String(row.srs_note_id||row.srs_uid||"").trim().toLowerCase();
  return local?`local:${local}`:null;
}

// One field or row as CSV text. Fields are quoted only when they must be.
export function csvField(value){const text=String(value??"");return /[",\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;}
export function csvLine(columns,row){return columns.map(column=>csvField(row[column])).join(",");}

// The file's header and rows, each row with its [start,end) span in `text` (line ending
// excluded). Blank lines are skipped, as parseCSV skips them; malformed files throw.
export function csvLayout(text){
  parseCSV(text);
  const bom=text.startsWith("\uFEFF")?"\uFEFF":"",eol=/\r\n/.test(text)||!/\n/.test(text)?"\r\n":"\n";
  const records=[];let start=bom.length,values=[],field="",quoted=false;
  for(let i=start;i<=text.length;i++){
    const ch=text[i];
    if(quoted){if(ch==='"'){if(text[i+1]==='"'){field+='"';i++;}else quoted=false;}else field+=ch;continue;}
    if(ch==='"')quoted=true;
    else if(ch===",")values.push(field),field="";
    else if(ch==="\n"||ch==="\r"||i===text.length){
      values.push(field);field="";const end=i;
      if(ch==="\r"&&text[i+1]==="\n")i++;
      if(!(values.length===1&&values[0]===""))records.push({values,start,end});
      values=[];start=i+1;
    }
    else field+=ch;
  }
  const columns=records.shift().values;
  return {bom,eol,columns,rows:records.map(({values,start,end})=>({start,end,row:Object.fromEntries(columns.map((column,j)=>[column,values[j]]))}))};
}

// The file with `values` (column → text) added as a new last row. A file without an
// srs_note_id column gains one, which rewrites every row once (as refresh would).
export function csvAddRow(text,values){
  const layout=csvLayout(text);
  const extra=Object.keys(values).filter(column=>!layout.columns.includes(column));
  if(extra.some(column=>column!=="srs_note_id"))throw Error(`Unknown CSV columns: ${extra.join(", ")}`);
  if(extra.length){
    const columns=[...layout.columns,"srs_note_id"];
    return layout.bom+[columns.map(csvField).join(","),...layout.rows.map(r=>csvLine(columns,r.row)),csvLine(columns,values)].join(layout.eol)+layout.eol;
  }
  const body=text.length>layout.bom.length&&!/[\r\n]$/.test(text)?text+layout.eol:text;
  return body+csvLine(layout.columns,values)+layout.eol;
}

// The file with the row whose identity is `uid` changed to `values` (column → text;
// columns left out keep their text). Identity columns can't change.
export function csvReplaceRow(text,uid,values){
  const layout=csvLayout(text),matches=layout.rows.filter(r=>csvRowUid(r.row)===uid);
  if(matches.length!==1)throw Error(matches.length?`Duplicate source identity ${uid}`:`Row ${uid} is no longer in this file`);
  const [{row,start,end}]=matches;
  for(const [column,value] of Object.entries(values)){
    if(!layout.columns.includes(column))throw Error(`Unknown CSV column: ${column}`);
    if(CSV_IDENTITY_COLUMNS.includes(column)&&String(value)!==String(row[column]??""))throw Error(`${column} can't be edited`);
  }
  return text.slice(0,start)+csvLine(layout.columns,{...row,...values})+text.slice(end);
}

// The form for a CSV source: one entry per column, labelled with the note fields it
// feeds. A column is required when a required field reads it.
export function csvFormFields(columns,rule){
  return columns.map(column=>{
    const fields=(rule?.fields||[]).filter(field=>field.source===column);
    const names=[...new Set(fields.map(field=>field.anki??field.name).filter(name=>name&&name!==column))];
    return {column,label:names.length?`${column} (${names.join(", ")})`:column,
      required:fields.some(field=>field.required),identity:CSV_IDENTITY_COLUMNS.includes(column)};
  });
}
// The labels of required columns left blank.
export function csvMissingFields(fields,values){return fields.filter(f=>f.required&&!f.identity&&!String(values[f.column]??"").trim()).map(f=>f.label);}

// The columns that identify a note for duplicate checks: the rule's `duplicate_fields`,
// else the column its first required field reads (e.g. the word in a vocabulary list).
export function csvDuplicateColumns(rule){
  if(Array.isArray(rule?.duplicate_fields)&&rule.duplicate_fields.length)return rule.duplicate_fields;
  const fields=(rule?.fields||[]).filter(field=>typeof field.source==="string"&&!field.source.startsWith("$"));
  const field=fields.find(f=>f.required)||fields[0];
  return field?[field.source]:[];
}
// Text compared for duplicates: tags and entities dropped, spacing collapsed, case folded.
export function csvKeyText(value){
  return String(value??"").replace(/<[^>]*>/g," ").replace(/&nbsp;/g," ").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,"&")
    .normalize("NFC").replace(/\s+/g," ").trim().toLocaleLowerCase();
}
// Rows in `files` ([{path,rows}], rows as [uid,row] pairs) whose `columns` all match
// `values`. Files without every column are skipped; `exclude` ({path,uid}) is the row
// being edited. Returns [{path,uid,row}].
export function csvDuplicates(values,columns,files,exclude=null){
  const key=columns.map(column=>csvKeyText(values[column]));
  if(!columns.length||key.some(part=>!part))return [];
  const found=[];
  for(const {path,rows} of files)for(const [uid,row] of rows){
    if(exclude&&exclude.path===path&&exclude.uid===uid)continue;
    if(columns.every((column,i)=>Object.hasOwn(row,column)&&csvKeyText(row[column])===key[i]))found.push({path,uid,row});
  }
  return found;
}
// One line describing a row: its first few non-empty, non-identity columns.
export function csvRowSummary(row,max=3){
  return Object.entries(row).filter(([column,value])=>!CSV_IDENTITY_COLUMNS.includes(column)&&column!=="tags"&&csvKeyText(value)).slice(0,max).map(([,value])=>cardSnippet(value,"",60)).join(" · ");
}
