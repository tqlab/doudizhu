// Instrument only the trusted original revision, which did not expose its AI.
const { execFileSync } = require('node:child_process');
const source = execFileSync('git', ['show', 'c2555d8:game.js'], { encoding: 'utf8' });
const legacy = { exports: {} };
new Function('module', source.replace('module.exports = {',
  'module.exports = { decide:(s,i,b)=>{game=s;return chooseAIPlay(i,b)},'))(legacy);
module.exports = legacy.exports;
