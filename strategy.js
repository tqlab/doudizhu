// Self-contained so the same policy runs in the inline worker and headless tests.
function createStrategy(rules) {
  'use strict';
  const { BOMB_RULES, createDeck, shuffle, completeDeal, nextPlayer, strategyCandidates, evaluatePlay, autoWildRank, beats, bombStrength, wouldStrandWild } = rules;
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

  function inferHands(position, index, count = 32) {
    game = position;
    try {
      return buildModel(index)(count);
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

  const LONG_HAND = 8;

  function opponentsHaveAtLeast(counts, index, landlord, minimum) {
    return counts.every((size, seat) =>
      (seat === landlord) === (index === landlord) || size >= minimum);
  }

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
          return !guard || counts[lead.player] <= 2 || counts[landlord] >= LONG_HAND ? 40 : 6;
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
      if (guard && counts[landlord] < LONG_HAND && !bomb && length <= 3) {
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
    if (!freeLead && game.lead?.combo.length !== size && ![1, 2, 4, 5].includes(size)) return [];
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
    // Include rare pair attachments when a sample misses a possible finish.
    if ((size === 5 || size === 8) && (freeLead || game.lead?.combo.length === size)) {
      const type = size === 5 ? 'triplePair' : 'fourTwoPairs';
      const pool = [...fixed, ...unseen.filter(c => !fixedIds.has(c.id))];
      for (const move of strategyCandidates(pool)) {
        if (move.combo.type === type) threats.push(move.cards);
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
    if (next === landlord && batch?.hands.length && (counts[landlord] <= 6 || counts[landlord] === 8 || defendingPartner)) {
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
    for (let i = history.length - 1; i >= 0; i--) {
      const { seat, played, passed, owner } = history[i];
      if (seat === observer) continue;
      if (played) ranks[seat].push(...played);
      if (!passed || (seat === game.landlord) === (owner === game.landlord)) continue;
      if (passed.type !== 'single' && passed.type !== 'pair') continue;
      const counts = new Uint8Array(18);
      for (const rank of ranks[seat]) counts[rank]++;
      for (let r = passed.main + 1; r <= 14; r++) {
        if (counts[r] === passed.length) {
          weight *= 1 - .25 / (1 + (history.length - 1 - i) / 12);
          break;
        }
      }
    }
    // A smaller bomb followed by exactly four cards is consistent with
    // saving a stronger bomb to finish. Treat this as soft evidence only.
    const last = game.lead;
    if (last?.player === game.landlord && last.combo.type === 'bomb' &&
        observer !== game.landlord && hands[game.landlord].length === 4) {
      const rest = hands[game.landlord];
      const combo = evaluatePlay(rest, autoWildRank(rest, last.combo));
      if (combo?.type === 'bomb' && beats(combo, last.combo)) weight *= 2;
    }
    return Math.max(.25, weight);
  }

  // Everything in this model belongs to one decision in one deal. Rebuild
  // from public plays, including split fours and the printed rank of the wild.
  function buildModel(observer, exactLimit = 256) {
    const known = game.players.map((p, i) => i === observer ? [...p.hand] : []);
    const seen = new Set([...game.playedIds, ...known[observer].map(c => c.id)]);
    const bottom = new Uint8Array(18);
    for (const card of game.bottom) {
      bottom[card.rank]++;
      if (seen.has(card.id)) continue;
      known[game.landlord].push(card);
      seen.add(card.id);
    }
    const pool = createDeck().filter(c => !seen.has(c.id));
    const [a, b] = [0, 1, 2].filter(i => i !== observer);
    const slots = game.players[a].hand.length - known[a].length;
    const ranks = known.map(hand => {
      const counts = new Uint8Array(18);
      for (const c of hand) counts[c.rank]++;
      return counts;
    });
    let recorded = 0;
    for (const {seat, played} of game.history || []) {
      if (!played) continue;
      for (const r of played) ranks[seat][r]++;
      recorded += played.length;
    }
    const complete = recorded === game.playedIds.size;
    const ownFours = ranks[observer].filter(n => n === 4).length;
    const groups = Array.from({length: 18}, () => []);
    for (const card of pool) groups[card.rank].push(card);

    // Relative prior of a particular physical deal. shuffleForDeal picks
    // 3/4/5 reserved ranks uniformly, then assigns ranks and loose cards.
    // The later hand-quality selection makes this an approximation.
    const choose = [[1],[1,1],[1,2,1],[1,3,3,1],[1,4,6,4,1]];
    const extra = (k, n) => 2 / ((13-k) * n) * (55-4*k) * (54-4*k) *
      (53-4*k) * (52-4*k) / (13*12*11*10);
    const fourth = extra(3, 3);
    const prior = [0,0,0,1,fourth,fourth * extra(4, 1)];

    // Count valid continuations for each rank allocation. Sampling by their
    // mass avoids rejection loops when only a few distributions are legal.
    function build(strict) {
      const memo = new Map();
      const buckets = [];
      let initialA = 0, initialB = 0;
      for (let r = 3; r <= 15; r++) {
        if (!groups[r].length) {
          if (ranks[a][r] === 4) initialA++;
          if (ranks[b][r] === 4) initialB++;
        }
      }
      for (let r = 0; r < groups.length; r++) {
        const cards = groups[r];
        if (!cards.length) continue;
        const choices = [];
        for (let n = 0; n <= cards.length; n++) {
          const left = ranks[a][r] + n, right = ranks[b][r] + cards.length - n;
          if (strict && bottom[r] && (left + (a === game.landlord ? 0 : bottom[r]) >= 4 ||
              right + (b === game.landlord ? 0 : bottom[r]) >= 4)) continue;
          choices.push({ n, copies: choose[cards.length][n],
            fa: Number(strict && left === 4), fb: Number(strict && right === 4) });
        }
        buckets.push({cards, choices});
      }
      function visit(i, remaining, fa, fb) {
        if (remaining < 0 || (strict && (fa > 2 || fb > 2))) return null;
        if (i === buckets.length) {
          if (remaining || (strict && (!fa || !fb || fa + fb + ownFours > 5))) return null;
          return {mass: strict ? prior[fa+fb+ownFours] : 1, size: 1};
        }
        const key = ((i * 22 + remaining) * 3 + fa) * 3 + fb;
        if (memo.has(key)) return memo.get(key);
        const node = {mass: 0, size: 0, edges: [], cards: buckets[i].cards};
        for (const choice of buckets[i].choices) {
          const child = visit(i+1, remaining-choice.n, fa+choice.fa, fb+choice.fb);
          if (!child) continue;
          node.mass += child.mass * choice.copies;
          node.size += child.size;
          node.edges.push({...choice, child, until: node.mass});
        }
        memo.set(key, node.mass ? node : null);
        return memo.get(key);
      }
      return visit(0, slots, initialA, initialB);
    }
    // Incomplete replays cannot establish the original bomb distribution.
    const root = (complete && ownFours >= 1 && ownFours <= 2 && build(true)) || build(false);
    const exact = root.size <= exactLimit;
    return count => {
      const hands = [], weights = [];
      const state = known.map(hand => [...hand]);
      function walk(node, copies) {
        if (!node.edges) {
          if (state.some(h => wouldStrandWild(h, []))) return;
          hands.push(state.map(h => [...h]));
          weights.push((exact ? copies * node.mass : 1) * likelihood(state, observer));
          return;
        }
        const draw = exact ? 0 : Math.random() * node.mass;
        for (const edge of node.edges) {
          if (!exact && draw >= edge.until) continue;
          const cards = node.cards;
          for (let i = 0; i < cards.length; i++) state[i < edge.n ? a : b].push(cards[i]);
          walk(edge.child, copies * edge.copies);
          state[a].length -= edge.n;
          state[b].length -= cards.length - edge.n;
          if (!exact) break;
        }
      }
      if (exact) walk(root, 1);
      else for (let i = 0; i < count * 3 && hands.length < count; i++) walk(root, 1);
      const sum = weights.reduce((x,y) => x+y, 0);
      return {hands, exact, weights: weights.map(w => w / sum)};
    };
  }

  function probability(batch, predicate) {
    return batch.hands.reduce((sum, h, i) => sum + (predicate(h, i) ? batch.weights[i] : 0), 0);
  }

  function bombFinish(hand, options, counts, index, lead, landlord, opening) {
    if (hand.length <= 5) return null;
    if (lead && index !== landlord && lead.player !== landlord) {
      // Finish our own eight-card line if a partner covered the opening
      // single or pair. Do not take over unrelated partner leads.
      if (opening?.seat !== index ||
          !['single','pair'].includes(opening.combo?.type) ||
          opening.combo.length + hand.length !== 8) return null;
    }
    // The sole five-card bomb cannot be beaten. If a natural four was
    // reserved as the counter, check whether the wild makes a second bomb.
    const five = options.find(m => m.combo.type === 'doubleBomb' &&
      canGoOut(hand.filter(c => !m.cards.includes(c)), null));
    if (five) return five;
    if (hand.length === 8 && lead?.player === landlord && lead.combo.type === 'bomb' &&
        counts[landlord] > 5 && hand.some(c => c.wild)) {
      return options.find(m => {
        if (m.combo.type !== 'bomb' || m.wildRank) return false;
        const rest = hand.filter(c => !m.cards.includes(c));
        return evaluatePlay(rest, autoWildRank(rest))?.type === 'bomb';
      });
    }
    return null;
  }

  // The wild is in our five-card bomb. Before it comes back to us only
  // a single, a pair, a rocket or a natural four could end the game.
  function safeHeavyLead(exit, options, heavy, counts, index, landlord, rollout) {
    const spare = exit.cards.filter(c => !heavy.cards.includes(c));
    const pair = options.find(m => m.combo.type === 'pair' && m.cards.every(c => spare.includes(c)));
    if (!pair) return exit;
    const single = options.find(m => m.combo.type === 'single' && spare.includes(m.cards[0]) &&
      !pair.cards.includes(m.cards[0]));
    const opponents = [0,1,2].filter(seat =>
      (seat === landlord) !== (index === landlord) && [1,2,4].includes(counts[seat]));
    if (!opponents.length) return pair;
    // Never inspect another player's simulated hand as if it were public.
    if (rollout) return exit;

    // One hidden hand has at most four cards. There are at most C(18,4)
    // rank multisets over the 15 remaining ranks, including the two jokers.
    const batch = buildModel(index, 3060)(0);
    if (!batch.exact || !batch.hands.length) return exit;
    for (const move of [pair, single]) {
      if (move && batch.hands.every(hands =>
        opponents.every(seat => !canGoOut(hands[seat], move.combo)))) return move;
    }
    return exit;
  }

  // A four with attachments pays no bomb multiplier. On a free lead
  // consider shedding the natural pair before spending the bomb.
  function chooseFinish(exit, options, counts, index, lead, landlord, rollout = false) {
    // The same four cards can be a triple with a wild kicker or a bomb.
    if (exit.cards.length === 4 && exit.wildRank) {
      return options.find(m => m.combo.type === 'bomb') ?? exit;
    }
    if (lead) return exit;
    if (exit.combo.type === 'fourTwoPairs') {
      const heavy = options.find(m => m.combo.type === 'doubleBomb');
      return heavy ? safeHeavyLead(exit, options, heavy, counts, index, landlord, rollout) : exit;
    }
    if (exit.cards.length !== 6 || !opponentsHaveAtLeast(counts, index, landlord, LONG_HAND)) return exit;
    // Adjacent ranks can also be classified as an airplane with the wild.
    const bomb = options.find(m => m.combo.type === 'bomb');
    if (!bomb) return exit;
    const pair = options.find(m => m.combo.type === 'pair' && !m.wildRank &&
      m.cards.every(c => !bomb.cards.includes(c)));
    if (!pair) return exit;

    // Unlike the five-card bomb, a four cannot retake a rocket or
    // stronger bomb. Even the combined unseen pool must rule these out.
    if (!rollout) {
      const seen = new Set([...game.playedIds, ...exit.cards.map(c => c.id)]);
      if (canReply(createDeck().filter(c => !seen.has(c.id)), bomb.combo)) return exit;
    }
    return pair;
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

  function estimateOutcome(sample, observer, firstMove, startingLead, landlord, candidatesFor, deadline, stakes = null) {
    let factor = 1;
    let landlordPlays = stakes?.landlordPlays;
    let farmerPlayed = stakes?.farmerPlayed;
    function outcome(winner, last) {
      const won = (winner === landlord) === (observer === landlord);
      if (!stakes) return Number(won);
      const spring = winner === landlord ? !farmerPlayed : landlordPlays === 1;
      return (won ? 1 : -1) * factor * (BOMB_RULES[last.type]?.factor ?? 1) * (spring ? 2 : 1);
    }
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
        if (!hands[current].length) return outcome(current, move.combo);
        if (stakes) {
          factor *= BOMB_RULES[move.combo.type]?.factor ?? 1;
          if (current === landlord) landlordPlays++;
          else farmerPlayed = true;
        }
        lead = { player: current, combo: move.combo };
      }
      current = nextPlayer(current);
      if (lead?.player === current) lead = null;
      let options = candidatesFor(hands[current]).filter(candidate => beats(candidate.combo, lead?.combo));
      if (!options.length && !lead) break;
      const counts = hands.map(hand => hand.length);
      options = counterbombs(options, counts, current, lead, landlord);
      move = bombFinish(hands[current], options, counts, current, lead, landlord);
      if (move) continue;
      const exit = options.find(candidate => candidate.cards.length === counts[current]);
      if (exit) {
        move = chooseFinish(exit, options, counts, current, lead, landlord, true);
        if (move === exit) return outcome(current, exit.combo);
        continue;
      }
      move = twoBombFinish(hands[current], options, counts, current, lead, landlord);
      if (move) continue;
      const replies = computerOptions(hands[current], options, counts, current, lead, landlord, jokersLeft === 0);
      if (lead) replies.push(null);
      const choices = current === landlord
        ? landlordOptions(replies, counts, landlord, lead, hands[current])
        : farmerOptions(replies, counts, current, lead, landlord);
      move = rankComputerMoves(choices, counts, current, lead, landlord)[0].move;
    }
    return stakes ? 0 : .5;
  }

  function preferIntactBombs(hand, options) {
    const counts = new Uint8Array(18);
    for (const card of hand) counts[card.rank]++;
    const hasRocket = counts[16] && counts[17];
    const intact = options.filter(({ cards, combo }) => {
      if (cards.length === hand.length || bombStrength(combo)) return true;
      // A triple plus the wild is also a bomb, even when played with wings.
      if ((combo.type === 'fourTwo' || combo.type === 'fourTwoPairs') && combo.wildRank === combo.main) return false;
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

    // A wild run or pair can use the wild without touching a natural four.
    // Prefer the two-play finish over passing to reserve a five-card bomb.
    const opponentLead = lead && (lead.player === landlord) !== (index === landlord);
    if (fours && (!lead || opponentLead) && !threatened) {
      const closes = intact.filter(m => m.wildRank && !bombStrength(m.combo) &&
        m.cards.length === hand.length - 4 && m.cards.every(c => ranks[c.rank] !== 4));
      if (closes.length) return closes;
    }

    // A ready pair keeps both the wild and every potential bomb intact.
    // Only compare legal replies, so a lower pair never blocks a wild one.
    if (lead?.combo.type === 'pair' && (fours || ranks.includes(3))) {
      const readyPair = move => move.combo.type === 'pair' && !move.wildRank && ranks[move.combo.main] === 2;
      if (intact.some(readyPair)) {
        intact = intact.filter(move => move.combo.type !== 'pair' || readyPair(move));
      }
    }

    // Keep a potential wild bomb on a free lead when there are loose
    // cards to shed. Do not rule out a long run that leaves a single play.
    if (!lead && !fours && ranks.includes(3) && opponentsHaveAtLeast(counts, index, landlord, LONG_HAND)) {
      const loose = m => !m.wildRank && !bombStrength(m.combo) &&
        m.cards.every(c => ranks[c.rank] < 3);
      if (intact.some(loose)) {
        return intact.filter(m => loose(m) || m.combo.chain > 1 ||
          (bombStrength(m.combo) && canGoOut(hand.filter(c => !m.cards.includes(c)), null)));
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
      const safe = probability(samples, (_, i) => !replies[i].some(r => beats(r.combo, entry.move.combo)));
      entry.value += 100 * safe;
      if (samples.exact && safe >= 1 - 1e-10) entry.secure = true;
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
    const counts = game.players.map(player => player.hand.length);
    const landlord = game.landlord;
    options = counterbombs(options, counts, playerIndex, lead, landlord);
    const bombExit = bombFinish(hand, options, counts, playerIndex, lead, landlord, game.history?.at(-3));
    if (bombExit) return bombExit;
    if (winner) return chooseFinish(winner, options, counts, playerIndex, lead, landlord);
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
      const reserveWild = !lead && hand.some(c => c.wild) && opponentsHaveAtLeast(counts, playerIndex, landlord, LONG_HAND);
      options = closing ? options.filter(move => {
        if (preferred.includes(move)) return true;
        if (reserveWild && ['fourTwo','fourTwoPairs','tripleSingle','triplePair'].includes(move.combo.type)) return false;
        return canGoOut(hand.filter(c => !move.cards.includes(c)), null);
      }) : preferred;
    }
    if (lead) options.push(null);
    if (options.length === 1) return options[0];

    // If a landlord bomb leaves four cards, a counter can postpone the
    // loss by just one turn and multiply it. Compare passing too, before
    // immediate-exit pruning. Already accrued stakes cancel on both sides.
    const risk = farmer && lead?.player === landlord && bombStrength(lead.combo) && counts[landlord] === 4;
    const draw = buildModel(playerIndex);
    const samples = draw(budget === SEARCH_MS ? 32 : 12);
    if (risk && samples.hands.length) {
      const partnerNext = nextPlayer(playerIndex) === partner;
      if (partnerNext && samples.exact && samples.hands.every(h => canGoOut(h[partner], lead.combo))) return null;
      // Four cards cannot beat a rocket or a five-card bomb.
      const lock = options.find(m => m && bombStrength(m.combo) >= BOMB_RULES.rocket.strength &&
        canGoOut(hand.filter(c => !m.cards.includes(c)), null));
      if (lock) return lock;
      // Only the holder of the wild can beat a rocket. Passing therefore
      // gives the landlord a free lead even if our partner plays next.
      if (lead.combo.type === 'rocket') {
        const possible = samples.exact ? samples.hands.map(h => h[landlord])
          : finishingThreats(playerIndex, 4);
        const types = new Set(possible.map(cards => evaluatePlay(cards)?.type));
        if (types.has('tripleSingle') && !types.has('bomb')) {
          return options.find(move => move?.combo.type === 'doubleBomb');
        }
      }
      const plays = (game.history || []).filter(e => e.played);
      const stakes = {
        landlordPlays: plays.filter(e => e.seat === landlord).length,
        farmerPlayed: plays.some(e => e.seat !== landlord)
      };
      // A guaranteed handoff or a guaranteed two-play win takes precedence.
      if (samples.exact) {
        for (const move of options) {
          if (!move || !canGoOut(hand.filter(c => !move.cards.includes(c)), null)) continue;
          if (samples.hands.every(h => !canReply(h[landlord], move.combo))) return move;
        }
      }
      const ranked = rankComputerMoves(options, counts, playerIndex, lead, landlord);
      const deadline = started + Math.min(budget, searchBudget(playerIndex, counts, options, lead));
      return searchMoves(ranked, samples, playerIndex, deadline, draw, stakes);
    }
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
          const wins = probability(samples, h => canGoOut(h[partner], previous));
          entry.value += 110 * wins;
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
    return searchMoves(ranked, samples, playerIndex, started + limit, draw);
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

  function searchMoves(ranked, batch, index, deadline, draw, stakes = null) {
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
    // Even the no-search fallback compares one bounded batch for this
    // rare, high-stakes decision. All alternatives see identical deals.
    const fallback = stakes && deadline <= performance.now();
    if (fallback) deadline = performance.now() + 65;
    search: while (performance.now() < deadline) {
      for (const [sampleIndex, sample] of batch.hands.entries()) {
        // Compare all plays against the same deal. Discard interrupted comparisons.
        const outcomes = [];
        for (const move of trials) {
          const result = estimateOutcome(sample, index, move, game.lead, game.landlord, candidatesFor, deadline, stakes);
          if (result === null) break search;
          outcomes.push(result);
        }
        const weight = batch.weights[sampleIndex] * batch.hands.length;
        outcomes.forEach((outcome, i) => { wins[i] += outcome * weight; });
        completed++;
        if (cache.size > 512) cache.clear();
      }
      if (fallback || (stakes && completed >= 96)) break;
      if (batch.exact) {
        exhausted = true;
        break;
      }
      // Stop early when one move has a clear lead over all alternatives.
      if (!stakes && completed >= 32) {
        const [first, second] = [...wins].sort((a, b) => b - a);
        if (first - second > 3 * Math.sqrt(completed)) break;
        if (wins.every(score => score >= completed - 1e-8 || score === 0)) break;
        if (completed >= 128 && second >= completed - 1e-8) break;
      }
      batch = draw(32);
      if (!batch.hands.length) break;
    }
    if (stakes) {
      const pass = trials.indexOf(null);
      if (!completed || (pass >= 0 && wins[pass] >= Math.max(...wins) - 1e-9)) return null;
      return trials[wins.indexOf(Math.max(...wins))];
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

  return { decide, inferHands, shouldAIClaimLandlord, preferIntactBombs, spendsReserve, SEARCH_MS, BID_SEARCH_MS };
}
if (typeof module !== 'undefined' && module.exports) module.exports = createStrategy;
