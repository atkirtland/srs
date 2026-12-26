// Desktop verification only: runs the reviewer's library modules under Node.
const fs = require('node:fs');
const SRS = require('./index.js');
const input = JSON.parse(fs.readFileSync(0,'utf8'));
const transitions = (input.transitions || []).map(t=>{
  try {return {id:t.id,state:SRS.nextStateV2(t.card,t.state,t.options,input.manifest,t.now,t.rating)};}
  catch(e) {return {id:t.id,error:e.message};}
});
process.stdout.write(JSON.stringify({transitions}));
