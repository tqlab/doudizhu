// node tests/arena.js [deals] [ms per decision] [first seed] [compare|self|paired|search|landlord|memory|wild|farmers-v1|landlord-v1]
const assert = require('node:assert/strict');
const engine = require('../game');
const { publicView } = require('./positions');
const [deals = 1000, budget = 0, start = 1, mode = 'compare'] = process.argv.slice(2);
function controlFor(mode) {
  switch (mode) {
    case 'farmers-v1':
    case 'landlord-v1': return require('./control').beforeAudit();
    case 'landlord': return require('./control').landlordControl();
    case 'wild': return require('./control').wildControl();
    case 'memory': return require('./control').memoryControl();
    case 'paired': return require('./control');
    case 'self':
    case 'search': return engine;
    case 'compare': return require('./baseline');
    default: throw Error('Unknown arena mode: ' + mode);
  }
}
const compareSolo = mode === 'landlord' || mode === 'landlord-v1';
const singles = process.env.SINGLES;
if (singles && (mode !== 'landlord' || !['kq','mixed'].includes(singles))) {
  throw Error('Use SINGLES=kq or SINGLES=mixed with landlord mode');
}
const { singlesPosition } = require('./singles');
const baseline = controlFor(mode);
const variants = mode === 'self' ? { current: engine } : { old: baseline, current: engine };
// With TICKS=1 a budget unit is a deadline check, not a millisecond.
// Both policies see the same limit regardless of CPU load or JIT warmup.
const clock = globalThis.performance;
const ticks = process.env.TICKS === '1';
if (ticks) {
  let tick = 0;
  globalThis.performance = { now: () => tick++ };
}
const stats = Object.fromEntries(Object.keys(variants).map(k => [k, {
  points: 0, counterChances: 0, counterPlays: 0, countersLost: 0, bombBehind: 0, bombFour: 0,
  firstPass: 0, firstLow: 0, firstHigh: 0, repeatedPass: 0, twoSingles: 0, passedSingles: 0, landlordWins: 0,
  naturalCounters: 0, wastedWild: 0,
  finishes: 0, missedFinishes: 0, lostFinishes: 0,
  feedChances: 0, missedFeeds: 0, lostFeeds: 0, freeLeads: 0, missedLeads: 0, lostLeads: 0,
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
function play(deck, landlord, policy, data, seed, variant, trace) {
  const farmers = compareSolo ? baseline : policy;
  const solo = compareSolo ? policy : baseline;
  const bottom = singles ? deck.bottom : deck.slice(51);
  const players = singles ? deck.players.map(p => ({hand: [...p.hand]})) : [0,1,2].map(i => {
    const hand = deck.slice(i*17, i*17+17);
    if (i === landlord) hand.push(...bottom);
    return { hand: engine.sortHand(hand) };
  });
  const holder = players.findIndex(p => p.hand.some(c => c.wild));
  const state = { players, landlord, bottom, playedIds: new Set(deck.playedIds),
    history: [...(deck.history || [])], lead: deck.lead ?? null };
  let passed = false;
  let multiplier = 1, countered = false;
  const plays = [0, 0, 0];
  let seat = landlord;
  let missedFinish = false, missedFeed = false, missedLead = false;
  for (let turn = 0; turn < 165; turn++) {
    const { hand } = players[seat];
    const { lead } = state;
    const next = engine.nextPlayer(seat);
    const farmer = seat !== landlord;
    Math.random = random(Math.imul(seed, 2654435761) + turn);
    const view = publicView(state, seat);
    const before = clock.now();
    const limit = mode === 'search' && farmer && variant === 'old' ? 0 : +budget;
    // Only the player originally dealt the wild changes in the paired test.
    const ai = mode === 'wild' ? (seat === holder ? policy : baseline) : (farmer ? farmers : solo);
    const move = ai.decide(view, seat, limit);
    const elapsed = clock.now() - before;
    if (process.env.DIFF) trace.push({
      seat, hand: hand.map(c => c.rank), sizes: players.map(p => p.hand.length),
      lead: lead?.combo, move: move ? [move.combo.type, move.combo.main, move.cards.map(c => c.rank)] : null
    });
    if (mode === 'landlord' && variant === 'current' && !farmer && hand.length === 2 &&
        lead?.combo.type === 'single' && !finishes(hand, null) &&
        hand.every(c => c.rank > lead.combo.main)) {
      assert.ok(move, 'Landlord passed with two playable singles at seed ' + seed);
    }
    if (singles && !turn) {
      if (!move) data.firstPass++;
      else if (move.combo.main === hand[0].rank) data.firstHigh++;
      else data.firstLow++;
    }
    if (!farmer && hand.length === 2 && lead?.combo.type === 'single' &&
        !finishes(hand, null) && hand.some(c => c.rank > lead.combo.main)) {
      data.twoSingles++;
      if (!move) {
        data.passedSingles++;
        if (passed) data.repeatedPass++;
        passed = true;
      }
    }
    data.turns++;
    if (farmer) {
      data.farmerMoves++;
      data.farmerMs += elapsed;
    }
    const previous = lead?.player === next ? null : lead?.combo;
    const out = move?.cards.length === hand.length;
    if (farmer && lead?.player === landlord && lead.combo.type === 'bomb' &&
        hand.length >= 8 && players[landlord].hand.length > 5 && hand.some(c => c.wild)) {
      const natural = engine.generateCandidates(hand).filter(m =>
        m.combo.type === 'bomb' && !m.wildRank && engine.beats(m.combo, lead.combo));
      if (natural.length) data.naturalCounters++;
      if (move?.wildRank && natural.length) {
        const rest = hand.filter(c => !move.cards.includes(c));
        if (move.combo.type !== 'doubleBomb' || !finishes(rest, null)) data.wastedWild++;
      }
    }
    if (farmer && next === landlord && lead && finishes(players[next].hand, previous)) {
      const safe = m => m.cards.length === hand.length || !finishes(players[next].hand, m.combo);
      if (engine.generateCandidates(hand, {forHint:true}).some(m => engine.beats(m.combo, lead.combo) && safe(m))) {
        data.stops++;
        if (!move || !safe(move)) {
          data.missedStops++;
          if (process.env.AUDIT_STOPS) {
            // Referee sees the real hands only after the policy has acted.
            const size = players.reduce((n,p) => n+p.hand.length,0);
            let result = 'outsideLimit';
            if (size <= 14) {
              const {options,wins} = require('./endgame-oracle').referee(state,seat);
              result = options.some(wins) ? 'recoverable' : 'forcedLoss';
            }
            const audit = data.stopAudit ??= {forcedLoss:0,recoverable:0,outsideLimit:0};
            audit[result]++;
            console.error(seed,size,result,lead.combo.type,move?.combo.type ?? 'pass');
          }
          if (process.env.TRACE && farmers === engine) console.error(seed, players.map(p => p.hand.map(c => c.rank)), seat, lead, move?.combo);
        }
      }
    }
    if (farmer && !out && hand.length <= 8 && (!lead || lead.player === landlord)) {
      const replies = engine.generateCandidates(players[landlord].hand);
      const closes = m => m && finishes(hand.filter(c => !m.cards.includes(c)), null) &&
        !replies.some(r => engine.beats(r.combo, m.combo));
      if (closes(move)) data.finishes++;
      else {
        const better = engine.generateCandidates(hand, {forHint:true})
          .find(m => engine.beats(m.combo, lead?.combo) && closes(m));
        if (better) {
          data.finishes++;
          data.missedFinishes++;
          missedFinish = true;
          if (process.env.CLOSE) console.error(seed, hand.map(c=>c.rank).join(','), players[landlord].hand.length, lead?.combo.main, move?.combo.type, move?.combo.main, better.combo.type, better.combo.main);
        }
      }
    }
    if (farmer && !out && next !== landlord && lead?.player !== next && players[next].hand.length <= 5) {
      const partner = players[next].hand;
      const fed = finishes(partner, move?.combo ?? previous);
      if (fed) data.feedChances++;
      else if ((lead && finishes(partner, previous)) || engine.generateCandidates(hand, {forHint:true})
          .some(m => engine.beats(m.combo, previous) && finishes(partner, m.combo))) {
        data.feedChances++;
        data.missedFeeds++;
        missedFeed = true;
        if (process.env.FEEDS) console.error(seed, hand.map(c=>c.rank), partner.map(c=>c.rank), players[landlord].hand.length, lead?.combo.main, move?.combo.type, move?.combo.main);
      }
    }
    if (farmer && !out && !lead && next === landlord && players[next].hand.length <= 6) {
      data.freeLeads++;
      if (finishes(players[next].hand, move.combo) && engine.generateCandidates(hand, {forHint:true})
          .some(m => !finishes(players[next].hand, m.combo))) {
        data.missedLeads++;
        missedLead = true;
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
    if (farmer && lead?.player === landlord && engine.BOMB_RULES[lead.combo.type] &&
        players[landlord].hand.length === 4 && engine.generateCandidates(hand).some(m => engine.beats(m.combo,lead.combo))) {
      data.counterChances++;
      if (move) {
        data.counterPlays++;
        countered = true;
      }
    }
    if (move) {
      const { cards, wildRank, combo } = move;
      plays[seat]++;
      multiplier *= engine.BOMB_RULES[combo.type]?.factor ?? 1;
      assert.ok(cards.every(c => hand.includes(c)) && new Set(cards).size === cards.length);
      assert.ok(!engine.wouldStrandWild(hand, cards));
      assert.deepEqual(engine.evaluatePlay(cards, wildRank, hand.length), combo);
      assert.ok(engine.beats(combo, lead?.combo));
      players[seat].hand = hand.filter(c => !cards.includes(c));
      engine.recordPlay(state, seat, cards, combo);
      if (!farmer && engine.BOMB_RULES[combo.type] && players[seat].hand.length === 4) {
        data.bombFour++;
        if (engine.evaluatePlay(players[seat].hand,engine.autoWildRank(players[seat].hand))?.type === 'bomb') data.bombBehind++;
      }
      state.lead = {player:seat, combo};
      if (out) {
        if (!farmer && countered) data.countersLost++;
        const spring = farmer ? plays[landlord] === 1 : plays.every((n,i) => !n || i === landlord);
        const points = (farmer ? 1 : -1) * multiplier * (spring ? 2 : 1);
        data.points += points;
        if (mode === 'wild') {
          const won = farmer === (holder !== landlord);
          data.holderWins = (data.holderWins ?? 0) + Number(won);
          data.holderPoints = (data.holderPoints ?? 0) + (holder === landlord ? -2 : 1) * points;
        }
        if (!farmer && missedFinish) data.lostFinishes++;
        if (!farmer && missedFeed) data.lostFeeds++;
        if (!farmer && missedLead) data.lostLeads++;
        data.landlordWins += Number(!farmer);
        data.wins += Number(farmer);
        if (mode === 'wild') return farmer === (holder !== landlord);
        return compareSolo ? !farmer : farmer;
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
const groups = {};
let gained = 0, lost = 0;
for (let seed = +start; seed < +start + +deals; seed++) {
  Math.random = random(Math.imul(seed, 2246822519));
  const deck = singles ? singlesPosition(seed % 3, singles, seed) : engine.shuffleForDeal();
  const ids = singles ? [...deck.playedIds, ...deck.players.flatMap(p => p.hand.map(c => c.id))] : deck.map(c => c.id);
  assert.equal(new Set(ids).size, 55);
  const traces = { old: [], current: [] };
  const results = Object.entries(variants).map(([key, ai]) => play(deck, seed % 3, ai, stats[key], seed, key, traces[key]));
  if (singles) {
    const [high, low] = deck.players[seed % 3].hand;
    const canUseBoth = low.rank > deck.lead.combo.main;
    const key = canUseBoth ? 'both' : high.rank >= 15 ? 'onlyHighControl' : 'onlyHigh';
    const group = groups[key] ??= { deals:0, before:0, after:0, gained:0, lost:0 };
    group.deals++;
    group.before += Number(results[0]);
    group.after += Number(results[1]);
    if (!results[0] && results[1]) group.gained++;
    if (results[0] && !results[1]) group.lost++;
  }
  if (results.length === 2) {
    if (!results[0] && results[1]) gained++;
    if (results[0] && !results[1]) {
      lost++;
      if (process.env.DIFF) {
        const turn = traces.old.findIndex((t,i) => JSON.stringify(t.move) !== JSON.stringify(traces.current[i]?.move));
        console.error(JSON.stringify({seed, turn, old: traces.old[turn], current: traces.current[turn]?.move}));
      }
    }
  }
}
console.log(JSON.stringify({deals:+deals, budget:+budget, start:+start, mode, singles, groups, ticks, gained, lost, stats}, null, 2));
