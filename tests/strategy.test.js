const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../game');
const { position, publicView } = require('./positions');

for (const [name, hands, last, expected, seat = 1, owner = 2, known] of [
  ['bomb over partner to stop ace', [[14],[9,9,9,9,3],[4]], [6], 'bomb'],
  ['rocket to stop pair', [[14,14],[16,17,3],[4]], [6,6], 'rocket'],
  ['king and three after a bomb cannot stop ace', [[14],[13,9,9,9,9,3],[4]], [6], 'pass'],
  ['king pair after a bomb beats a lone ace', [[14],[13,9,9,9,9,13],[4]], [6], 'bomb'],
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
    const hands = [[landlord],[13,11,11],[partner]];
    const hidden = publicView(position(hands, [7], 2, 0), 1);
    assert.equal(decide(hidden, 1, 65).combo.main, 13);
    const revealed = publicView(position(hands, [7], 2, 1), 1);
    assert.equal(decide(revealed, 1, 65)?.combo.main, landlord === 4 ? undefined : 13);
  }
});

for (const [name, hand, first, rank, landlord = [14,8,7]] of [
  ['play the big joker before the vulnerable queen', [17,12], 'single', 17],
  ['use the two to keep the lead before the five', [15,5], 'single', 15],
  ['use wild pair first when landlord holds only singles', [0,9,8], 'pair', 8],
  ['preserve a natural pair for the last play', [17,8,8], 'single', 17, [14,14,7]]
]) test(name, () => {
  const state = publicView(position([landlord,[6,7,4],hand], null), 2);
  const move = decide(state, 2, 0);
  assert.equal(move.combo.type, first);
  assert.equal(move.combo.main, rank);
});

test('guaranteed partner exit takes priority over a personal two-play finish', () => {
  const state = publicView(position([[14,8,7],[6],[17,5]], null), 2);
  for (const budget of [0, 65, 2400]) assert.equal(decide(state, 2, budget).combo.main, 5);
});

test('five aces guarantee the last triple before four twos can counter', () => {
  const { generateCandidates } = require('../game');
  for (const partner of [[3], [3,4], [3,4,6]]) {
    const state = publicView(position([[15,15,15,15,3,4,5,6,7],
      [0,14,14,14,14,8,8,8],partner], [12,12,12,12], 0, 4), 1);
    for (const budget of [0,65,2400]) {
      const move = decide(state, 1, budget);
      assert.equal(move?.combo.type, 'doubleBomb');
      assert.ok(move.cards.every(c => c.rank === 14 || c.wild));
      const rest = state.players[1].hand.filter(c => !move.cards.includes(c));
      assert.ok(generateCandidates(rest).some(m => m.combo.type === 'triple' && m.combo.main === 8));
    }
  }
});

test('five aces are still legal when four cannot beat the landlord', () => {
  for (const last of [[15,15,15,15],[16,17]]) {
    const state = publicView(position([[3,4,5,6,7,8,9,10],[0,14,14,14,14,8,8,8],
      [3,4,6]], last, 0, 4), 1);
    assert.equal(decide(state, 1, 65)?.combo.type, 'doubleBomb');
  }
});

test('play all five aces to go out immediately', () => {
  const state = publicView(position([[3,4,5,6,7,8,9,10],[0,14,14,14,14],[3,4,6]],
    [12,12,12,12], 0, 4), 1);
  assert.equal(decide(state, 1, 65)?.combo.type, 'doubleBomb');
});

test('keep five aces available to prevent a four-twos counter finish', () => {
  const state = publicView(position([[15,15,15,15],[0,14,14,14,14,8,8,8],[3,4,6]],
    [12,12,12,12], 0, 4), 1);
  assert.equal(decide(state, 1, 65)?.combo.type, 'doubleBomb');
});

test('all 78 ordered rank matchups preserve the wild on a winning natural four', () => {
  for (let lead = 3; lead < 15; lead++) {
    for (let reply = lead + 1; reply <= 15; reply++) {
      const rest = Array.from({length: 13}, (_, i) => i + 3).filter(r => r !== lead && r !== reply);
      const triple = rest.pop();
      const hand = [0, ...Array(4).fill(reply), ...Array(3).fill(triple)];
      const state = publicView(position([rest.slice(0, 9),hand,[rest[9]]],
        Array(4).fill(lead), 0, 4), 1);
      const move = decide(state, 1, 0);
      assert.equal(move?.combo.type, 'bomb');
      assert.equal(move.combo.main, reply);
      assert.equal(move.wildRank, null);
    }
  }
});

test('three aces played by partner reveal the fourth when no other natural bomb is possible', () => {
  const { createDeck } = require('../game');
  const state = publicView(position([[5],[15,11,11],[14]], [10], 2, 0), 1);
  state.bottom = [6,7,8,9].map(rank => createDeck().find(c => c.rank === rank && state.playedIds.has(c.id)));
  // No history: either seat could hold the ace, so a cover is needed.
  assert.equal(decide(state, 1, 0).combo.main, 15);
  // Reconstruct 21, 17, 17 initial cards. Giving the ace to the landlord
  // would leave the partner without any of the guaranteed natural fours.
  const played = [
    [3,3,3,3,6,7,8,9,10,9,12,13,15,6,7,8,9,16,17,0],
    [4,4,4,4,5,6,7,8,10,12,13,10,11,12],
    [14,14,14,5,6,7,8,9,11,12,13,15,5,13,15,10]
  ];
  state.history = played.flatMap((cards, seat) => cards.map(rank => ({seat, played:[rank]})));
  const printed = createDeck().filter(c => state.playedIds.has(c.id)).map(c => c.rank);
  assert.deepEqual(played.flat().sort(), printed.sort());
  for (const ms of [0, 65, 2400]) assert.equal(decide(state, 1, ms), null);
});

test('do not upgrade a lower four when a different natural four beats the landlord', () => {
  const state = publicView(position([[3,5,7,8,9,10,11,12,13], [0,4,4,4,4,14,14,14,14],
    [3,5]], [6,6,6,6], 0, 4), 1);
  for (const ms of [0, 65, 2400]) {
    const move = decide(state, 1, ms);
    assert.equal(move?.combo.type, 'bomb');
    assert.equal(move.combo.main, 14);
    assert.equal(move.wildRank, null);
  }
});

test('landlord with K and Q takes the first beatable single at every search budget', () => {
  for (const rank of [3,4,5]) {
    const hands = [[13,12],[4,5,7,4].slice(rank - 3),[6,14,8,10,10,11,12,9]];
    const state = publicView(position(hands, [rank], 1), 0);
    for (const budget of [0,65,2400]) {
      const move = decide(state, 0, budget);
      assert.equal(move?.combo.type, 'single');
      assert.ok([12,13].includes(move.combo.main));
    }
  }
});

test('zero-budget fallback covers a three across all loose rank combinations and seats', () => {
  for (let low = 3; low <= 16; low++) {
    for (let high = low + 1; high <= 17; high++) {
      if (low === 16) continue; // both jokers form a rocket
      for (let seat = 0; seat < 3; seat++) {
        const state = position([[high,low],[6,7],[8,9]], [3], 1, 0);
        [state.players[0],state.players[seat]] = [state.players[seat],state.players[0]];
        state.landlord = seat;
        state.lead.player = (seat + 1) % 3;
        const move = decide(publicView(state, seat), seat, 0);
        assert.equal(move?.combo.type, 'single');
        assert.ok(move.combo.main > 3);
      }
    }
  }
});

test('landlord blocks a reported single with K, and cannot answer an ace with K/Q', () => {
  for (const [last, expected] of [[[3],13],[[12],13],[[14],undefined],[[6,6],undefined]]) {
    const state = publicView(position([[13,12],[6,7],[10]], last, 1), 0);
    assert.equal(decide(state, 0, 65)?.combo.main, expected);
  }
});

test('landlord retains immediate exits with a pair, wild pair or rocket', () => {
  for (const [hand, last, type] of [
    [[12,12],[6,6],'pair'], [[0,12],[6,6],'pair'], [[16,17],[6],'rocket']
  ]) {
    const state = publicView(position([hand,[7,8],[9,10]], last, 1), 0);
    assert.equal(decide(state, 0, 65)?.combo.type, type);
  }
});

test('when only K can beat 7, search may keep it to regain the lead for 3', () => {
  const state = publicView(position([[13,3],[10,13,7],[14,12,12]], [7], 1), 0);
  assert.equal(decide(state, 0, 2400), null);
});

test('lead the natural pair and finish with a wild or natural bomb against long hands', () => {
  const long = [3,4,5,6,7,9,10,11,13,14];
  for (const seat of [0,1,2]) {
    for (const fourth of [0,12]) {
      const hands = [long,long,long];
      hands[seat] = [12,12,12,fourth,8,8];
      const state = publicView(position(hands,null,0,0),seat);
      for (const budget of [0,65,2400]) {
        const move = decide(state,seat,budget);
        assert.deepEqual(move.cards.map(c => c.rank),[8,8]);
      }
      hands[seat] = [12,12,12,fourth];
      const reply = decide(publicView(position(hands,[13,13],seat === 0 ? 2 : 0,0),seat),seat,0);
      assert.equal(reply.combo.type,'bomb');
      assert.equal(reply.combo.main,12);
    }
  }
});

test('take the immediate four-with-two win under pressure or without a spare pair', () => {
  const long = [13,4,5,6,7,9,10,11];
  const hand = [12,12,12,0,8,8];
  for (const [hands,last,seat,known] of [
    [[[3,4],hand,long],null,1,0],
    [[hand,long,[4,4]],null,0,0],
    [[long,hand,long],[3,3,3,3,5,6],1,0],
    [[long,[12,12,12,0,8,9],long],null,1,0],
    [[[16,17,...long],hand,long],null,1,2]
  ]) {
    const view = publicView(position(hands,last,0,known),seat);
    assert.equal(decide(view,seat,0).combo.type,'fourTwo');
  }
});

test('all 936 rank, seat and bomb combinations preserve the bomb even with an alternate airplane', () => {
  const ranks = Array.from({length:13}, (_,i) => i+3);
  for (const bomb of ranks) for (const pair of ranks) {
    if (bomb === pair) continue;
    const long = ranks.filter(r => r !== bomb && r !== pair);
    for (const seat of [0,1,2]) for (const fourth of [0,bomb]) {
      const hands = [long,long,long];
      hands[seat] = [bomb,bomb,bomb,fourth,pair,pair];
      const move = decide(publicView(position(hands,null,0,0),seat),seat,0);
      assert.deepEqual(move.cards.map(c => c.rank),[pair,pair]);
    }
  }
});

test('leave AA in control when bombing cannot save the possible pair of twos', () => {
  // Only 2,2,9 are unseen. If the landlord has 22, one high single
  // cannot protect two further loose singles. Otherwise partner wins now.
  for (const rank of [3,5,7,8,11,12,13]) {
    for (const low of [4,6,9,10]) {
      for (const known of [0,1,2]) {
        const hand = [rank,rank,rank,rank,15,4,6,10];
        const view = publicView(position([[15,low],hand,[15]],[14,14],2,known),1);
        for (const budget of [0,65,2400]) assert.equal(decide(view,1,budget),null);
      }
    }
  }
});

test('cover AA if a bomb can actually rescue the possible pair of twos', () => {
  for (const tail of [[15,4],[15,4,4],[15,4,5,6,7,8]]) {
    const hand = [11,11,11,11,...tail];
    const view = publicView(position([[15,9],hand,[15]],[14,14],2,0),1);
    for (const budget of [0,65,2400]) assert.equal(decide(view,1,budget)?.combo.type,'bomb');
    // With the nine public, 22 is impossible and we can let partner win.
    const safe = publicView(position([[9,15],hand,[15]],[14,14],2,1),1);
    assert.equal(decide(safe,1,65),null);
  }
});

test('do not double a forced loss when both twos are publicly known', () => {
  for (const tail of [[15,4,6],[15,4,6,10],[15,4,6,8,10,12]]) {
    const hand = [7,7,7,7,...tail];
    const view = publicView(position([[15,15],hand,[9]],[14,14],2,2),1);
    for (const budget of [0,65,2400]) assert.equal(decide(view,1,budget),null);
  }
});
