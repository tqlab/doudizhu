// Project real deals to short hands, rotating landlord and observer seats.
// Play order is synthetic; only physical card ownership is being tested.
const assert = require('node:assert/strict');
const { shuffleForDeal, generateCandidates, roundMemory, recordPlay, inferHands } = require('../game');
const { publicView } = require('./positions');
const key = hand => hand.map(c => c.rank).sort((a,b) => a-b).join(',');
const deals = Number(process.argv[2] || 1000);
let seed = 395021, checked = 0, wilds = 0, largest = 0;
const original = Math.random;
try {
  Math.random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < deals; i++) {
    const deck = shuffleForDeal(), landlord = i % 3, bottom = deck.slice(51);
    const players = [0,1,2].map(s => ({hand:deck.slice(s*17,s*17+17)}));
    players[landlord].hand.push(...bottom);
    const state = {...roundMemory(), players, landlord, bottom, lead:null};
    for (const [seat,p] of players.entries()) {
      const target = seat === landlord ? 4 : seat === (landlord+1)%3 ? 3 : 5+i%9;
      while (p.hand.length > target) {
        const moves = generateCandidates(p.hand).filter(m => p.hand.length-m.cards.length >= target);
        const move = moves[Math.floor(Math.random()*moves.length)];
        assert.ok(move);
        recordPlay(state,seat,move.cards,move.combo);
        if (move.wildRank) wilds++;
        p.hand = p.hand.filter(c => !move.cards.includes(c));
      }
    }
    for (const seat of [0,1,2]) {
      const view = publicView(state,seat);
      if (i%2) delete view.playedIds;
      const batch = inferHands(view,seat);
      assert.ok(batch.exact);
      largest = Math.max(largest,batch.hands.length);
      const other = (seat+1)%3, actual = key(players[other].hand);
      assert.ok(batch.hands.some(h => key(h[other]) === actual), 'missing deal ' + i + ' seat ' + seat);
      assert.ok(Math.abs(batch.weights.reduce((x,y) => x+y,0)-1)<1e-9);
      for (const [j,h] of batch.hands.entries()) {
        assert.ok(batch.weights[j] > 0);
        assert.ok(h.every((hand,s) => hand.length === players[s].hand.length));
        assert.equal(new Set([...state.playedIds,...h.flat().map(c=>c.id)]).size,55);
        assert.ok(bottom.every(c => state.playedIds.has(c.id) || h[landlord].some(x => x.id === c.id)));
        checked++;
      }
    }
  }
} finally {
  Math.random = original;
}
console.log({deals, views:3*deals, wilds, checked, largest});
