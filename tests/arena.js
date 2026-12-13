// node tests/arena.js [deals] [ms per decision] [first seed] [compare|self]
const assert = require('node:assert/strict');
const engine = require('../game');
const { publicView } = require('./positions');
const [deals = 1000, budget = 0, start = 1, mode = 'compare'] = process.argv.slice(2);
const baseline = mode === 'self' ? engine : require('./baseline');
const variants = mode === 'self' ? { current: engine } : { old: baseline, current: engine };
const stats = Object.fromEntries(Object.keys(variants).map(k => [k, {
  wins: 0, turns: 0, farmerMoves: 0, farmerMs: 0, missedStops: 0, stops: 0, feeds: 0, steals: 0, partnerTurns: 0, overtakes: 0, afterPass: 0, overBomb: 0, nearFinish: 0
}]));
function random(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
function finishes(hand, previous) {
  return engine.beats(engine.evaluatePlay(hand, engine.autoWildRank(hand, previous)), previous);
}
function play(deck, landlord, farmers, data, seed) {
  const bottom = deck.slice(51);
  const players = [0,1,2].map(i => {
    const hand = deck.slice(i*17, i*17+17);
    if (i === landlord) hand.push(...bottom);
    return { hand: engine.sortHand(hand) };
  });
  const state = { players, landlord, bottom, playedIds: new Set(), history: [], lead: null };
  let seat = landlord;
  for (let turn = 0; turn < 165; turn++) {
    const { hand } = players[seat];
    const { lead } = state;
    const next = engine.nextPlayer(seat);
    const farmer = seat !== landlord;
    Math.random = random(Math.imul(seed, 2654435761) + turn);
    const view = publicView(state, seat);
    const before = performance.now();
    const move = (farmer ? farmers : baseline).decide(view, seat, +budget);
    const elapsed = performance.now() - before;
    data.turns++;
    if (farmer) {
      data.farmerMoves++;
      data.farmerMs += elapsed;
    }
    const previous = lead?.player === next ? null : lead?.combo;
    const out = move?.cards.length === hand.length;
    if (farmer && next === landlord && lead && finishes(players[next].hand, previous)) {
      const safe = m => m.cards.length === hand.length || !finishes(players[next].hand, m.combo);
      if (engine.generateCandidates(hand, {forHint:true}).some(m => engine.beats(m.combo, lead.combo) && safe(m))) {
        data.stops++;
        if (!move || !safe(move)) {
          data.missedStops++;
          if (process.env.TRACE && farmers === engine) console.error(seed, players.map(p => p.hand.map(c => c.rank)), seat, lead, move?.combo);
        }
      }
    }
    if (farmer && !out && move && next !== landlord && !lead && finishes(players[next].hand, move.combo)) data.feeds++;
    if (farmer && lead && lead.player !== landlord && !out) {
      data.partnerTurns++;
      if (move) {
        data.overtakes++;
        if (next !== landlord) data.afterPass++;
        if (['bomb','rocket','doubleBomb'].includes(lead.combo.type)) data.overBomb++;
        const left = players[lead.player].hand.length;
        if (left <= 2) data.nearFinish++;
        if (left === 1 && (next !== landlord ||
            !engine.generateCandidates(players[next].hand).some(m => engine.beats(m.combo, lead.combo)))) {
          data.steals++;
          if (process.env.TRACE) console.error(seed, players.map(p => p.hand.map(c => c.rank)), seat, lead.combo.type, lead.combo.main, move.combo.type);
        }
      }
    }
    if (move) {
      const { cards, wildRank, combo } = move;
      assert.ok(cards.every(c => hand.includes(c)) && new Set(cards).size === cards.length);
      assert.ok(!engine.wouldStrandWild(hand, cards));
      assert.deepEqual(engine.evaluatePlay(cards, wildRank, hand.length), combo);
      assert.ok(engine.beats(combo, lead?.combo));
      players[seat].hand = hand.filter(c => !cards.includes(c));
      for (const c of cards) state.playedIds.add(c.id);
      state.history.push({seat, combo, played:cards.map(c => c.rank)});
      state.lead = {player:seat, combo};
      if (out) {
        data.wins += Number(farmer);
        return farmer;
      }
    } else {
      assert.ok(lead, 'illegal pass');
      state.history.push({seat, passed:lead.combo, owner:lead.player});
      if (lead.player === next) state.lead = null;
    }
    seat = next;
  }
  throw Error('Turn limit');
}
let gained = 0, lost = 0;
for (let seed = +start; seed < +start + +deals; seed++) {
  Math.random = random(Math.imul(seed, 2246822519));
  const deck = engine.shuffleForDeal();
  assert.equal(new Set(deck.map(c => c.id)).size, 55);
  const results = Object.entries(variants).map(([key, ai]) => play(deck, seed % 3, ai, stats[key], seed));
  if (results.length === 2) {
    if (!results[0] && results[1]) gained++;
    if (results[0] && !results[1]) lost++;
  }
}
console.log(JSON.stringify({deals:+deals, budget:+budget, start:+start, mode, gained, lost, stats}, null, 2));
