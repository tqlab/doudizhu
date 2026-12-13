// Run separately from strategy.test.js because this check needs Git history.
const assert = require('node:assert/strict');
const current = require('../game');
const control = require('./control');

let seed = 1;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const deck = control.createDeck();
const wild = deck.find(card => card.wild);
const natural = deck.filter(card => !card.wild);
const modes = [{}, {forHint: true}, {varyWings: true, preferLoose: true}];
const hands = Array.from({length: 1000}, (_, i) =>
  [wild, ...control.shuffle(natural, random).slice(0, 1 + i % 20)]);
for (const hand of hands) {
  for (const mode of modes) {
    // The historical rules only allowed bare triples as the final hand.
    const legacy = current.generateCandidates(hand, mode).filter(({combo}) =>
      combo.type !== 'triplePair' && combo.type !== 'fourTwoPairs' &&
      (combo.type !== 'triple' || hand.length === 3));
    assert.deepEqual(legacy, control.generateCandidates(hand, mode));
  }
}
console.log('3000 legacy candidate lists matched, including card IDs, wild ranks and order.');
for (const [name, engine] of [['control', control], ['current', current]]) {
  const start = performance.now();
  for (const hand of hands) {
    for (const mode of modes) engine.generateCandidates(hand, mode);
  }
  console.log(name, Math.round(performance.now() - start), 'ms');
}
