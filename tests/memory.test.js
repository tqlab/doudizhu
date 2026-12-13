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
  const left = [[15,15,15,15], [7,7,7,7,0,...extras], [16,17,10]];
  return replay(seat, original, left, [3,3,3,3]);
}

function replay(seat, original, left, last) {
  const deck = createDeck();
  const take = (pool, rank) => {
    const index = pool.findIndex(c => c.rank === rank);
    assert.notEqual(index, -1);
    return pool.splice(index, 1)[0];
  };
  const initial = original.map(list => list.map(rank => take(deck, rank)));
  const bottom = [5,6,8,9].map(r => initial[0].find(c => c.rank === r));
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
  const lead = last.map(r => take(initial[0], r));
  initial.forEach((cards,i) => cards.forEach(c => log(i,[c])));
  log(0, lead);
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

for (const seat of [1,2]) {
  test('counter the rocket when a triple with a kicker can finish but a four is impossible, seat ' + seat, () => {
    const state = replay(seat, [
      [3,3,3,3,16,17,14,14,14,5,6,8,9,10,11,12,13,10,11,15,15],
      [7,7,7,7,0,5,6,8,9,10,11,12,13,14,5,6,12],
      [4,4,4,4,15,15,5,6,8,9,10,11,12,13,8,9,13]
    ], [[14,14,14,13],[7,7,7,7,0,5,9,12],[8,10,11]], [16,17]);
    const batch = inferHands(state,seat);
    assert.ok(batch.exact);
    const possible = batch.hands.map(h => evaluatePlay(h[0])?.type);
    assert.ok(possible.includes('tripleSingle'));
    assert.ok(possible.includes(undefined));
    assert.ok(!possible.includes('bomb'));
    for (const budget of [0,65,2400]) {
      assert.equal(decide(state,seat,budget)?.combo.type,'doubleBomb');
    }
  });
}

test('enumerate all possible fours after a rocket even beyond the usual sample limit', () => {
  const state = publicView(position([[14,14,14,9],[6,6,6,6,0,3,5,8],
    [3,4,5,7,8,10,11,12,13,15]], [16,17],0,0),1);
  assert.ok(inferHands(state,1).exact && inferHands(state,1).hands.length > 256);
  assert.equal(decide(state,1,0)?.combo.type,'doubleBomb');
});

test('block a possible triple across all 312 seat and rank combinations', () => {
  for (const seat of [1,2]) {
    for (let triple = 3; triple <= 15; triple++) {
      for (let four = 3; four <= 15; four++) {
        if (triple === four) continue;
        const [a,b,c,d,e,f,g] = Array.from({length:13}, (_,i) => i+3)
          .filter(rank => rank !== triple && rank !== four);
        const hand = [four,four,four,four,0,a,b,c];
        const rest = [triple,triple,triple,d];
        const partner = [e,f,g];
        const ranks = seat === 1 ? [rest,hand,partner] : [rest,partner,hand];
        const state = publicView(position(ranks,[16,17],0,0),seat);
        assert.equal(decide(state,seat,0)?.combo.type,'doubleBomb');
      }
    }
  }
});

test('keep the stakes comparison for disconnected singles when the threat is ambiguous or excluded', () => {
  for (const seat of [1,2]) {
    const hand = [6,6,6,6,0,3,5,8];
    const partner = [14,11,12];
    const view = (rest, known) => publicView(position(
      seat === 1 ? [rest,hand,partner] : [rest,partner,hand], [16,17],0,known),seat);
    // Four aces are still possible.
    assert.equal(decide(view([14,14,14,9],0),seat,65),null);
    // Two fixed bottom cards prevent the unseen triple from fitting.
    assert.equal(decide(view([9,10,14,14],2),seat,65),null);
  }
});

test('take four with two pairs if public history forces the landlord to hold four twos', () => {
  const state = replay(2, [
    [3,3,16,17,15,15,15,15,14,14,14,5,6,8,9,10,11,12,13,10,11],
    [7,7,7,7,0,5,6,8,9,10,11,12,13,14,5,6,12],
    [4,4,4,4,3,3,5,6,8,9,10,11,12,13,8,9,13]
  ], [[15,15,15,15],[7,7,7,7,0,6,6,5],[8,9,10,13]], [16,17]);
  state.lead = null;
  // No unplayed bottom cards. Only the unseen twos can account for
  // the landlord's guaranteed natural bomb in the initial deal.
  assert.ok(state.bottom.every(c => state.playedIds.has(c.id)));
  assert.equal(inferHands(state,2).hands.length,1);
  assert.equal(decide(state,2,0).combo.type,'fourTwoPairs');
  state.history = [];
  // Losing the history no longer makes the line safe: four twos remain possible.
  assert.ok(inferHands(state,2).hands.length > 1);
  assert.equal(decide(state,2,0).combo.type,'fourTwoPairs');
});

test('three spent twos prove the remaining two cannot be part of a higher pair', () => {
  const state = replay(2, [
    [3,3,16,17,15,15,15,15,14,14,14,5,6,8,9,10,11,12,13,10,11],
    [7,7,7,7,0,5,6,8,9,10,11,12,13,14,5,6,12],
    [4,4,4,4,3,3,5,6,8,9,10,11,12,13,8,9,13]
  ], [[15,13],[7,7,7,7,0,6,6,5],[8,9,10,13]], [16,17]);
  state.lead = null;
  // The guaranteed initial four forces the last two into the landlord's hand.
  const batch = inferHands(state,2);
  assert.ok(batch.exact && batch.hands.length > 0);
  assert.ok(batch.hands.every(h => h[0].some(c => c.rank === 15)));
  assert.equal(decide(state,2,0).combo.type,'pair');
  // Without ownership history a pair of kings remains possible, but both
  // jokers were played, so a single is safe.
  state.history = [];
  assert.ok(inferHands(state,2).hands.some(h => h[0].every(c => c.rank === 13)));
  assert.equal(decide(state,2,0).combo.type,'single');
});

test('rebuild the played-card index from all three seats, preserving physical wild identity', () => {
  const {recordPlay} = require('../game');
  const memory = roundMemory();
  const deck = createDeck();
  const take = r => deck.splice(deck.findIndex(c => c.rank === r),1)[0];
  const plays = [[8],[9],[10],[14,14,14,14,0]];
  for (const [i,ranks] of plays.entries()) {
    const cards = ranks.map(take);
    const combo = evaluatePlay(cards, i === 3 ? 14 : null);
    recordPlay(memory,[0,2,1,0][i],cards,combo);
    combo.main = -1;
  }
  assert.deepEqual(memory.history.map(h => h.seat),[0,2,1,0]);
  assert.equal(memory.history.at(-1).combo.main,14);
  assert.deepEqual(memory.history.at(-1).played,[14,14,14,14,0]);
  assert.equal(memory.playedIds.size,8);
  for (const seat of [1,2]) {
    const view = counterPosition(seat,[5,9,12]);
    const expected = inferHands(view,seat);
    delete view.playedIds;
    assert.deepEqual(inferHands(view,seat),expected);
    assert.equal(decide(view,seat,65),null);
  }
});

test('do not multiply a forced loss to a joker followed by a triple', () => {
  let checked = 0;
  for (let rank = 4; rank <= 15; rank++) {
    for (let triple = 4; triple <= 15; triple++) {
      if (rank === triple) continue;
      for (const seat of [1,2]) {
        const loose = [4,5,6,7,8,9,10,11].filter(r => r !== rank && r !== triple);
        const hands = [[triple,triple,triple,16],loose.slice(0,3),loose.slice(0,3)];
        hands[seat] = [rank,rank,rank,rank,...loose.slice(3,6)];
        const view = publicView(position(hands,[3,3,3,3],0,4),seat);
        const move = decide(view,seat,0);
        assert.equal(move,null);
        hands[seat] = [rank,rank,rank,rank,loose[3],loose[3]];
        const rescue = publicView(position(hands,[3,3,3,3],0,4),seat);
        assert.equal(decide(rescue,seat,0)?.combo.type,'bomb');
        checked++;
      }
    }
  }
  assert.equal(checked,264);
});

test('a hidden wild can complete either a triple or a last bomb', () => {
  const respond = (rest,budget) => {
    const view = publicView(position([rest,[16,17,14,10],[13,12,11]],[4,4,4,4],0,4),1);
    return decide(view,1,budget);
  };
  for (const budget of [0,65,2400]) {
    // A two covers either single and leaves the landlord a wild pair.
    assert.equal(respond([0,15,15,5],budget),null);
    assert.equal(respond([0,6,6,5],budget)?.combo.type,'rocket');
    assert.equal(respond([0,15,15,15],budget),null);
  }
});
