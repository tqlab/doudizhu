const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../game');
const { position, publicView } = require('./positions');

for (const [name, hands, last, expected, seat = 1, owner = 2, known] of [
  ['bomb over partner to stop ace', [[14],[9,9,9,9,3],[4]], [6], 'bomb'],
  ['rocket to stop pair', [[14,14],[16,17,3],[4]], [6,6], 'rocket'],
  ['king cannot stop ace', [[14],[13,9,9,9,9,3],[4]], [6], 'bomb'],
  ['rocket to stop single', [[14],[16,17,3],[4]], [6], 'rocket'],
  ['leave partner a free lead', [[3],[12,7,8],[4]], [6], 'pass'],
  ['wild bomb stops ace', [[14],[9,9,9,0,3],[4]], [6], 'bomb'],
  ['use five card bomb to stop rocket', [[16,17],[9,9,9,9,0,3],[4]], [6], 'doubleBomb'],
  ['feed a single', [[14],[5],[3,8,8]], null, 3, 2],
  ['feed a pair', [[14,14],[5,5],[3,3,8]], null, 3, 2],
  ['take control to feed partner', [[14],[5],[17,3,8,8]], [12], 17, 2, 0],
  ['partner already passed landlord safely', [[14],[4],[13,7]], [6], 'pass', 2, 1],
  ['finish over partner', [[14],[8],[4]], [6], 8],
  ['protect against unknown ace', [[14],[9,9,9,9,3],[4]], [6], 'bomb', 1, 2, 0]
]) test(name, () => {
  const state = publicView(position(hands, last, owner, known), seat);
  for (const budget of [0, 100]) {
    const move = decide(state, seat, budget);
    assert.equal(typeof expected === 'number' ? move?.combo.main : move?.combo.type ?? 'pass', expected);
  }
});

test('unseen rocket against a partner bomb with a large unknown pool', () => {
  const state = position([[16,17], [0,9,9,9,9,5], [3,3,4,4,5,5,7,7,8,8,10,10]], [6,6,6,6], 2, 0);
  assert.equal(decide(publicView(state, 1), 1, 0).combo.type, 'doubleBomb');
});

test('four with both jokers finishes before a possible counterbomb', () => {
  const state = position([[0,9,9,9,9], [16,17,6,6,6,6], [3]], null, 2, 0);
  assert.equal(decide(publicView(state, 1), 1, 65).combo.type, 'fourTwo');
});

test('inline worker receives a masked hand and can bid and defend', () => {
  const vm = require('node:vm');
  const { workerSource, createDeck } = require('../game');
  class WorkerGlobalScope {}
  const self = new WorkerGlobalScope();
  const replies = [];
  self.postMessage = message => replies.push(message);
  vm.runInNewContext(workerSource(), { self, WorkerGlobalScope, performance });
  const state = publicView(position([[14],[9,9,9,9,3],[4]], [6]), 1);
  self.onmessage({data:{position:state,index:1}});
  assert.equal(replies[0].combo.type, 'bomb');
  self.onmessage({data:{position:{phase:'bidding', multiplier:1, hand:createDeck().slice(0,17)},index:1}});
  assert.equal(typeof replies[1], 'boolean');
});

test('hidden hand identities cannot affect a decision', () => {
  const state = position([[14],[9,9,9,9,3],[4]], [6], 2, 0);
  const move = decide(state, 1, 100);
  [state.players[0],state.players[2]] = [state.players[2],state.players[0]];
  assert.deepEqual(decide(state, 1, 100), move);
});

for (const [name, hands, last] of [
  ['deny free lead for triple with kicker',
    [[15,14,14,14],[17,16,15],[0,15,15,11,11,9,9,9,9,7,7,7,7,5,4,3,3]], [10,10,10,10]],
  ['deny free lead for four with wings',
    [[0,14,14,14,14,7],[17,16,15,13],[15,15,13,13,12,8,8,8,8,7,7,5,5,5,4,4,4]], [15]]
]) test(name, () => {
  const state = publicView(position(hands, last, 0, 0), 1);
  assert.ok(decide(state, 1, 0));
});

for (const [name, hands, last, seat] of [
  ['landlord passed, leave a long hand in control', [[7,8,9],[4,5,6,9,10],[17,3,3]], [12], 2],
  ['landlord passed, keep rocket over partner bomb', [[4,7],[3,5,6],[16,17,8]], [9,9,9,9], 2],
  ['partner leads single, landlord has three', [[7,8,9],[17,3,3],[4,5,6,7,8]], [6], 1],
  ['do not cover a pair with another pair', [[3,7,8,9,10,11,12],[14,14,3,3],[4,5,6,7,8]], [6,6], 1],
  ['landlord cannot finish over partner straight', [[7,7],[16,17,3],[4,5]], [6,7,8,9,10], 1],
  ['do not bomb a partner for a two-step finish', [[8,11,10],[9,9,9,9,3],[4,5]], [6], 1],
  ['same length without a threat', [[3,3],[14,14,7],[4,5,8]], [6,6], 1],
  ['useless king cannot stop known ace', [[14],[13,7,8],[5,6]], [6], 1],
  ['do not split a rocket to cover a safe high single', [[3],[17,16,5],[8,9]], [14], 1]
]) test(name, () => {
  const owner = 3 - seat;
  const state = publicView(position(hands, last, owner, Math.min(4, hands[0].length)), seat);
  for (const ms of [0, 65, 2400]) assert.equal(decide(state, seat, ms), null);
});

test('finish immediately even after landlord passes', () => {
  const state = publicView(position([[14],[3,4],[8,8]], [7,7], 1), 2);
  assert.equal(decide(state, 2, 2400).combo.type, 'pair');
});

test('same public cards require the same cover until a bottom card resolves the ambiguity', () => {
  for (const [landlord, partner] of [[4,12],[12,4]]) {
    const hands = [[landlord],[13,11,8],[partner]];
    const hidden = publicView(position(hands, [7], 2, 0), 1);
    assert.equal(decide(hidden, 1, 65).combo.main, 13);
    const revealed = publicView(position(hands, [7], 2, 1), 1);
    assert.equal(decide(revealed, 1, 65)?.combo.main, landlord === 4 ? undefined : 13);
  }
});
