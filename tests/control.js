// Freeze both the rules and policy of the pre-tuning control.
const { execFileSync } = require('node:child_process');
function read(revision, name, strategy) {
  const source = execFileSync('git', ['show', revision + ':' + name], { encoding: 'utf8' });
  const mod = { exports: {} };
  new Function('module', 'require', source)(mod, id => {
    if (id !== './strategy') throw Error(id);
    return strategy;
  });
  return mod.exports;
}
function load(revision) {
  return read(revision, 'game.js', read(revision, 'strategy.js'));
}
module.exports = load('17025ba');
module.exports.landlordControl = () => load('63bf51e');
module.exports.memoryControl = () => load('ff332c7');
module.exports.wildControl = () => load('3aa7146');
module.exports.beforeAudit = () => load('db485e0');
