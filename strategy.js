// Self-contained so the same policy runs in the inline worker and headless tests.
function createStrategy(rules) {
  'use strict';
  const { BOMB_RULES, createDeck, shuffle, completeDeal, nextPlayer, strategyCandidates, evaluatePlay, autoWildRank, beats, bombStrength, wouldStrandWild } = rules;
  const SEARCH_MS = 2400;
  let game;

  // A replay can supply the action log without the redundant playedIds index.
  // Preserve older partial replays where only the index covers the early tricks.
  function publicPosition(position) {
    const playedIds = new Set(position.playedIds);
    for (const play of position.history || []) {
      if (play.ids) for (const id of play.ids) playedIds.add(id);
    }
    return {...position, playedIds};
  }

  function decide(position, index, budget = 65) {
    game = publicPosition(position);
    try {
      return chooseAIPlay(index, budget);
    } finally {
      game = null;
    }
  }

  // At most C(19,4) rank multisets, including both jokers and the wild.
  const FOUR_CARD_LIMIT = 3876;

  function inferHands(position, index, count = 32) {
    game = publicPosition(position);
    try {
      const small = game.players.some((p, seat) => seat !== index && p.hand.length <= 4);
      return buildModel(index, small ? FOUR_CARD_LIMIT : 256)(count);
    } finally {
      game = null;
    }
  }

  const BID_SEARCH_MS = 1100;

  function estimateLandlordWinRate(hand, budget, threshold) {
    const deadline = performance.now() + budget;
    // Reuse a deterministic stream per rank multiset, independent of suits,
    // order and the random draws used for the real deal.
    hand = [...hand].sort((a,b) => a.rank - b.rank);
    let seed = 2166136261;
    for (const card of hand) seed = Math.imul(seed ^ card.rank, 16777619);
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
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
    while (trials < 320 && performance.now() < deadline) {
      const [left, right] = distributions[Math.floor(random() * distributions.length)];
      const ranks = shuffle(unseen, random).slice(0, left + right);
      const bombs = [ranks.slice(0, left), ranks.slice(left)].map(group => pool.filter(c => group.includes(c.rank)));
      const loose = pool.filter(card => !ranks.includes(card.rank));
      const deal = completeDeal(loose, bombs, [extras], random);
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
      // Spend the extra trials only near the actual bid or rob threshold.
      if (trials >= 48 && trials % 16 === 0 && Math.abs(wins / trials - threshold) > 1.15 / Math.sqrt(trials)) break;
    }
    return trials ? wins / trials : 0;
  }

  function shouldAIClaimLandlord(hand, phase, multiplier, budget) {
    const threshold = phase === 'bidding' ? .50 : multiplier > 1 ? .62 : .56;
    return estimateLandlordWinRate(hand, budget, threshold) >= threshold;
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

  function limitImmediateExit(options, handSize, lead, next, possibleHands, weights) {
    const immediateLosses = options.map(move => {
      if (move?.cards.length === handSize) return 0;
      // Passing gives the next player a free lead if they played the last hand.
      const previous = move?.combo ?? (lead?.player === next ? null : lead?.combo);
      // A feasible but unsampled threat still breaks a safety tie.
      let loss = 0;
      for (let i = 0; i < possibleHands.length; i++) {
        if (canGoOut(possibleHands[i], previous)) loss += weights[i] ?? 1e-6;
      }
      return loss;
    });
    const fewestLosses = Math.min(...immediateLosses);
    return options.filter((_, index) => immediateLosses[index] <= fewestLosses + 1e-12);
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
      options = limitImmediateExit(options, counts[index], lead, landlord, possible, batch.weights);
    }
    // If passing survives the same immediate-loss filter, there is no
    // defensive gain from overtaking. Do not spend a bomb just to lead.
    if (defendingPartner && batch && options.includes(null)) return [null];
    if (next === partner && batch?.exact && batch.hands.length) {
      const feeds = options.filter(move => batch.hands.every(hands =>
        canGoOut(hands[partner], move?.combo ?? (lead?.player === partner ? null : lead?.combo))));
      if (feeds.length) return feeds;
    }
    return options;
  }

  function canReply(hand, combo) {
    return strategyCandidates(hand).some(move => beats(move.combo, combo));
  }

  const REPLY_WIDTH = {single:1, pair:2, triple:3, tripleSingle:3, triplePair:3,
    straight:1, pairStraight:2};

  // Declining an affordable reply against an opponent is weak evidence.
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
      const width = REPLY_WIDTH[passed.type];
      if (!width) continue;
      const counts = new Uint8Array(18);
      for (const rank of ranks[seat]) counts[rank]++;
      // Only discount a cheap natural reply that leaves existing groups
      // intact. Never treat declining a bomb or an expensive split as proof.
      const chain = passed.chain || 1;
      const wing = passed.type === 'triplePair' ? 2 : passed.type === 'tripleSingle' ? 1 : 0;
      if (wing && !counts.slice(3,15).includes(wing)) continue;
      for (let r = passed.main + 1; r <= 14; r++) {
        let length = 0;
        while (length < chain && counts[r - length] === width) length++;
        if (length === chain) {
          const penalty = width === 3 || chain > 1 ? .15 : .25;
          weight *= 1 - penalty / (1 + (history.length - 1 - i) / 12);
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

  function bombFinish(hand, options, index, lead, landlord, opening) {
    if (hand.length <= 5) return null;
    if (lead && index !== landlord && lead.player !== landlord) {
      // Finish our own eight-card line if a partner covered the opening
      // single or pair. Do not take over unrelated partner leads.
      if (opening?.seat !== index ||
          !['single','pair'].includes(opening.combo?.type) ||
          opening.combo.length + hand.length !== 8) return null;
    }
    // The sole five-card bomb cannot be beaten. Check before reserve filters.
    return options.find(m => m.combo.type === 'doubleBomb' &&
      canGoOut(hand.filter(c => !m.cards.includes(c)), null));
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
      move = bombFinish(hands[current], options, current, lead, landlord);
      if (move) continue;
      options = counterbombs(options, counts, current, lead, landlord);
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
    const bombExit = bombFinish(hand, options, playerIndex, lead, landlord, game.history?.at(-3));
    if (bombExit) {
      // Four + four earns the same multiplier as five + triple. Only
      // save the wild if the first four cannot be beaten.
      if ((hand.length === 8 || hand.length === 9) && lead?.combo.type === 'bomb') {
        const natural = options.find(m => m.combo.type === 'bomb' && !m.wildRank);
        if (natural) {
          const rest = hand.filter(c => !natural.cards.includes(c));
          const seen = new Set([...game.playedIds, ...hand.map(c => c.id)]);
          const closer = evaluatePlay(rest, autoWildRank(rest));
          if (closer && bombStrength(closer) &&
              !canReply(createDeck().filter(c => !seen.has(c.id)), natural.combo)) return natural;
        }
      }
      return bombExit;
    }
    options = counterbombs(options, counts, playerIndex, lead, landlord);
    if (winner) return chooseFinish(winner, options, counts, playerIndex, lead, landlord);
    // No opponent remains between us and a partner who already won the trick.
    if (lead && playerIndex !== landlord && lead.player !== landlord && nextPlayer(playerIndex) !== landlord) return null;
    const farmer = playerIndex !== landlord;
    const partner = farmer ? 3 - playerIndex - landlord : null;
    const total = counts.reduce((a,b) => a+b);
    const review = lead && total <= 14;
    if (!review && partnerHasControl(counts, playerIndex, lead, landlord)) return null;
    const closing = farmer && hand.length <= 8 && (!lead || lead.player === landlord);
    const canFeed = farmer && nextPlayer(playerIndex) === partner && counts[partner] <= 8 &&
      (!lead || lead.player === landlord) &&
      (lead?.combo.length === counts[partner] || options.some(m => m.cards.length === counts[partner]));
    const tactical = farmer && (counts[landlord] <= 6 || counts[partner] <= 2);
    if (!tactical && !review) {
      const finish = twoBombFinish(hand, options, counts, playerIndex, lead, landlord);
      if (finish) return finish;
    }
    const jokersOut = game.playedIds.has('joker-small') && game.playedIds.has('joker-big');
    const preferred = computerOptions(hand, options, counts, playerIndex, lead, landlord, jokersOut);
    if (!tactical && !review) {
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
    const draw = buildModel(playerIndex, risk ? FOUR_CARD_LIMIT : 256);
    const samples = draw(budget === SEARCH_MS ? 32 : 12);
    const limit = Math.min(budget, searchBudget(playerIndex, counts, options, lead));
    if (lead && samples.exact && samples.hands.length) {
      if (farmer && nextPlayer(playerIndex) === partner &&
          samples.hands.every(h => canGoOut(h[partner], lead.combo))) return null;
      if (review && samples.hands.length <= 32) {
        const ranked = rankComputerMoves(options, counts, playerIndex, lead, landlord);
        const result = compareReplies(samples, ranked, playerIndex, started + Math.max(65, limit / 2));
        if (result !== undefined) return result;
      }
    }
    if (risk && samples.hands.length) {
      const partnerNext = nextPlayer(playerIndex) === partner;
      // Classify every feasible four, including a wild completing a bomb.
      // A pass can be fatal even when the four cannot beat an ordinary bomb.
      const exits = samples.hands.map(h => {
        const cards = h[landlord];
        return evaluatePlay(cards, autoWildRank(cards));
      });
      const counters = options.filter(Boolean);
      const safe = counters.filter(m => exits.every(exit => !beats(exit, m.combo)));
      const lock = safe.find(m => canGoOut(hand.filter(c => !m.cards.includes(c)), null));
      if (lock) return lock;
      const triple = exits.some(c => c?.type === 'tripleSingle');
      const bomb = exits.some(c => c?.type === 'bomb');
      // Only the holder of the wild can cover a rocket. Our partner cannot.
      if (lead.combo.type === 'rocket' && triple && !bomb) return safe[0];
      const forced = exits.every(Boolean) && (!partnerNext ||
        samples.hands.every(h => !canReply(h[partner], lead.combo)));
      if (forced && safe.length && !bomb) options = safe;
      const ranked = rankComputerMoves(options, counts, playerIndex, lead, landlord);
      const deadline = started + limit;
      return searchMoves(ranked, riskSample(samples, exits), playerIndex, deadline, draw, true);
    }
    options = farmer ? farmerOptions(options, counts, playerIndex, lead, landlord, samples)
      : landlordOptions(options, counts, landlord, lead, hand);
    const costlyDefense = lead && limit > 0 && options.every(m => m && bombStrength(m.combo));
    if (options.length === 1 && !costlyDefense) return options[0];
    const ranked = rankComputerMoves(options, counts, playerIndex, lead, game.landlord);
    if (tactical || canFeed) {
      const next = nextPlayer(playerIndex);
      for (const entry of ranked) {
        const move = entry.move;
        if (move && !preferred.includes(move)) entry.value -= 12;
        if (!closing && move && bombStrength(move.combo) && samples.exact && samples.hands.length &&
            canGoOut(hand.filter(c => !move.cards.includes(c)), null) &&
            samples.hands.every(h => !canReply(h[landlord], move.combo))) entry.value += 160;
        if (next === partner && samples.hands.length && counts[partner] <= 8) {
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
    if (limit <= 0 || !samples.hands.length) return ranked[0].move;
    // Only search perfect information when the public evidence determines all hands.
    const depthLimit = limit >= 200 && ranked.length <= 12 ? 14 : limit >= 40 ? 12 : 10;
    if (!lead && samples.exact && samples.hands.length === 1 && total <= depthLimit) {
      const solved = solveEndgame(samples.hands[0], ranked, playerIndex, started + limit / 2);
      if (solved) return solved.move;
    }
    return searchMoves(ranked, samples, playerIndex, started + limit, draw);
  }

  function scoreContext() {
    const plays = (game.history || []).filter(e => e.played);
    return {
      landlordPlays: plays.filter(e => e.seat === game.landlord).length ||
        (game.players[game.landlord].hand.length < 21 ? 2 : 0),
      // A partial replay may omit the farmer's earlier plays.
      farmerPlayed: game.players.some((p,i) => i !== game.landlord && p.hand.length < 17) ||
        plays.some(e => e.seat !== game.landlord)
    };
  }

  // Compare the same root action across every feasible allocation. Each
  // continuation assumes optimal play with that deal, so aggregate values
  // are estimates when the observer cannot distinguish the allocations.
  function compareReplies(batch, ranked, index, deadline) {
    const moves = ranked.map(e => e.move);
    const wins = moves.map(() => 0), points = moves.map(() => 0);
    for (const [i, hands] of batch.hands.entries()) {
      const values = solveEndgame(hands, ranked, index, deadline, true);
      if (!values) return undefined; // never compare partial lists
      values.forEach((value,j) => {
        if (value > 0) wins[j] += batch.weights[i];
        points[j] += value * batch.weights[i];
      });
    }
    // If every line loses for the same stakes against perfect play, use
    // the normal tactical/rollout policy to look for a practical chance.
    if (index === game.landlord && wins.every(n => !n) &&
        points.every(n => Math.abs(n - points[0]) < 1e-9)) return undefined;
    return selectOutcome(moves, wins, points, index, 1);
  }

  // Passing is an action with a score. Preserve a partner's control on
  // equal winning chances, and minimize the stakes of unavoidable losses.
  function selectOutcome(moves, wins, points, index, mass, complete = true, counter = false) {
    const pass = moves.indexOf(null);
    const best = Math.max(...wins);
    const ally = game.lead && index !== game.landlord && game.lead.player !== game.landlord;
    if (ally && pass >= 0 && best > 0 && wins[pass] >= best - 1e-9) return null;
    // When countering a bomb, a small chance of recovery may multiply
    // a much larger loss. Never trade a clean sweep for expected points.
    if (counter && best < mass - 1e-9) {
      const top = Math.max(...points);
      // A marginal gain under uncertain hands does not justify a larger
      // loss if the counter wins no more often than passing.
      const pick = points.indexOf(top);
      if (pass >= 0 && wins[pick] <= wins[pass] + 1e-9 && top - points[pass] <= .1 * mass) return null;
      return moves[pick];
    }
    let choice = wins.indexOf(best);
    const protectLead = index === game.landlord && game.lead && game.players[index].hand.length === 2 &&
      game.players[index].hand.every(c => c.rank > game.lead.combo.main);
    // With very few simulations retain the tactical tie-break, except when
    // every option lost and passing avoids an unnecessary multiplier.
    if (!complete && mass < 32 && best > 0) return moves[choice];
    const cost = m => m ? bombStrength(m.combo) : 0;
    const margin = complete || best >= mass - 1e-9 ? 1e-9 : mass * .01;
    for (let i = 0; i < moves.length; i++) {
      if (wins[i] < best - margin) continue;
      if (!complete && best > 0 && cost(moves[i]) > cost(moves[choice]) &&
          (mass < 64 || wins[i] < best)) continue;
      if (points[i] > points[choice] + 1e-9 ||
          (Math.abs(points[i]-points[choice]) < 1e-9 &&
           ((i === pass && ally) || (choice === pass && protectLead)))) choice = i;
    }
    return moves[choice];
  }

  // A signed result orders any win above any loss. The minimax value is
  // relative to the current multiplier, so different paths share the cache.
  function solveEndgame(initial, ranked, root, deadline, compare = false) {
    let nodes = 0;
    const memo = new Map(), moves = new Map();
    const timeout = Symbol();
    const ally = seat => (seat === game.landlord) === (root === game.landlord);
    const ranks = hand => hand.map(c => c.rank).sort().join(',');
    function legal(hand) {
      const key = hand.map(c => c.id).join(',');
      if (moves.has(key)) return moves.get(key);
      const choices = new Map();
      // Enumerate unusual wings and split bombs as well as standard moves.
      for (let mask = (1 << hand.length) - 1; mask; mask--) {
        if (!(mask % 32) && performance.now() >= deadline) throw timeout;
        const cards = hand.filter((_, i) => mask & (1 << i));
        if (wouldStrandWild(hand, cards)) continue;
        const wild = cards.some(c => c.wild);
        for (let rank = wild ? 3 : 0; rank <= (wild ? 15 : 0); rank++) {
          const combo = evaluatePlay(cards, rank, hand.length);
          if (combo) choices.set([ranks(cards),combo.type,combo.main].join('/'), {cards, combo, wildRank:combo.wildRank});
        }
      }
      const list = [...choices.values()];
      moves.set(key, list);
      return list;
    }
    function visit(hands, seat, lead, move, landlordPlays, farmerPlayed) {
      if ((!compare || ++nodes % 32 === 0) && performance.now() >= deadline) throw timeout;
      const factor = BOMB_RULES[move?.combo.type]?.factor ?? 1;
      if (move) {
        if (move.cards.length === hands[seat].length) {
          const spring = seat === game.landlord ? !farmerPlayed : landlordPlays === 1;
          return (ally(seat) ? 1 : -1) * factor * (spring ? 2 : 1);
        }
        if (seat === game.landlord) landlordPlays = Math.min(2, landlordPlays + 1);
        else farmerPlayed = true;
        hands = hands.slice();
        hands[seat] = hands[seat].filter(c => !move.cards.includes(c));
        lead = { player: seat, combo: move.combo };
      }
      const next = nextPlayer(seat);
      if (lead?.player === next) lead = null;
      const key = JSON.stringify([next, lead, hands.map(ranks), landlordPlays, farmerPlayed]);
      if (!memo.has(key)) {
        const maximize = ally(next);
        // An immediate exit maximizes the payout if no further allied
        // bomb is available. The other side can always decline to raise.
        const choices = legal(hands[next]);
        const out = choices.find(m => m.cards.length === hands[next].length && beats(m.combo, lead?.combo));
        if (out && next === game.landlord &&
            !choices.some(m => bombStrength(m.combo) && m.cards.length < hands[next].length)) {
          const end = choices.find(m => m.cards.length === out.cards.length &&
            bombStrength(m.combo) && beats(m.combo, lead?.combo)) || out;
          const value = visit(hands,next,lead,end,landlordPlays,farmerPlayed);
          memo.set(key,value);
          return factor * value;
        }
        let value = lead ? visit(hands, next, lead, null, landlordPlays, farmerPlayed)
          : maximize ? -Infinity : Infinity;
        for (const choice of choices) {
          if (!beats(choice.combo, lead?.combo)) continue;
          const score = visit(hands, next, lead, choice, landlordPlays, farmerPlayed);
          value = maximize ? Math.max(value, score) : Math.min(value, score);
        }
        memo.set(key, value);
      }
      return factor * memo.get(key);
    }
    const {landlordPlays, farmerPlayed} = scoreContext();
    const values = [];
    let best, score = -Infinity;
    try {
      for (const entry of ranked) {
        const value = visit(initial, root, game.lead, entry.move, landlordPlays, farmerPlayed);
        values.push(value);
        if (value > score) {
          best = entry;
          score = value;
        }
      }
      return compare ? values : best;
    } catch (error) {
      if (error !== timeout) throw error;
      // A completed winning line is safe even if another line timed out.
      return !compare && score > 0 ? best : undefined;
    }
  }

  // Do not let the enumeration order decide which deals are simulated
  // before timeout. Interleave posterior quantiles across exit classes.
  function riskSample(batch, exits) {
    if (batch.hands.length <= 96) {
      const order = batch.hands.map((_,i) => i).sort((a,b) => batch.weights[b] - batch.weights[a]);
      return {hands:order.map(i => batch.hands[i]), weights:order.map(i => batch.weights[i]), exact:true};
    }
    const group = i => exits[i]?.type === 'bomb' ? 2 : exits[i] ? 1 : 0;
    const order = batch.hands.map((_,i) => i).sort((a,b) => group(a) - group(b));
    const hands = Array(128);
    let cumulative = 0, k = 0;
    for (const i of order) {
      cumulative += batch.weights[i];
      while (k < hands.length && (k + .5) / hands.length <= cumulative) {
        // Bit reversal keeps short prefixes spread over the distribution.
        let slot = 0;
        for (let n = 0; n < 7; n++) slot = slot * 2 + ((k >> n) & 1);
        hands[slot ^ 1] = batch.hands[i];
        k++;
      }
    }
    return {hands, weights: hands.map(() => 1 / hands.length), exact:false};
  }

  // A rollout may miss a chain of leads too long for the landlord to
  // answer. The last play can be any legal shape. Bound exploration by
  // distinct remainders and only claim a rescue from a complete line.
  function protectedFinish(index, replies) {
    const size = game.players[game.landlord].hand.length;
    if (index === game.landlord || size > 3) return false;
    const hand = game.players[index].hand;
    if (size >= 2 && !hand.some(c => c.joker) &&
        !game.playedIds.has('joker-small') && !game.playedIds.has('joker-big')) return false;
    const visited = new Set();
    function finish(cards) {
      if (canGoOut(cards, null)) return true;
      const key = cards.map(c => c.rank).sort().join(',');
      if (visited.size >= 64 || visited.has(key)) return false;
      visited.add(key);
      return strategyCandidates(cards, {varyWings:true})
        .filter(m => m.cards.length > size || bombStrength(m.combo))
        .sort((a,b) => b.cards.length - a.cards.length)
        .some(m => finish(cards.filter(c => !m.cards.includes(c))));
    }
    return replies.some(m => finish(hand.filter(c => !m.cards.includes(c))));
  }

  function searchMoves(ranked, batch, index, deadline, draw, highRisk = false) {
    const stakes = scoreContext();
    // Equivalent suits leave the same hand. Different kickers and wild ranks matter.
    const trials = [];
    const seen = new Set();
    for (const { move } of ranked) {
      const key = move ? [move.wildRank, ...move.cards.map(card => card.rank).sort()].join(',') : 'pass';
      if (seen.has(key)) continue;
      seen.add(key);
      trials.push(move);
    }
    // Immediate-exit pruning can leave only expensive defenses. Keep a
    // pass as a control even on large hands, without reviving it on one
    // lucky rollout or taking it over a demonstrated rescue.
    const control = game.lead && trials.every(m => m && bombStrength(m.combo));
    if (control) trials.push(null);
    if (trials.length === 1) return trials[0];

    const wins = trials.map(() => 0);
    const points = trials.map(() => 0);
    let completed = 0, mass = 0;
    let exhausted = false;
    const cache = new Map();
    const candidatesFor = cards => {
      const key = cards.map(card => card.id).sort().join(',');
      if (!cache.has(key)) cache.set(key, strategyCandidates(cards));
      return cache.get(key);
    };
    // Even the no-search fallback compares one bounded batch for this
    // rare, high-stakes decision. All alternatives see identical deals.
    const fallback = highRisk && deadline <= performance.now();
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
        mass += weight;
        outcomes.forEach((outcome, i) => {
          wins[i] += (outcome > 0 ? 1 : outcome < 0 ? 0 : .5) * weight;
          points[i] += outcome * weight;
        });
        completed++;
        if (cache.size > 512) cache.clear();
      }
      if (fallback || (highRisk && completed >= 96)) break;
      if (batch.exact) {
        exhausted = true;
        break;
      }
      // Stop early when one move has a clear lead over all alternatives.
      if (!highRisk && completed >= 32) {
        const [first, second] = [...wins].sort((a, b) => b - a);
        if (first - second > 3 * Math.sqrt(completed)) break;
        if (wins.every(score => score >= completed - 1e-8 || score === 0)) break;
        if (completed >= 128 && second >= completed - 1e-8) break;
      }
      batch = draw(32);
      if (!batch.hands.length) break;
    }
    if (!completed) return highRisk && !control && trials.includes(null) ? null : trials[0];
    const complete = exhausted || (highRisk && batch.exact && completed === batch.hands.length);
    if (control && ((!complete && completed < 32) || wins.slice(0,-1).some(n => n > 0) ||
        protectedFinish(index, trials.slice(0,-1)))) {
      trials.pop();
      wins.pop();
      points.pop();
    }
    return selectOutcome(trials, wins, points, index, mass, complete, highRisk);
  }

  return { decide, inferHands, shouldAIClaimLandlord, preferIntactBombs, spendsReserve, SEARCH_MS, BID_SEARCH_MS };
}
if (typeof module !== 'undefined' && module.exports) module.exports = createStrategy;
