// Self-contained so the same policy runs in the inline worker and headless tests.
function createStrategy(rules) {
  'use strict';
  const { createDeck, shuffle, completeDeal, nextPlayer, strategyCandidates, evaluatePlay, autoWildRank, beats, bombStrength, wouldStrandWild } = rules;
  const SEARCH_MS = 2400;
  let game;

  function decide(position, index, budget = 65) {
    game = position;
    try {
      return chooseAIPlay(index, budget);
    } finally {
      game = null;
    }
  }

  const BID_SEARCH_MS = 1100;

  function estimateLandlordWinRate(hand, budget) {
    const deadline = performance.now() + budget;
    const held = new Set(hand.map(card => card.id));
    const pool = createDeck().filter(card => !held.has(card.id));
    const counts = new Uint8Array(18);
    for (const card of hand) counts[card.rank]++;
    const unseen = [];
    for (let rank = 3; rank <= 15; rank++) if (!counts[rank]) unseen.push(rank);

    // The deal gives each seat one bomb, then up to two different seats a second.
    const own = counts.filter(n => n === 4).length;
    const extras = hand.filter(c => counts[c.rank] !== 4);
    // Three bombs always means one per seat. With four or five bombs each
    // possible allocation has one third of that probability.
    const distributions = (own === 2
      ? [[1, 1], [2, 1], [1, 2]]
      : [[1, 1], [1, 1], [1, 1], [2, 1], [1, 2], [2, 2]])
      .filter(([left, right]) => left + right <= unseen.length);
    if (!distributions.length) return 0;
    let wins = 0;
    let trials = 0;
    while (trials < 160 && performance.now() < deadline) {
      const [left, right] = distributions[Math.floor(Math.random() * distributions.length)];
      const ranks = shuffle(unseen).slice(0, left + right);
      const bombs = [ranks.slice(0, left), ranks.slice(left)].map(group => pool.filter(c => group.includes(c.rank)));
      const loose = pool.filter(card => !ranks.includes(card.rank));
      const deal = completeDeal(loose, bombs, [extras]);
      if (!deal) continue;
      const sample = [hand.concat(deal.bottom), ...deal.hands];
      // Rotate the prospective landlord to seat zero and play out the whole deal.
      const cache = new Map();
      const candidates = cards => {
        if (!cache.has(cards)) cache.set(cards, strategyCandidates(cards));
        return cache.get(cards);
      };
      const sizes = sample.map(cards => cards.length);
      const leads = computerOptions(sample[0], candidates(sample[0]), sizes, 0, null, 0);
      const first = rankComputerMoves(leads, sizes, 0, null, 0)[0].move;
      const result = estimateOutcome(sample, 0, first, null, 0, candidates, deadline);
      if (result === null) break;
      wins += result;
      trials++;
      if (trials >= 32 && Math.abs(wins / trials - .55) > .24) break;
    }
    return trials ? wins / trials : 0;
  }

  function shouldAIClaimLandlord(hand, phase, multiplier, budget) {
    const threshold = phase === 'bidding' ? .50 : multiplier > 1 ? .62 : .56;
    return estimateLandlordWinRate(hand, budget) >= threshold;
  }

  const LANDLORD_LONG_HAND = 8;

  function rankComputerMoves(options, counts, index, lead, landlord) {
    const next = nextPlayer(index);
    const farmer = index !== landlord;
    const guard = next === landlord;
    const teammateLeading = farmer && lead && lead.player !== landlord;
    const urgent = lead && !teammateLeading && counts[lead.player] <= 3;
    const value = move => {
      if (!move) {
        if (teammateLeading) {
          if (guard && counts[landlord] === lead.combo.length && counts[landlord] <= 2) return -25;
          return !guard || counts[lead.player] <= 2 || counts[landlord] >= LANDLORD_LONG_HAND ? 40 : 6;
        }
        if (urgent) return -40;
        return farmer && !guard ? 0 : -9;
      }
      if (move.cards.length === counts[index]) return 1000;
      const { length, main, chain } = move.combo;
      const bomb = bombStrength(move.combo);
      let score = length * 4 + (chain > 1 ? 4 : 0) - main * .65 - bomb * 15 - (move.wildRank ? 4 : 0);
      if (teammateLeading && bomb) score -= 20;
      if (guard && lead && counts[landlord] === lead.combo.length && counts[landlord] <= 2) {
        score += bomb ? 28 : main * 1.8;
      }
      if (guard && !lead && counts[landlord] <= 2 && length !== counts[landlord] && !bomb) score += 10;
      if (urgent) score += bomb ? 30 : main * .9;
      if (farmer && !guard) {
        // A low lead lets the other farmer finish before the landlord can act.
        if (!lead && counts[next] <= 2 && length === counts[next] && !bomb) score += 48 - main * 2;
        if (lead?.player === landlord && counts[next] <= 2 && !bomb) score += 9;
        return score;
      }
      if (!bomb && counts[next] <= 2 && length === counts[next]) score -= (17 - main) * 1.6;
      if (guard && counts[landlord] < LANDLORD_LONG_HAND && !bomb && length <= 3) {
        // Stop cheap replies, but keep twos and jokers when a king suffices.
        score -= Math.max(0, 13 - main) * 2;
        if (counts[landlord] <= 3) score += main;
      }
      return score;
    };
    return options.map(move => ({ move, value: value(move) })).sort((a, b) => b.value - a.value);
  }

  function canGoOut(hand, previous) {
    if (previous && hand.length !== previous.length && ![2, 4, 5].includes(hand.length)) return false;
    return beats(evaluatePlay(hand, autoWildRank(hand, previous)), previous);
  }

  function limitImmediateExit(options, handSize, lead, next, possibleHands) {
    const immediateLosses = options.map(move => {
      if (move?.cards.length === handSize) return 0;
      // Passing gives the next player a free lead if they played the last hand.
      const previous = move?.combo ?? (lead?.player === next ? null : lead?.combo);
      return possibleHands.filter(hand => canGoOut(hand, previous)).length;
    });
    const fewestLosses = Math.min(...immediateLosses);
    return options.filter((_, index) => immediateLosses[index] === fewestLosses);
  }

  function landlordOptions(options, counts, landlord, lead, hand) {
    // Take a low single when either card can cover it. If only the higher
    // card can play, passing may preserve the only way to regain the lead.
    // A pair, wild pair or rocket can go out together and is exempt.
    if (lead?.combo.type === 'single' && hand.length === 2 &&
        !canGoOut(hand, null) && hand.every(card => card.rank > lead.combo.main)) {
      options = options.filter(Boolean);
    }
    if (!counts.some((count, seat) => seat !== landlord && count === 1)) return options;
    if (lead && lead.combo.type !== 'single') return options;

    // Both farmers get a chance to go out, even if the first one passes.
    const singles = options.filter(move => move?.combo.type === 'single');
    const highest = Math.max(...singles.map(move => move.combo.main));
    if (lead) {
      if (!singles.length) return options;
      return options.filter(move => move && (bombStrength(move.combo) || move.combo.main === highest));
    }

    // A big joker is safe even when a multi-card lead is available.
    const safe = options.filter(move => move.combo.type !== 'single' || move.combo.main === 17);
    return safe.length ? safe : singles.filter(move => move.combo.main === highest);
  }

  function hasBombFollowUp(hand, bomb) {
    const used = new Set(bomb.cards.map(card => card.id));
    const remaining = hand.filter(card => !used.has(card.id));
    if (canGoOut(remaining, null)) return true;

    // Keep control with another bomb or a high single/pair, then finish.
    // A lone high card among several disconnected singles is not enough.
    return strategyCandidates(remaining).some(move => {
      const { type, main } = move.combo;
      if (!bombStrength(move.combo) && !((type === 'single' || type === 'pair') && main >= 15)) return false;
      return canGoOut(remaining.filter(card => !move.cards.includes(card)), null);
    });
  }

  // Rare finishing bombs may be absent from a small random sample. Check
  // feasibility against unplayed bottom cards without changing rollout weights.
  function finishingThreats(observer, size) {
    const freeLead = game.lead?.player === game.landlord;
    if (!freeLead && ![1, 2, 4, 5].includes(size)) return [];
    const seen = new Set([...game.playedIds, ...game.players[observer].hand.map(c => c.id)]);
    const unseen = createDeck().filter(c => !seen.has(c.id));
    const fixed = game.bottom.filter(c => !seen.has(c.id));
    const fixedIds = new Set(fixed.map(c => c.id));
    const wild = unseen.filter(c => c.wild);
    const threats = [];
    if (size === 1) {
      for (const c of unseen) if (!c.wild) threats.push([c]);
    } else {
      if (size === 2) threats.push(unseen.filter(c => c.joker));
      for (let rank = 3; rank <= 15; rank++) {
        const group = unseen.filter(c => c.rank === rank)
          .sort((a,b) => Number(fixedIds.has(b.id)) - Number(fixedIds.has(a.id)));
        if (group.length >= size) threats.push(group.slice(0, size));
        if (wild.length && group.length >= size - 1) threats.push(group.slice(0, size - 1).concat(wild));
      }
    }
    // A second pass returns the lead. A rare triple with a kicker or four
    // with two can then finish even though it could not beat the current play.
    if (freeLead && [4, 6].includes(size)) {
      const core = size === 4 ? 3 : 4;
      for (let rank = 3; rank <= 15; rank++) {
        const group = unseen.filter(c => c.rank === rank).concat(wild);
        if (group.length < core) continue;
        const cards = group.slice(0, core);
        const wings = unseen.filter(c => c.rank !== rank && !cards.includes(c))
          .sort((a,b) => Number(fixedIds.has(b.id)) - Number(fixedIds.has(a.id)));
        cards.push(...wings.slice(0, size - core));
        if (canGoOut(cards, null)) threats.push(cards);
      }
    }
    return threats.filter(cards => cards.length === size && fixed.every(c => cards.some(x => x.id === c.id)));
  }

  // A partner owns the trick until we can finish or lower the risk of
  // an immediate landlord exit. In particular, do not let the rollout
  // search take over a trick after the landlord has already passed.
  function partnerHasControl(counts, index, lead, landlord) {
    if (!lead || index === landlord || lead.player === landlord) return false;
    if (nextPlayer(index) !== landlord) return true;
    const size = counts[landlord];
    return size !== lead.combo.length && ![2, 4, 5].includes(size);
  }

  // The rollouts have counts and public plays only. Never give a simulated
  // guard the sampled landlord hand as an oracle.
  function farmerOptions(options, counts, index, lead, landlord, batch) {
    const next = nextPlayer(index);
    const partner = 3 - index - landlord;
    const defendingPartner = lead?.player === partner;
    if (partnerHasControl(counts, index, lead, landlord)) return [null];
    if (next === landlord && batch?.hands.length && (counts[landlord] <= 6 || defendingPartner)) {
      const possible = batch.hands.map(hands => hands[landlord]);
      if (!batch.exact) possible.push(...finishingThreats(index, counts[landlord]));
      options = limitImmediateExit(options, counts[index], lead, landlord, possible);
    }
    // If passing survives the same immediate-loss filter, there is no
    // defensive gain from overtaking. Do not spend a bomb just to lead.
    if (defendingPartner && batch && options.includes(null)) return [null];
    if (next === partner && batch?.exact && batch.hands.length && counts[partner] <= 5) {
      const feeds = options.filter(move => batch.hands.every(hands =>
        canGoOut(hands[partner], move?.combo ?? (lead?.player === partner ? null : lead?.combo))));
      if (feeds.length) return feeds;
    }
    return options;
  }

  function canReply(hand, combo) {
    return strategyCandidates(hand).some(move => beats(move.combo, combo));
  }

  // Declining a cheap single/pair against an opponent is weak evidence.
  // Reconstruct cards played since the pass. Never exclude a possible deal.
  function likelihood(hands, observer) {
    const history = game.history || [];
    const ranks = hands.map(hand => hand.map(c => c.rank));
    let weight = 1;
    for (let i = history.length - 1; i >= 0 && i >= history.length - 12; i--) {
      const { seat, played, passed, owner } = history[i];
      if (seat === observer) continue;
      if (played) ranks[seat].push(...played);
      if (!passed || (seat === game.landlord) === (owner === game.landlord)) continue;
      if (passed.type !== 'single' && passed.type !== 'pair') continue;
      const counts = new Uint8Array(18);
      for (const rank of ranks[seat]) counts[rank]++;
      for (let r = passed.main + 1; r <= 14; r++) {
        if (counts[r] === passed.length) {
          weight *= .75;
          break;
        }
      }
    }
    return Math.max(.25, weight);
  }

  // Reconstruct each original hand using printed ranks (never the wild's
  // declared rank). shuffleForDeal reserves one or two fours per seat and
  // never puts a card of a reserved rank in the bottom.
  function dealFilter() {
    const played = [0,1,2].map(() => new Uint8Array(18));
    let total = 0;
    for (const { seat, played: cards } of game.history || []) {
      if (!cards) continue;
      for (const rank of cards) played[seat][rank]++;
      total += cards.length;
    }
    if (total !== game.playedIds.size) return null;
    const bottom = new Uint8Array(18);
    for (const card of game.bottom) bottom[card.rank]++;
    return hands => {
      let bombs = 0;
      for (let seat = 0; seat < 3; seat++) {
        const ranks = played[seat].slice();
        for (const card of hands[seat]) ranks[card.rank]++;
        let fours = 0;
        for (let r = 3; r <= 15; r++) {
          if (bottom[r] && ranks[r] + (seat === game.landlord ? 0 : bottom[r]) >= 4) return false;
          if (ranks[r] === 4) fours++;
        }
        if (fours < 1 || fours > 2) return false;
        bombs += fours;
      }
      return bombs <= 5;
    };
  }

  function sampleHiddenHands(observer, count) {
    // Only the acting player's hand and previously seen cards are fixed.
    const known = game.players.map((player, index) => index === observer ? [...player.hand] : []);
    const accountedFor = new Set([...game.playedIds, ...known.flat().map(card => card.id)]);
    for (const card of game.bottom) {
      if (accountedFor.has(card.id)) continue;
      known[game.landlord].push(card);
      accountedFor.add(card.id);
    }
    const pool = createDeck().filter(card => !accountedFor.has(card.id));
    const missing = game.players.map((player, index) => player.hand.length - known[index].length);
    const unknown = [0, 1, 2].filter(index => missing[index] > 0);
    if (unknown.length <= 1) {
      if (unknown.length) known[unknown[0]].push(...pool);
      return { hands: [known], exact: true };
    }
    if (pool.length <= 10) {
      const consistent = dealFilter();
      const [first, second] = unknown;
      const samples = [];
      for (let mask = 0; mask < (1 << pool.length); mask++) {
        const firstCards = pool.filter((_, index) => mask & (1 << index));
        if (firstCards.length !== missing[first]) continue;
        const secondCards = pool.filter((_, index) => !(mask & (1 << index)));
        const sample = [...known];
        sample[first] = known[first].concat(firstCards);
        sample[second] = known[second].concat(secondCards);
        if (!sample.some(hand => wouldStrandWild(hand, []))) samples.push(sample);
      }
      const legal = consistent ? samples.filter(consistent) : samples;
      return { hands: legal.length ? legal : samples, exact: true };
    }
    // The deal distributes whole bombs. Keep some unseen fours together in
    // samples, while allowing split ranks and respecting the public bottom cards.
    const groups = new Map();
    for (const card of pool) {
      if (!groups.has(card.rank)) groups.set(card.rank, []);
      groups.get(card.rank).push(card);
    }
    const fours = [...groups.values()].filter(group => group.length === 4);
    // Never reserve a third complete four for a player who has already
    // shown two. A wild bomb does not prove ownership of all four cards.
    const shown = [0, 0, 0];
    for (const { seat, played } of game.history || []) {
      if (!played || played.length < 4) continue;
      const ranks = new Uint8Array(18);
      for (const r of played) if (++ranks[r] === 4) shown[seat]++;
    }
    const samples = Array.from({ length: count }, () => {
      const hands = known.map(hand => [...hand]);
      const slots = [...missing];
      const reserved = new Set();
      const assigned = [...shown];
      for (const group of shuffle(fours)) {
        if (Math.random() < .45) continue;
        const seats = unknown.filter(seat => slots[seat] >= 4 && assigned[seat] < 2);
        if (!seats.length) break;
        const seat = seats[Math.floor(Math.random() * seats.length)];
        hands[seat].push(...group);
        slots[seat] -= 4;
        assigned[seat]++;
        reserved.add(group[0].rank);
      }
      const loose = shuffle(pool.filter(card => !reserved.has(card.rank)));
      for (const seat of unknown) hands[seat].push(...loose.splice(0, slots[seat]));
      return hands;
    });
    const valid = samples.filter(hands => !hands.some(hand => wouldStrandWild(hand, [])));
    const likely = valid.filter(hands => Math.random() < likelihood(hands, observer));
    return { hands: likely.length ? likely : valid, exact: false };
  }

  function twoBombFinish(hand, options, counts, index, lead, landlord) {
    if (![6, 8, 10].includes(hand.length)) return null;
    if (lead && index !== landlord && lead.player !== landlord) return null;
    const ranks = new Uint8Array(18);
    for (const card of hand) ranks[card.rank]++;
    const rocket = ranks[16] && ranks[17];
    const naturalFours = ranks.filter(n => n === 4).length;
    const wildFour = rocket && !naturalFours && ranks[0] && ranks.includes(3);
    const fours = naturalFours + Number(wildFour);
    const spare = hand.length - fours * 4 - rocket * 2;
    if (fours + rocket !== 2 || spare > 2) return null;
    const opponents = counts.filter((_, seat) => (seat === landlord) !== (index === landlord));

    // Lead the spare pair before either bomb. Otherwise a rocket followed
    // by four-with-two spends the four without earning its multiplier.
    if (spare === 2) {
      if (opponents.some(n => n <= 5)) return null;
      return options.find(move => move.combo.type === 'pair' && ranks[move.combo.main] === 2) ?? null;
    }

    // A four-card opponent could go out by countering the smaller bomb.
    const strongestFirst = opponents.includes(4);
    let first = null;
    for (const move of options) {
      if (!bombStrength(move.combo)) continue;
      if (!first || (strongestFirst ? beats(move.combo, first.combo) : beats(first.combo, move.combo))) first = move;
    }
    return first;
  }

  function estimateOutcome(sample, observer, firstMove, startingLead, landlord, candidatesFor, deadline) {
    const hands = [...sample];
    let jokersLeft = hands.reduce((n, hand) => n + hand.filter(card => card.joker).length, 0);
    let current = observer;
    let lead = startingLead;
    let move = firstMove;
    // At most two passes can occur between plays that remove cards.
    const maxTurns = 3 * hands.reduce((sum, hand) => sum + hand.length, 0);
    for (let turn = 0; turn < maxTurns; turn++) {
      if (performance.now() >= deadline) return null;
      if (move) {
        const used = new Set(move.cards.map(card => card.id));
        for (const card of move.cards) if (card.joker) jokersLeft--;
        hands[current] = hands[current].filter(card => !used.has(card.id));
        if (!hands[current].length) return Number((current === landlord) === (observer === landlord));
        lead = { player: current, combo: move.combo };
      }
      current = nextPlayer(current);
      if (lead?.player === current) lead = null;
      let options = candidatesFor(hands[current]).filter(candidate => beats(candidate.combo, lead?.combo));
      if (!options.length && !lead) break;
      const counts = hands.map(hand => hand.length);
      if (options.some(candidate => candidate.cards.length === counts[current])) return Number((current === landlord) === (observer === landlord));
      options = counterbombs(options, counts, current, lead, landlord);
      move = twoBombFinish(hands[current], options, counts, current, lead, landlord);
      if (move) continue;
      const replies = computerOptions(hands[current], options, counts, current, lead, landlord, jokersLeft === 0);
      if (lead) replies.push(null);
      const choices = current === landlord
        ? landlordOptions(replies, counts, landlord, lead, hands[current])
        : farmerOptions(replies, counts, current, lead, landlord);
      move = rankComputerMoves(choices, counts, current, lead, landlord)[0].move;
    }
    return .5;
  }

  function preferIntactBombs(hand, options) {
    const counts = new Uint8Array(18);
    for (const card of hand) counts[card.rank]++;
    const hasRocket = counts[16] && counts[17];
    const intact = options.filter(({ cards, combo }) => {
      if (cards.length === hand.length || bombStrength(combo)) return true;
      // A triple plus the wild is also a bomb, even when played with wings.
      if (combo.type === 'fourTwo' && combo.wildRank === combo.main) return false;
      return !cards.some(card => counts[card.rank] === 4 || (hasRocket && card.joker));
    });
    return intact.length ? intact : options;
  }

  function spendsReserve(move, fours) {
    if (move.wildRank) return fours > 0 || move.combo.type === 'bomb';
    return fours === 1 && move.combo.type === 'bomb';
  }

  function saveTopTwo(hand, options, lead) {
    const two = options.find(move => move.combo.type === 'single' && move.combo.main === 15);
    if (!two) return options;
    const remaining = hand.filter(card => card.id !== two.cards[0].id);
    if (canGoOut(remaining, null)) return options;
    const alternatives = options.filter(move => move !== two);
    if (!lead) {
      // Don't spend a bomb just to keep the highest single.
      return alternatives.some(move => !bombStrength(move.combo)) ? alternatives : options;
    }
    // Winning the trick for a small pair alone leaves the loose singles exposed.
    const strongLead = strategyCandidates(remaining).some(({ combo }) =>
      combo.length >= 5 && combo.length * 2 >= remaining.length && !bombStrength(combo));
    if (strongLead) return options;
    return alternatives.filter(move => !bombStrength(move.combo) || hasBombFollowUp(hand, move));
  }

  // Against an ordinary landlord bomb, save the wild when any natural four
  // already wins. Only compare legal replies, and leave late
  // counterbombs available when the landlord could finish with a bomb.
  function counterbombs(options, counts, index, lead, landlord) {
    if (lead?.player !== landlord || lead.combo.type !== 'bomb' ||
        counts[index] < 8 || counts[landlord] <= 5) return options;
    if (!options.some(move => move.combo.type === 'bomb' && !move.wildRank)) return options;
    return options.filter(move => !move.wildRank);
  }

  function computerOptions(hand, options, counts, index, lead, landlord, jokersOut = false) {
    let intact = preferIntactBombs(hand, options);
    const next = nextPlayer(index);
    const canFeedPartner = index !== landlord && next !== landlord && counts[next] <= 2;
    if (!lead && !canFeedPartner && counts.some((n, seat) =>
      n === 2 && (seat === landlord) !== (index === landlord))) {
      // A longer lead cannot be answered by a single or a finishing pair.
      // Keep a farmer's low lead available when the partner can go out first.
      const long = intact.filter(move => move.combo.length > 2 && !bombStrength(move.combo));
      if (long.length) intact = long;
    }
    const threatened = counts.some((count, seat) =>
      (seat === landlord) !== (index === landlord) && count <= 4);
    if (jokersOut && !threatened) intact = saveTopTwo(hand, intact, lead);
    if (!hand.some(card => card.wild)) return intact;
    const ranks = new Uint8Array(18);
    let fours = 0;
    for (const card of hand) if (++ranks[card.rank] === 4) fours++;

    // A ready pair keeps both the wild and every potential bomb intact.
    // Only compare legal replies, so a lower pair never blocks a wild one.
    if (lead?.combo.type === 'pair' && (fours || ranks.includes(3))) {
      const readyPair = move => move.combo.type === 'pair' && !move.wildRank && ranks[move.combo.main] === 2;
      if (intact.some(readyPair)) {
        intact = intact.filter(move => move.combo.type !== 'pair' || readyPair(move));
      }
    }

    // Keep the last natural four and the wild together. In the endgame
    // allow a counterbomb, preferring a natural four over a wild bomb.
    const early = hand.length > 7 && !threatened;
    const saved = intact.filter(move => !spendsReserve(move, fours));
    // Retaining the last bomb should not erase every legal counter.
    if (early && lead?.player === landlord && bombStrength(lead.combo)) {
      return intact.filter(move => !move.wildRank || move.combo.type === 'doubleBomb');
    }
    if (lead ? early : saved.length) return saved;
    if (intact.some(move => !move.wildRank && move.combo.type === 'bomb')) {
      return intact.filter(move => move.combo.type !== 'bomb' || !move.wildRank);
    }
    return intact;
  }

  // Compare both orders of a two-play finish. Count each possible landlord
  // hand once per deal, even when several suits can beat the same move.
  function scoreFinishes(ranked, hand, samples, landlord) {
    const closers = ranked.filter(({ move }) => move &&
      canGoOut(hand.filter(c => !move.cards.includes(c)), null));
    if (!closers.length || !samples.hands.length) return;
    const byRanks = new Map();
    const replies = samples.hands.map(deal => {
      const cards = deal[landlord];
      const key = cards.map(c => c.rank).sort().join(',');
      if (!byRanks.has(key)) byRanks.set(key, strategyCandidates(cards));
      return byRanks.get(key);
    });
    for (const entry of closers) {
      const safe = replies.filter(list => !list.some(r => beats(r.combo, entry.move.combo))).length;
      entry.value += 100 * safe / replies.length;
      if (samples.exact && safe === replies.length) entry.secure = true;
    }
    ranked.sort((a, b) => b.value - a.value);
  }

  function searchBudget(index, counts, options, lead) {
    if (!game.playedIds.size) return 650;
    const underPressure = counts.some((count, seat) =>
      (seat === game.landlord) !== (index === game.landlord) && count <= 4);
    if (underPressure && options.length >= 5) return SEARCH_MS;
    if (underPressure || counts[index] <= 5) return 1200;
    if (options.length <= 3) return 750;
    if (lead && bombStrength(lead.combo)) return 1000;
    return lead ? 700 : 900;
  }

  function chooseAIPlay(playerIndex, budget = 65) {
    const started = performance.now();
    const hand = game.players[playerIndex].hand;
    const lead = game.lead;
    if (hand.length === 6 && hand.filter(c => c.joker).length === 2 && canGoOut(hand, lead?.combo)) {
      const wildRank = autoWildRank(hand, lead?.combo);
      return { cards: hand, wildRank, combo: evaluatePlay(hand, wildRank) };
    }
    let options = strategyCandidates(hand, { varyWings: true, preferLoose: true }).filter(candidate => beats(candidate.combo, lead?.combo));
    if (!options.length) return null;
    const winner = options.find(candidate => candidate.cards.length === hand.length);
    if (winner) return winner;
    const counts = game.players.map(player => player.hand.length);
    const landlord = game.landlord;
    options = counterbombs(options, counts, playerIndex, lead, landlord);
    if (partnerHasControl(counts, playerIndex, lead, landlord)) return null;
    const farmer = playerIndex !== landlord;
    const partner = farmer ? 3 - playerIndex - landlord : null;
    const closing = farmer && hand.length <= 8 && (!lead || lead.player === landlord);
    const tactical = farmer && (counts[landlord] <= 6 || counts[partner] <= 2);
    if (!tactical) {
      const finish = twoBombFinish(hand, options, counts, playerIndex, lead, landlord);
      if (finish) return finish;
    }
    const jokersOut = game.playedIds.has('joker-small') && game.playedIds.has('joker-big');
    const preferred = computerOptions(hand, options, counts, playerIndex, lead, landlord, jokersOut);
    if (!tactical) {
      // Only relax reserve rules when the extra play really leaves one hand.
      options = closing ? options.filter(move => preferred.includes(move) ||
        canGoOut(hand.filter(c => !move.cards.includes(c)), null)) : preferred;
    }
    if (lead) options.push(null);
    if (options.length === 1) return options[0];

    const samples = sampleHiddenHands(playerIndex, budget === SEARCH_MS ? 32 : 12);
    options = farmer ? farmerOptions(options, counts, playerIndex, lead, landlord, samples)
      : landlordOptions(options, counts, landlord, lead, hand);
    if (options.length === 1) return options[0];
    const ranked = rankComputerMoves(options, counts, playerIndex, lead, game.landlord);
    if (tactical) {
      const next = nextPlayer(playerIndex);
      for (const entry of ranked) {
        const move = entry.move;
        if (move && !preferred.includes(move)) entry.value -= 12;
        if (!closing && move && bombStrength(move.combo) && samples.exact && samples.hands.length &&
            canGoOut(hand.filter(c => !move.cards.includes(c)), null) &&
            samples.hands.every(h => !canReply(h[landlord], move.combo))) entry.value += 160;
        if (next === partner && samples.hands.length && counts[partner] <= 3) {
          const previous = move?.combo ?? (lead?.player === partner ? null : lead?.combo);
          const wins = samples.hands.filter(h => canGoOut(h[partner], previous)).length;
          entry.value += 110 * wins / samples.hands.length;
        }
      }
      ranked.sort((a, b) => b.value - a.value);
    }
    if (closing) {
      scoreFinishes(ranked, hand, samples, landlord);
      const secure = ranked.find(entry => entry.secure);
      if (secure) return secure.move;
    }
    const limit = Math.min(budget, searchBudget(playerIndex, counts, options, lead));
    if (limit <= 0 || !samples.hands.length) return ranked[0].move;
    // Only search perfect information when the public evidence determines all hands.
    if (samples.exact && samples.hands.length === 1 && counts.reduce((a,b) => a+b) <= 10) {
      const win = forcedWin(samples.hands[0], ranked, playerIndex, started + limit / 2);
      if (win) return win.move;
    }
    return searchMoves(ranked, samples, playerIndex, started + limit);
  }

  function forcedWin(initial, ranked, root, deadline) {
    const memo = new Map();
    const timeout = Symbol();
    const ally = seat => (seat === game.landlord) === (root === game.landlord);
    function visit(hands, seat, lead, move) {
      if (performance.now() >= deadline) throw timeout;
      if (move) {
        if (move.cards.length === hands[seat].length) return ally(seat);
        hands = hands.slice();
        hands[seat] = hands[seat].filter(c => !move.cards.includes(c));
        lead = { player: seat, combo: move.combo };
      }
      const next = nextPlayer(seat);
      if (lead?.player === next) lead = null;
      const key = JSON.stringify([next, lead, hands.map(h => h.map(c => c.rank))]);
      if (memo.has(key)) return memo.get(key);
      const hand = hands[next];
      const want = ally(next);
      if (canGoOut(hand, lead?.combo)) return want;
      // Enumerate subsets so even unusual wings and split bombs are considered.
      for (let mask = 1; mask < (1 << hand.length) - 1; mask++) {
        const cards = hand.filter((_, i) => mask & (1 << i));
        if (wouldStrandWild(hand, cards)) continue;
        const wild = cards.some(c => c.wild);
        for (let rank = wild ? 3 : 0; rank <= (wild ? 15 : 0); rank++) {
          const combo = evaluatePlay(cards, rank, hand.length);
          if (beats(combo, lead?.combo) && visit(hands, next, lead, { cards, combo }) === want) {
            memo.set(key, want);
            return want;
          }
        }
      }
      const result = lead ? visit(hands, next, lead, null) : !want;
      memo.set(key, result);
      return result;
    }
    try {
      return ranked.find(({ move }) => visit(initial, root, game.lead, move));
    } catch (error) {
      if (error !== timeout) throw error;
    }
  }

  function searchMoves(ranked, batch, index, deadline) {
    // Equivalent suits leave the same hand. Different kickers and wild ranks matter.
    const trials = [];
    const seen = new Set();
    for (const { move } of ranked) {
      const key = move ? [move.wildRank, ...move.cards.map(card => card.rank).sort()].join(',') : 'pass';
      if (seen.has(key)) continue;
      seen.add(key);
      trials.push(move);
    }
    if (trials.length === 1) return trials[0];

    const wins = trials.map(() => 0);
    let completed = 0;
    let exhausted = false;
    const cache = new Map();
    const candidatesFor = cards => {
      const key = cards.map(card => card.id).sort().join(',');
      if (!cache.has(key)) cache.set(key, strategyCandidates(cards));
      return cache.get(key);
    };
    search: while (performance.now() < deadline) {
      for (const sample of batch.hands) {
        // Compare all plays against the same deal. Discard interrupted comparisons.
        const outcomes = [];
        for (const move of trials) {
          const result = estimateOutcome(sample, index, move, game.lead, game.landlord, candidatesFor, deadline);
          if (result === null) break search;
          outcomes.push(result);
        }
        const weight = batch.exact ? likelihood(sample, index) : 1;
        outcomes.forEach((outcome, i) => { wins[i] += outcome * weight; });
        completed++;
        if (cache.size > 512) cache.clear();
      }
      if (batch.exact) {
        exhausted = true;
        break;
      }
      // Stop early when one move has a clear lead over all alternatives.
      if (completed >= 32) {
        const [first, second] = [...wins].sort((a, b) => b - a);
        if (first - second > 3 * Math.sqrt(completed)) break;
        if (wins.every(score => score === completed || score === 0)) break;
        if (completed >= 128 && second === completed) break;
      }
      batch = sampleHiddenHands(index, 32);
    }
    return pickMove(trials, wins, completed, exhausted);
  }

  function pickMove(trials, wins, completed, exact) {
    const bestWins = Math.max(...wins);
    let best = trials[wins.indexOf(bestWins)];
    if (!best || !bombStrength(best.combo) || game.lead?.player !== game.landlord) return best;

    // Keep a stronger counterbomb when sampled win rates are within two points.
    // Only accept ties in exhaustive searches or when a bomb could end the game.
    const landlordCount = game.players[game.landlord].hand.length;
    const margin = exact || landlordCount <= 5 ? 0 : completed * .02;
    for (let i = 0; i < trials.length; i++) {
      const move = trials[i];
      if (!move || !bombStrength(move.combo) || bestWins - wins[i] > margin) continue;
      if (beats(best.combo, move.combo)) best = move;
    }
    return best;
  }

  return { decide, shouldAIClaimLandlord, preferIntactBombs, spendsReserve, SEARCH_MS, BID_SEARCH_MS };
}
if (typeof module !== 'undefined' && module.exports) module.exports = createStrategy;
