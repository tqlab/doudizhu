const test = require('node:test');
const assert = require('node:assert/strict');
const { decide, inferHands, evaluatePlay, createDeck, shouldAIClaimLandlord } = require('../game');
const { publicView, position } = require('./positions');

test('reserve filters cannot discard a guaranteed finish after a five-card counter', () => {
  const rivals = [15,15,15,15,3,4,5,6,7];
  const four = [14,14,14,14,0];
  for (const tail of [[8,8,8], [8,8,8,9,9], [4,5,6,7,8], [9,9,9,9,8,8,10,10]]) {
    for (const seat of [1,2]) {
      const hands = [rivals,[3,4,6],[3,4,6]];
      hands[seat] = four.concat(tail);
      const state = publicView(position(hands,[12,12,12,12],0,0),seat);
      for (const budget of [0,65,2400]) {
        const move = decide(state,seat,budget);
        assert.equal(move.combo.type,'doubleBomb');
        assert.ok(evaluatePlay(state.players[seat].hand.filter(c => !move.cards.includes(c))));
      }
    }
  }
});

test('eleven publicly determined cards: lead a single rather than give queens the trick', () => {
  const state = publicView(position([[9,12,13,12],[17,10,7],[9,3,5,9]],null),2);
  assert.equal(inferHands(state,2).hands.length,1);
  assert.equal(decide(state,2,2400).combo.type,'single');
});

for (const [name,partner,hand] of [
  ['triple',[9,9,9],[4,4,4,11,17]],
  ['triplePair',[9,9,9,6,6],[4,4,4,8,8,17]],
  ['fourTwoPairs',[9,9,9,9,6,6,10,10],[4,4,4,4,8,8,5,5,17]]
]) {
  test('feed a known ' + name + ' finish before the landlord acts', () => {
    const view = publicView(position([[14,15],partner,hand],null),2);
    for (const ms of [0,65,2400]) assert.equal(decide(view,2,ms).combo.type,name);
  });
  test('deny the landlord a free ' + name + ' finish', () => {
    const view = publicView(position([partner,[3,16,17],[7]],[15],0,Math.min(4,partner.length)),1);
    for (const ms of [0,65,2400]) assert.equal(decide(view,1,ms).combo.type,'rocket');
  });
}

test('passing an affordable natural combination changes weights, not feasible hands', () => {
  for (const [ranks,type,main,chain] of [
    [[9,9,9],'triple',8,1], [[9,9,9,5,5],'triplePair',8,1],
    [[5,6,7,8,9],'straight',8,5], [[7,7,8,8,9,9],'pairStraight',8,3]
  ]) {
    const view = publicView(position([ranks,[3,3],[13,14]],null,0,0),1);
    const before = inferHands(view,1);
    view.history = [{seat:0,owner:1,passed:{type,main,chain,length:ranks.length}}];
    const after = inferHands(view,1);
    assert.ok(after.exact);
    assert.deepEqual(after.hands,before.hands);
    const original = after.hands.findIndex(h => h[0].every(c => ranks.includes(c.rank)));
    assert.ok(original >= 0 && after.weights[original] < before.weights[original]);
    assert.ok(after.weights.every(n => n > 0));
  }
});

test('bid simulation never consumes the random stream used to deal the next round', () => {
  const deck = createDeck();
  const hand = [9,9,9,9,3,3,4,5,6,8,8,10,11,13,14,15,17].map(rank =>
    deck.splice(deck.findIndex(c => c.rank === rank),1)[0]);
  const random = Math.random;
  const clock = globalThis.performance;
  try {
    Math.random = () => { throw Error('unexpected external randomness'); };
    // A fixed check budget makes this independent of CI load.
    let ticks = 0;
    globalThis.performance = { now: () => ticks++ };
    const bid = cards => shouldAIClaimLandlord(cards,'bidding',1,2500);
    assert.equal(bid(hand),bid([...hand].reverse()));
    assert.ok(ticks > 100);
  } finally {
    Math.random = random;
    globalThis.performance = clock;
  }
});
