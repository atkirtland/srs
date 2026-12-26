// Dataview entry point: `await dv.view("srs", {root: "srs"})` runs this file and loads
// view.css. The reviewer itself is ES modules in tools/browser/ (start: reviewer.js);
// edits to them take effect after reloading Obsidian, which caches loaded modules.
const root = input?.root || "ankobs-srs";
const { run } = await import(dv.app.vault.adapter.getResourcePath(`${root}/tools/browser/reviewer.js`));
run(dv, input);
