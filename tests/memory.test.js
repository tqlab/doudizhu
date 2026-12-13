const test = require('node:test');
const assert = require('node:assert/strict');
const { roundMemory, createDeck, evaluatePlay, decide, inferHands, shuffleForDeal } = require('../game');
const { publicView, position } = require('./positions');

// Project a complete deal into a public endgame. Both jokers and all four
// twos are still unseen. Only the referee has the actual opponent hands.
function counterPosition(seat, extras) {
  const original = [
    [3,3,3,3,15,15,15,15,14,14,14,5,6,8,9,10,11,12,13,10,11],
    [7,7,7,7,0,5,6,8,9,10,11,12,13,14,5,6,12],
    [4,4,4,4,16,17,5,6,8,9,10,11,12,13,8,9,13]
  ];
  const deck = createDeck();
  const take = (pool, rank) => {
    const index = pool.findIndex(c => c.rank === rank);
    assert.notEqual(index, -1);
    return pool.splice(index, 1)[0];
  };
  const initial = original.map(list => list.map(rank => take(deck, rank)));
  const bottom = [5,6,8,9].map(r => initial[0].find(c => c.rank === r));
  const left = [[15,15,15,15], [7,7,7,7,0,...extras], [16,17,10]];
  if (seat === 2) {
    [initial[1],initial[2]] = [initial[2],initial[1]];
    [left[1],left[2]] = [left[2],left[1]];
  }
  const players = initial.map((pool,i) => ({hand:left[i].map(r => take(pool,r))}));
  const state = { players, bottom, landlord:0, ...roundMemory() };
  function log(seat, cards) {
    const combo = evaluatePlay(cards);
    const ids = cards.map(c => c.id);
    ids.forEach(id => state.playedIds.add(id));
    state.history.push({seat, combo, ids, played: cards.map(c => c.rank)});
    state.lead = {player:seat, combo};
  }
  const threes = initial[0].splice(0,4);
  initial.forEach((cards,i) => cards.forEach(c => log(i,[c])));
  log(0, threes);
  if (seat === 1) state.history.push({seat:2, passed:state.lead.combo, owner:0});
  return publicView(state,seat);
}

test('infer the hidden four twos without reading either opponent hand', () => {
  const state = counterPosition(2,[5,9,12]);
  const batch = inferHands(state,2);
  assert.ok(batch.exact);
  assert.ok(Math.abs(batch.weights.reduce((x,y) => x+y,0) - 1) < 1e-9);
  const bomb = batch.hands.findIndex(h => h[0].every(c => c.rank === 15));
  assert.ok(bomb >= 0 && batch.weights[bomb] < 1);
  assert.equal(batch.hands[bomb][1].filter(c => c.joker).length,2);
  for (const hands of batch.hands) {
    assert.deepEqual(hands.map(h => h.length),[4,3,8]);
    assert.equal(new Set([...state.playedIds,...hands.flat().map(c => c.id)]).size,55);
  }
  const unchanged = structuredClone(state);
  unchanged.players[0].hand = batch.hands[0][0];
  unchanged.players[1].hand = batch.hands[0][1];
  assert.deepEqual(inferHands(unchanged,2),batch);
});

for (const seat of [1,2]) {
  test('avoid multiplying a likely loss with disconnected singles, seat ' + seat, () => {
    const state = counterPosition(seat,[5,9,12]);
    for (const budget of [0,65,2400]) assert.equal(decide(state,seat,budget),null);
  });
  test('use five sevens when the remaining pair can go out, seat ' + seat, () => {
    const state = counterPosition(seat,[5,5]);
    assert.equal(decide(state,seat,65)?.combo.type,'doubleBomb');
  });
}

test('pass to a partner who can finish with the rocket', () => {
  const state = publicView(position([[15,15,15,15],[16,17],[7,7,7,7,0,6,9]], [3,3,3,3],0),2);
  assert.equal(decide(state,2,65),null);
});

test('each deal has independent history and inference', () => {
  const first = roundMemory();
  first.history.push({seat:1, played:[0], ids:['wild']});
  first.playedIds.add('wild');
  const second = roundMemory();
  assert.deepEqual(second,{history:[],playedIds:new Set()});
  const deck = shuffleForDeal();
  const players = [0,1,2].map(i => ({hand:deck.slice(i*17,i*17+17)}));
  const bottom = deck.slice(51);
  players[0].hand.push(...bottom);
  const view = publicView({...second,players,landlord:0,bottom,lead:null},1);
  decide(counterPosition(2,[5,9,12]),2,0);
  const batch = inferHands(view,1,32);
  assert.equal(batch.hands.length,32);
  for (const hands of batch.hands) {
    assert.deepEqual(hands.map(h => h.length), [21,17,17]);
    assert.equal(new Set(hands.flat().map(c => c.id)).size,55);
    assert.ok(bottom.every(c => hands[0].includes(c)));
    for (const hand of hands) {
      const ranks = new Uint8Array(18);
      hand.forEach(c => ranks[c.rank]++);
      assert.ok([1,2].includes(ranks.filter(n => n === 4).length));
    }
  }
});

test('a spent natural four cannot be assigned again after being split over several plays', () => {
  const state = counterPosition(1, [5,9,12]);
  // The teammate's four fours were logged as individual cards. Even
  // though neither joker has appeared, neither player can have a third four.
  const {hands, weights} = inferHands(state,1);
  const deck = createDeck();
  const seen = new Set(state.history.flatMap(entry => entry.ids || []));
  assert.equal(seen.size, state.playedIds.size);
  assert.ok(deck.filter(c => c.joker).every(c => !seen.has(c.id)));
  for (const [i, deal] of hands.entries()) {
    assert.ok(weights[i] > 0);
    assert.ok(deal.flat().every(c => !seen.has(c.id)));
    for (let seat = 0; seat < 3; seat++) {
      const counts = new Uint8Array(18);
      for (const play of state.history) if (play.seat === seat) {
        for (const rank of play.played || []) counts[rank]++;
      }
      for (const c of deal[seat]) counts[c.rank]++;
      assert.ok([1,2].includes(counts.filter(n => n === 4).length));
    }
  }
});
