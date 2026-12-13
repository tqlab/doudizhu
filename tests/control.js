// Freeze both the rules and policy of the pre-tuning control.
const { execFileSync } = require('node:child_process');
function read(name, strategy) {
  const source = execFileSync('git', ['show', '17025ba:' + name], { encoding: 'utf8' });
  const mod = { exports: {} };
  new Function('module', 'require', source)(mod, id => {
    if (id !== './strategy') throw Error(id);
    return strategy;
  });
  return mod.exports;
}
module.exports = read('game.js', read('strategy.js'));
