(function runGame() {
  'use strict';

  const SUITS = [
    { key: 'spade', symbol: '♠', red: false },
    { key: 'heart', symbol: '♥', red: true },
    { key: 'club', symbol: '♣', red: false },
    { key: 'diamond', symbol: '♦', red: true }
  ];
  const RANK_LABELS = { 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '2', 16: '小王', 17: '大王' };
  const TYPE_LABELS = {
    single: '单张', pair: '对子', triple: '三张', tripleSingle: '三带一',
    straight: '顺子', pairStraight: '连对', airplane: '飞机', fourTwo: '四带二',
    bomb: '炸弹', rocket: '王炸', doubleBomb: '五张炸弹'
  };
  const BOMB_RULES = {
    bomb: { strength: 1, factor: 2 },
    rocket: { strength: 2, factor: 2 },
    doubleBomb: { strength: 3, factor: 4 }
  };

  function bombStrength(combo) {
    return BOMB_RULES[combo.type]?.strength ?? 0;
  }

  function comboLabel(combo) {
    if (combo.type === 'airplane' && combo.attachment === 'single') return '飞机带单';
    return TYPE_LABELS[combo.type];
  }

  function createDeck() {
    const deck = [];
    for (let rank = 3; rank <= 15; rank++) {
      for (const suit of SUITS) {
        deck.push({ id: `${suit.key}-${rank}`, rank, suit: suit.symbol, red: suit.red });
      }
    }
    deck.push({ id: 'wild', rank: 0, wild: true, suit: '✦', red: false });
    deck.push({ id: 'joker-small', rank: 16, suit: '☆', red: false, joker: '小王' });
    deck.push({ id: 'joker-big', rank: 17, suit: '★', red: true, joker: '大王' });
    return deck;
  }

  function shuffle(deck, random = Math.random) {
    const result = [...deck];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function dealHandCost(hand) {
    const counts = new Uint8Array(16);
    for (const card of hand) {
      if (card.rank >= 3 && card.rank <= 15) counts[card.rank]++;
    }
    const hasWild = hand.some(card => card.wild);
    const jokerGroups = Number(hand.some(card => card.joker));
    const singletonCount = counts.reduce((total, count) => total + Number(count === 1), 0);
    const supportedRuns = [[2, 3], [3, 2]];
    const memo = new Map();
    function groupCost() {
      const key = counts.join('');
      if (memo.has(key)) return memo.get(key);
      let singles = 0;
      let groups = jokerGroups;
      let triples = 0;
      for (let rank = 3; rank <= 15; rank++) {
        if (counts[rank] === 1) singles++;
        if (counts[rank] >= 2) groups++;
        if (counts[rank] === 3) triples++;
      }
      const standalone = Math.max(0, singles - triples);
      const loose = Math.max(0, standalone - Number(hasWild));
      let best = (groups + standalone) * 2 + loose * 4;
      // Remove whole runs before scoring the remainder, so two shapes cannot share a card.
      for (const [copies, minimum] of supportedRuns) {
        for (let start = 3; start <= 15 - minimum; start++) {
          for (let end = start; end <= 14 && counts[end] >= copies; end++) {
            if (end - start + 1 < minimum) continue;
            for (let rank = start; rank <= end; rank++) counts[rank] -= copies;
            best = Math.min(best, 2 + groupCost());
            for (let rank = start; rank <= end; rank++) counts[rank] += copies;
          }
        }
      }
      memo.set(key, best);
      return best;
    }
    return groupCost() + singletonCount * 5;
  }

  // During bidding the observer's non-bomb cards are already known.
  function completeDeal(remaining, reserved, knownExtras = []) {
    let best;
    let bestCost = Infinity;
    for (let attempt = 0; attempt < 24; attempt++) {
      const bottom = shuffle(remaining);
      const extras = reserved.map(bombs => bottom.splice(0, 17 - bombs.length));
      const groups = extras.concat(knownExtras);
      if (groups.some(hand => {
        const counts = new Uint8Array(18);
        return hand.concat(bottom).some(card => ++counts[card.rank] === 4);
      })) continue;
      const costs = groups.map(dealHandCost);
      const cost = costs[0] + costs[1] + costs[2] + Math.max(...costs);
      if (cost < bestCost) {
        bestCost = cost;
        best = { hands: reserved.map((bombs, seat) => bombs.concat(extras[seat])), bottom };
      }
    }
    return best;
  }

  function shuffleForDeal() {
    const deck = createDeck();
    const bombCount = 3 + Math.floor(Math.random() * 3);
    const ranks = shuffle(Array.from({ length: 13 }, (_, i) => i + 3)).slice(0, bombCount);
    const seats = shuffle([0, 1, 2]);
    const reserved = [[], [], []];
    ranks.forEach((rank, index) => {
      const seat = seats[index % seats.length];
      reserved[seat].push(...deck.filter(card => card.rank === rank));
    });

    const remaining = deck.filter(card => !ranks.includes(card.rank));
    const deal = completeDeal(remaining, reserved);
    if (deal) return deal.hands.flatMap(hand => shuffle(hand)).concat(deal.bottom);

    // If every sample exceeded the cap, split each remaining rank across all seats.
    const pool = [];
    for (const card of remaining) {
      const seat = reserved.find(hand => !hand.some(other => other.rank === card.rank));
      if (card.rank >= 3 && card.rank <= 15 && seat) seat.push(card);
      else pool.push(card);
    }
    const loose = shuffle(pool);
    return reserved.flatMap(hand => shuffle(hand.concat(loose.splice(0, 17 - hand.length)))).concat(loose);
  }

  function rankLabel(rank) {
    return RANK_LABELS[rank] || String(rank);
  }

  function effectiveRank(card, wildRank) {
    return card.wild ? wildRank : card.rank;
  }

  function sortHand(hand, mode = 'rank', wildRank = 20) {
    const rankOf = card => effectiveRank(card, wildRank);
    const counts = {};
    if (mode === 'count') {
      for (const card of hand) {
        const rank = rankOf(card);
        counts[rank] = (counts[rank] || 0) + 1;
      }
    }
    return hand.sort((a, b) => {
      const first = rankOf(a), second = rankOf(b);
      if (mode === 'count' && counts[first] !== counts[second]) return counts[second] - counts[first];
      return second - first || Number(!!a.wild) - Number(!!b.wild) || String(a.suit).localeCompare(String(b.suit));
    });
  }

  function isConsecutive(ranks) {
    if (!ranks.length || ranks[ranks.length - 1] > 14) return false;
    return ranks.every((rank, index) => index === 0 || rank === ranks[index - 1] + 1);
  }

  function findAirplane(counts, total, allowBare) {
    const maxLength = Math.floor(total / 3);
    for (let length = Math.min(maxLength, 12); length >= 2; length--) {
      const wingCount = total - length * 3;
      if (wingCount !== length && !(allowBare && wingCount === 0)) continue;
      for (let start = 3; start <= 15 - length; start++) {
        const core = Array.from({ length }, (_, index) => start + index);
        if (!core.every(rank => counts.get(rank) === 3)) continue;
        return { main: core[core.length - 1], chain: length, attachment: wingCount === 0 ? 'none' : 'single' };
      }
    }
    return null;
  }

  function evaluatePlay(cards, wildRank = null, handSize = cards?.length) {
    if (!Array.isArray(cards) || cards.length === 0) return null;
    const total = cards.length;
    const hasWild = cards.some(card => card.wild);
    if (hasWild && total === 1) return null;
    if (hasWild && (!Number.isInteger(wildRank) || wildRank < 3 || wildRank > 15)) return null;
    const counts = new Map();
    for (const card of cards) {
      const rank = effectiveRank(card, wildRank);
      counts.set(rank, (counts.get(rank) || 0) + 1);
    }
    const ranks = [...counts.keys()].sort((a, b) => a - b);
    const values = [...counts.values()];
    const combo = (type, main, chain = 1, extra = {}) => ({ type, main, chain, length: total, wildRank: hasWild ? wildRank : null, ...extra });

    if (hasWild && total === 5 && ranks.length === 1) return combo('doubleBomb', ranks[0]);
    if (total === 2 && counts.get(16) === 1 && counts.get(17) === 1) return combo('rocket', 17);
    if (total === 4 && values.includes(4)) return combo('bomb', ranks.find(rank => counts.get(rank) === 4));
    if (total === 1) return combo('single', ranks[0]);
    if (total === 2 && values.includes(2)) return combo('pair', ranks[0]);
    if (total === 3 && total === handSize && values.includes(3)) return combo('triple', ranks[0]);
    if (total === 4 && values.includes(3)) return combo('tripleSingle', ranks.find(rank => counts.get(rank) === 3));
    if (total >= 5 && values.every(count => count === 1) && isConsecutive(ranks)) return combo('straight', ranks[ranks.length - 1], total);
    if (total >= 6 && total % 2 === 0 && values.every(count => count === 2) && isConsecutive(ranks)) return combo('pairStraight', ranks[ranks.length - 1], total / 2);

    const airplane = findAirplane(counts, total, total === handSize);
    if (airplane) return combo('airplane', airplane.main, airplane.chain, { attachment: airplane.attachment });

    if (total === 6 && values.includes(4)) {
      return combo('fourTwo', ranks.find(rank => counts.get(rank) === 4));
    }
    return null;
  }

  function beats(play, previous) {
    if (!play) return false;
    if (!previous) return true;
    const strength = bombStrength(play);
    const previousStrength = bombStrength(previous);
    if (strength !== previousStrength) return strength > previousStrength;
    if (play.type !== previous.type || play.chain !== previous.chain || play.length !== previous.length || play.attachment !== previous.attachment) return false;
    return play.main > previous.main;
  }

  function autoWildRank(cards, previous = null, preferredRank = null, handSize = cards.length) {
    if (!cards.some(card => card.wild)) return null;
    const candidates = [];
    for (let rank = 3; rank <= 15; rank++) {
      const combo = evaluatePlay(cards, rank, handSize);
      if (combo && beats(combo, previous)) candidates.push({ rank, combo });
    }
    if (!candidates.length) return null;
    const preferred = candidates.find(candidate => candidate.rank === preferredRank);
    if (preferred) return preferred.rank;
    if (previous) {
      candidates.sort((a, b) => {
        const aSameType = a.combo.type === previous.type ? 0 : 1;
        const bSameType = b.combo.type === previous.type ? 0 : 1;
        return aSameType - bSameType || a.combo.main - b.combo.main || a.rank - b.rank;
      });
      return candidates[0].rank;
    }
    const typePriority = { single: 1, pair: 2, triple: 3, tripleSingle: 4, fourTwo: 6, straight: 8, pairStraight: 8, airplane: 9, bomb: 10, rocket: 11, doubleBomb: 12 };
    candidates.sort((a, b) => typePriority[b.combo.type] - typePriority[a.combo.type] || b.combo.chain - a.combo.chain || b.combo.main - a.combo.main);
    return candidates[0].rank;
  }

  function looseTripleKicker(hand) {
    const counts = new Uint8Array(18);
    for (const card of hand) counts[card.rank]++;
    // Keep pairs and runs intact. Save twos and jokers for taking control.
    for (let rank = 3; rank <= 14; rank++) {
      if (counts[rank] !== 1) continue;
      let low = rank, high = rank;
      while (low > 3 && counts[low - 1]) low--;
      while (high < 14 && counts[high + 1]) high++;
      if (high - low < 4) return hand.find(card => card.rank === rank);
    }
    return null;
  }

  function generateNormalCandidates(hand, wildRank, varyWings, handSize, kicker) {
    const candidates = [];
    const groups = new Map();
    for (const card of hand) {
      const rank = effectiveRank(card, wildRank);
      if (!groups.has(rank)) groups.set(rank, []);
      groups.get(rank).push(card);
    }
    const ranks = [...groups.keys()].sort((a, b) => a - b);
    const add = cards => {
      const combo = evaluatePlay(cards, wildRank, handSize);
      if (combo) candidates.push({ cards: [...cards], wildRank: combo.wildRank, combo });
    };
    const protectedWing = card => groups.get(effectiveRank(card, wildRank)).length >= 4 ||
      Boolean(card.joker && groups.has(16) && groups.has(17));
    const byRank = (a, b) => Number(protectedWing(a)) - Number(protectedWing(b)) ||
      effectiveRank(a, wildRank) - effectiveRank(b, wildRank);
    const addSingleWings = (core, coreRanks, count) => {
      if (count === 1 && kicker) {
        add([...core, kicker]);
        return;
      }
      const spare = hand.filter(card => !coreRanks.includes(effectiveRank(card, wildRank))).sort(byRank);
      if (spare.length < count) return;
      if (varyWings && count === 1) {
        const ranksSeen = new Set();
        for (const card of spare) {
          if (ranksSeen.has(card.rank)) continue;
          ranksSeen.add(card.rank);
          add([...core, card]);
        }
        return;
      }
      add([...core, ...spare.slice(0, count)]);
      if (varyWings) {
        const groupSize = card => groups.get(effectiveRank(card, wildRank)).length;
        spare.sort((a, b) => groupSize(a) - groupSize(b) || byRank(a, b));
        add([...core, ...spare.slice(0, count)]);
      }
    };

    for (const rank of ranks) {
      const group = groups.get(rank);
      add(group.slice(0, 1));
      if (group.length >= 2) add(group.slice(0, 2));
      if (group.length >= 3) {
        const triple = group.slice(0, 3);
        add(triple);
        addSingleWings(triple, [rank], 1);
      }
      if (group.length >= 4) {
        const four = group.slice(0, 4);
        add(four);
        if (group.length === 5) add(group);
        addSingleWings(four, [rank], 2);
      }
    }

    if (groups.has(16) && groups.has(17)) add([groups.get(16)[0], groups.get(17)[0]]);
    const chainRanks = ranks.filter(rank => rank <= 14);
    for (let start = 0; start < chainRanks.length; start++) {
      for (let end = start + 4; end < chainRanks.length; end++) {
        const sequence = chainRanks.slice(start, end + 1);
        if (!isConsecutive(sequence)) break;
        add(sequence.map(rank => groups.get(rank)[0]));
      }
    }
    const pairRanks = chainRanks.filter(rank => groups.get(rank).length >= 2);
    for (let start = 0; start < pairRanks.length; start++) {
      for (let end = start + 2; end < pairRanks.length; end++) {
        const sequence = pairRanks.slice(start, end + 1);
        if (!isConsecutive(sequence)) break;
        add(sequence.flatMap(rank => groups.get(rank).slice(0, 2)));
      }
    }
    const tripleRanks = chainRanks.filter(rank => groups.get(rank).length >= 3);
    for (let start = 0; start < tripleRanks.length; start++) {
      for (let end = start + 1; end < tripleRanks.length; end++) {
        const sequence = tripleRanks.slice(start, end + 1);
        if (!isConsecutive(sequence)) break;
        const core = sequence.flatMap(rank => groups.get(rank).slice(0, 3));
        add(core);
        addSingleWings(core, sequence, sequence.length);
      }
    }
    return candidates;
  }

  function generateCandidates(hand, { forHint = false, varyWings = forHint, preferLoose = !varyWings } = {}) {
    const wild = hand.find(card => card.wild);
    const normalHand = hand.filter(card => !card.wild);
    const kicker = preferLoose ? looseTripleKicker(normalHand) : null;
    const all = generateNormalCandidates(normalHand, null, varyWings, hand.length, kicker);
    if (wild) {
      for (let rank = 3; rank <= 15; rank++) {
        all.push(...generateNormalCandidates([...normalHand, wild], rank, varyWings, hand.length, kicker));
      }
    }
    const unique = new Map();
    for (const candidate of all) {
      if (wouldStrandWild(hand, candidate.cards)) continue;
      const key = `${candidate.wildRank || 0}:${candidate.cards.map(card => card.id).sort().join(',')}`;
      if (!unique.has(key)) unique.set(key, candidate);
    }
    return [...unique.values()];
  }

  function carriesRocket(cards, combo) {
    return combo.type === 'fourTwo' && cards.some(card => card.rank === 16) && cards.some(card => card.rank === 17);
  }

  // Manual play allows both jokers as wings. Keep both bombs available to
  // the AI and hints, even before the immediate-win shortcut runs.
  function strategyCandidates(hand, options) {
    return generateCandidates(hand, options).filter(move => !carriesRocket(move.cards, move.combo));
  }

  function needsWing(handSize, combo) {
    if (!combo || handSize <= combo.length) return false;
    return combo.type === 'triple' || (combo.type === 'airplane' && combo.attachment === 'none');
  }

  function wouldStrandWild(hand, cards) {
    if (!hand.some(card => card.wild) || cards.some(card => card.wild)) return false;
    // A wild card needs at least one ordinary card to form a legal play.
    return !hand.some(card => !card.wild && card.rank <= 15 && !cards.includes(card));
  }

  const SCORE_KEY = 'wild-doudizhu-score';
  const INITIAL_SCORE = 1000;
  const BASE_STAKE = 10;
  const TURN_SECONDS = { playing: 120 };
  const PHASE_LABELS = {
    ready: '准备', dealing: '发牌', bidding: '叫地主', robbing: '抢地主',
    playing: '出牌阶段', over: '本局结束'
  };
  const formatPoints = new Intl.NumberFormat('zh-CN', { useGrouping: false });
  let game = null;
  let selected = new Set();
  let pendingWildRank = null;
  let hintOptions = [];
  let hintIndex = 0;
  let sortMode = 'rank';
  let lastHandClick = null;
  let scores = [INITIAL_SCORE, INITIAL_SCORE, INITIAL_SCORE];
  let aiTimer = null;
  let computerWorker = null;
  const SEARCH_MS = 12000;
  let turnClock = null;
  let clockTimer = null;
  let elements = {};

  function cacheElements() {
    const ids = ['game-table', 'round-label', 'multiplier-label', 'multiplier', 'round-stake', 'multiplier-event', 'bottom-cards', 'landlord-caller', 'human-hand', 'status-icon', 'status-title', 'status-detail', 'turn-countdown', 'deal-actions', 'landlord-actions', 'decline-landlord', 'claim-landlord', 'double-actions', 'play-actions', 'pass-button', 'hint-button', 'play-button', 'rules-dialog', 'reset-score-dialog', 'victory', 'victory-title', 'victory-message', 'round-result', 'table-play-again', 'show-result', 'result-title', 'result-detail', 'result-score', 'result-total', 'round-scores'];
    for (const id of ids) elements[id] = document.getElementById(id);
    elements.players = [0, 1, 2].map(index => ({
      root: document.getElementById(`player-${index}`),
      score: document.getElementById(index === 0 ? 'score' : `score-${index}`),
      count: document.getElementById(`count-${index}`),
      role: document.getElementById(`role-${index}`),
      lastPlay: document.getElementById(`last-play-${index}`),
      speech: document.getElementById(`speech-${index}`),
      auctionMarks: document.getElementById(`auction-marks-${index}`),
      doubleChoice: document.getElementById(`double-choice-${index}`),
      hand: index ? document.getElementById(`hand-${index}`) : null
    }));
  }

  function updateText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function loadScores() {
    try {
      const stored = JSON.parse(localStorage.getItem(SCORE_KEY));
      const saved = Array.isArray(stored) ? stored : [stored];
      return scores.map((initial, index) => Number.isSafeInteger(saved[index]) ? saved[index] : initial);
    } catch (_) {}
    return scores;
  }

  function saveScores(nextScores) {
    scores = nextScores;
    scores.forEach((score, index) => updateText(elements.players[index].score, formatPoints.format(score)));
    try { localStorage.setItem(SCORE_KEY, JSON.stringify(scores)); } catch (_) {}
  }

  function resetScores() {
    saveScores(scores.map(() => 0));
    if (game.winner !== null) {
      updateText(elements['result-total'], formatPoints.format(scores[0]));
      renderRoundScores(game.deltas);
    }
  }

  function formatDelta(delta) {
    return `${delta > 0 ? '+' : ''}${formatPoints.format(delta)}`;
  }

  function sharedMultiplier() {
    return game.robMultiplier * game.bombMultiplier * (game.spring ? 2 : 1);
  }

  function matchupFactor(farmer) {
    return 1;
  }

  function playerMultiplier(playerIndex) {
    const shared = sharedMultiplier();
    if (game.landlord === null) return shared;
    if (playerIndex !== game.landlord) return shared * matchupFactor(playerIndex);
    const firstFarmer = nextPlayer(playerIndex);
    return shared * (matchupFactor(firstFarmer) + matchupFactor(nextPlayer(firstFarmer)));
  }

  function roundStake(playerIndex) {
    return BASE_STAKE * playerMultiplier(playerIndex);
  }

  function playerName(index) {
    return index === 0 ? '你' : game.players[index].name;
  }

  function setStatus(title, detail = '', icon = '♠') {
    elements['status-title'].textContent = title;
    elements['status-detail'].textContent = detail;
    elements['status-icon'].textContent = icon;
  }

  const BOMB_EFFECT_MS = 1600;
  const HEAVY_BOMB_MS = 2200;

  function showHeavyBlast(avatar) {
    const table = elements['game-table'];
    const blast = document.createElement('div');
    blast.className = 'heavy-blast';
    blast.setAttribute('aria-hidden', 'true');
    const title = document.createElement('strong');
    title.textContent = `重炸 ×${BOMB_RULES.doubleBomb.factor}`;
    blast.append(title);
    table.append(blast);
    const source = avatar.getBoundingClientRect();
    const bounds = blast.getBoundingClientRect();
    const x = source.left + source.width / 2 - bounds.left;
    const y = source.top + source.height / 2 - bounds.top;
    const radius = Math.hypot(Math.max(x, bounds.width - x), Math.max(y, bounds.height - y));
    blast.style.setProperty('--origin-x', x + 'px');
    blast.style.setProperty('--origin-y', y + 'px');
    blast.style.setProperty('--diameter', radius * 2 + 'px');
    window.setTimeout(() => blast.remove(), HEAVY_BOMB_MS);
  }

  let bombEffectUntil = 0;

  function showBombEffect(playerIndex, type) {
    const avatar = elements.players[playerIndex].root.querySelector('.avatar');
    elements['game-table'].querySelector('.bomb-effect')?.remove();
    const enhanced = type === 'doubleBomb';
    const duration = enhanced ? HEAVY_BOMB_MS : BOMB_EFFECT_MS;
    const effect = document.createElement('span');
    effect.className = 'bomb-effect';
    effect.setAttribute('aria-hidden', 'true');
    const sparks = document.createElement('span');
    sparks.className = 'bomb-sparks';
    effect.append(sparks);
    if (enhanced) {
      effect.classList.add('five-card-bomb');
      const wave = document.createElement('span');
      wave.className = 'bomb-aftershock';
      effect.append(wave);
      for (let i = 0; i < 20; i++) {
        const ember = document.createElement('span');
        ember.className = 'bomb-ember';
        ember.style.setProperty('--angle', `${i * 18}deg`);
        ember.style.setProperty('--range', `${65 + (i * 29) % 62}px`);
        ember.style.setProperty('--delay', `${810 + (i % 4) * 64}ms`);
        effect.append(ember);
      }
    }
    avatar.append(effect);
    if (enhanced) showHeavyBlast(avatar);
    bombEffectUntil = performance.now() + duration;
    window.setTimeout(() => effect.remove(), duration);
  }

  function showSpeech(playerIndex, text) {
    const view = elements.players[playerIndex];
    window.clearTimeout(view.speechTimer);
    view.speech.textContent = text;
    view.speech.classList.add('visible');
    view.speechTimer = window.setTimeout(() => view.speech.classList.remove('visible'), 1500);
  }

  function cardElement(card, { mini = false, wildRank = null, selectable = false } = {}) {
    const node = document.createElement(selectable ? 'button' : 'div');
    if (selectable) node.type = 'button';
    node.className = `playing-card${mini ? ' mini' : ''}${card.red ? ' red' : ''}${card.wild ? ' wild-card' : ''}${card.joker ? ' joker-card' : ''}`;
    if (card.joker) node.classList.add(card.rank === 17 ? 'big-joker' : 'small-joker');
    const label = card.wild ? (wildRank ? `任意牌，当作 ${rankLabel(wildRank)}` : '任意牌') : card.joker || `${card.suit}${rankLabel(card.rank)}`;
    node.setAttribute('aria-label', label);
    if (selectable) {
      node.dataset.cardId = card.id;
      node.setAttribute('aria-pressed', String(selected.has(card.id)));
      if (selected.has(card.id)) node.classList.add('selected');
    } else node.setAttribute('role', 'img');
    const rank = document.createElement('span');
    rank.className = 'corner-rank';
    rank.textContent = card.wild ? '' : card.joker || rankLabel(card.rank);
    const suit = document.createElement('span');
    suit.className = 'corner-suit';
    suit.textContent = card.wild ? '' : card.suit;
    const center = document.createElement('span');
    center.className = 'center-suit';
    center.textContent = card.wild ? '✦' : card.suit;
    node.append(rank, suit, center);
    if (card.joker) {
      const emblem = document.createElement('span');
      emblem.className = 'joker-emblem';
      emblem.setAttribute('aria-hidden', 'true');
      node.append(emblem);
    }
    if (card.wild && wildRank) {
      node.classList.add('assigned-wild');
      rank.textContent = rankLabel(wildRank);
      const transformed = document.createElement('span');
      transformed.className = 'wild-transform';
      transformed.textContent = `当作 ${rankLabel(wildRank)}`;
      node.append(transformed);
    }
    return node;
  }

  function cardBack() {
    const back = document.createElement('div');
    back.className = 'card-back';
    return back;
  }

  function renderLastPlay(playerIndex) {
    const container = elements.players[playerIndex].lastPlay;
    container.replaceChildren();
    const last = game.lastPlays[playerIndex];
    if (!last) return;
    if (last.passed) {
      const badge = document.createElement('span');
      badge.className = 'pass-badge';
      badge.textContent = '不出';
      container.append(badge);
      return;
    }
    container.style.setProperty('--card-gaps', Math.max(1, last.cards.length - 1));
    const { wildRank } = last.combo;
    for (const card of last.cards) container.append(cardElement(card, { mini: true, wildRank }));
  }

  function renderHumanHand() {
    lastHandClick = null;
    const hand = game.players[0].hand;
    const container = elements['human-hand'];
    const focusedId = container.contains(document.activeElement) ? document.activeElement.dataset.cardId : null;
    container.replaceChildren();
    container.style.setProperty('--hand-gaps', Math.max(1, hand.length - 1));
    container.classList.toggle('many-cards', hand.length > 10);
    const selectedCards = hand.filter(card => selected.has(card.id));
    const previous = game.lead && game.lead.player !== 0 ? game.lead.combo : null;
    const wildRank = selectedCards.length ? autoWildRank(selectedCards, previous, pendingWildRank, hand.length) : null;
    const humanTurn = game.phase === 'playing' && game.current === 0;
    container.style.setProperty('--mobile-hand-columns', Math.ceil(hand.length / 2) - 1);
    for (const card of hand) {
      const node = cardElement(card, { selectable: true, wildRank: card.wild ? wildRank : null });
      node.disabled = !humanTurn;
      const hitArea = document.createElement('span');
      hitArea.className = 'card-hit-area';
      node.append(hitArea);
      container.append(node);
      if (card.id === focusedId && humanTurn) node.focus({ preventScroll: true });
    }
  }

  function updateDefaultStatus() {
    if (game.phase === 'ready') {
      setStatus('准备开局', '', '♠');
    } else if (game.phase === 'dealing') {
      setStatus('正在发牌', `已发 ${game.players[0].hand.length} / 17 张`, '♣');
    } else if (game.phase === 'bidding') {
      const name = game.players[game.current].name;
      setStatus(game.current === 0 ? '轮到你叫地主' : `等待 ${name} 叫地主`, '', '♣');
    } else if (game.phase === 'robbing') {
      const name = game.players[game.current].name;
      const leader = playerName(game.auction.leader);
      setStatus(game.current === 0 ? '轮到你抢地主' : `等待 ${name} 抢地主`, `当前领先：${leader}`, '♛');
    } else if (game.phase === 'doubling') {
      if (game.current === 0) setStatus('是否加倍？', '5 秒未选则不加倍', '×');
      else setStatus(`等待 ${playerName(game.current)}`, '正在选择是否加倍', '×');
    } else if (game.phase === 'playing') {
      if (game.current === 0) {
        const title = game.lead && game.lead.player !== 0 ? '轮到你跟牌' : '请出一手牌';
        const detail = game.lead && game.lead.player !== 0 ? `需要大过 ${comboLabel(game.lead.combo)}` : '点击或滑动选牌，双击出牌';
        setStatus(title, detail, game.players[0].role === 'landlord' ? '♛' : '♠');
      } else {
        setStatus(`等待 ${playerName(game.current)} 出牌`, game.lead ? `当前牌型：${comboLabel(game.lead.combo)}` : '新的一轮', '♤');
      }
    }
  }

  function syncTurnClock() {
    const seconds = TURN_SECONDS[game.phase];
    const display = elements['turn-countdown'];
    display.classList.toggle('hidden', !seconds);
    if (turnClock?.game === game && turnClock.phase === game.phase && turnClock.player === game.current) return;
    window.clearTimeout(clockTimer);
    turnClock = seconds ? { game, phase: game.phase, player: game.current, deadline: Date.now() + seconds * 1000 } : null;
    if (turnClock) tickTurnClock(turnClock);
  }

  function tickTurnClock(clock) {
    if (clock !== turnClock) return;
    const remaining = clock.deadline - Date.now();
    const seconds = Math.ceil(remaining / 1000);
    updateText(elements['turn-countdown'], `${Math.max(0, seconds)} 秒`);
    if (remaining <= 0) {
      window.clearTimeout(aiTimer);
      stopComputerSearch();
      playOnTimeout(clock.player);
      return;
    }
    clockTimer = window.setTimeout(() => tickTurnClock(clock), remaining - (seconds - 1) * 1000);
  }

  function playOnTimeout(playerIndex) {
    const hand = game.players[playerIndex].hand;
    const previous = game.lead?.combo;
    const teammateLeading = game.lead && playerIndex !== game.landlord && game.lead.player !== game.landlord;
    if (playerIndex === 0 && selected.size) {
      const cards = hand.filter(card => selected.has(card.id));
      const wildRank = autoWildRank(cards, previous, pendingWildRank, hand.length);
      const combo = evaluatePlay(cards, wildRank, hand.length);
      if (combo && (!teammateLeading || cards.length === hand.length || !bombStrength(combo))) {
        if (playCards(playerIndex, cards, wildRank)) return;
      }
    }
    const choice = chooseAIPlay(playerIndex);
    if (choice) playCards(playerIndex, choice.cards, choice.wildRank);
    else passTurn(playerIndex);
  }

  function render() {
    if (!game) return;
    const choosingLandlord = game.phase === 'bidding' || game.phase === 'robbing';
    elements['game-table'].classList.toggle('preplay-selection', choosingLandlord);
    elements['game-table'].classList.remove('doubling-phase');
    updateText(elements.multiplier, `×${playerMultiplier(0)}`);
    updateText(elements['round-label'], PHASE_LABELS[game.phase]);
    updateText(elements['multiplier-label'], game.landlord === null ? '当前倍数' : '我的倍数');
    const stake = formatPoints.format(roundStake(0));
    updateText(elements['round-stake'], game.landlord === null ? `底分 ${BASE_STAKE}` : `本局 ±${stake} 分`);
    updateText(elements['multiplier-event'], game.multiplierEvent);
    const caller = game.auction.caller;
    updateText(elements['landlord-caller'], caller === null ? '' : `${playerName(caller)}先叫地主`);
    elements['bottom-cards'].replaceChildren();
    for (const card of game.bottom) {
      elements['bottom-cards'].append(game.landlord === null ? cardBack() : cardElement(card, { mini: true }));
    }
    for (let index = 0; index < 3; index++) {
      const player = game.players[index];
      const view = elements.players[index];
      updateText(view.score, formatPoints.format(scores[index]));
      view.count.textContent = player.hand.length;
      view.root.dataset.role = player.role || '';
      view.root.classList.toggle('active', game.phase !== 'over' && game.current === index);
      view.role.className = `role-badge ${player.role || ''}`;
      const roleLabel = player.role === 'landlord' ? '地主' : player.role === 'farmer' ? '农民' : '';
      updateText(view.role, roleLabel);
      renderAuctionMarks(view.auctionMarks, index);
      updateText(view.doubleChoice, '');
      if (index) {
        renderOpponentHand(view.hand, index);
      }
      renderLastPlay(index);
    }
    renderHumanHand();
    const humanTurn = game.phase === 'playing' && game.current === 0;
    elements['deal-actions'].classList.toggle('hidden', game.phase !== 'ready');
    elements['landlord-actions'].classList.toggle('hidden', !canChooseLandlord(0));
    updateText(elements['decline-landlord'], game.phase === 'robbing' ? '不抢' : '不叫');
    updateText(elements['claim-landlord'], game.phase === 'robbing' ? '抢地主' : '叫地主');
    elements['play-actions'].classList.toggle('hidden', !humanTurn);
    elements['game-table'].classList.toggle('showdown', game.winner !== null);
    elements['round-result'].classList.toggle('hidden', !game.settled || game.reviewing);
    elements['table-play-again'].classList.toggle('hidden', !game.reviewing);
    elements['show-result'].classList.toggle('hidden', !game.reviewing);
    elements['round-label'].classList.toggle('hidden', game.reviewing);
    updatePlayButtons();
    elements['hint-button'].disabled = !humanTurn;
    updateDefaultStatus();
    syncTurnClock();
  }

  function renderAuctionMarks(container, index) {
    const marks = [];
    if (game.auction.passed.has(index)) marks.push(['declined', '不叫']);
    if (game.auction.caller === index) marks.push(['called', '叫地主']);
    if (game.auction.robbed.has(index)) marks.push(['robbed', '抢地主']);
    if (game.auction.declinedRob.has(index)) marks.push(['declined', '不抢']);
    if (container.textContent === marks.map(mark => mark[1]).join('')) return;
    container.replaceChildren();
    for (const [kind, label] of marks) {
      const mark = document.createElement('span');
      mark.className = `auction-mark ${kind}`;
      mark.textContent = label;
      container.append(mark);
    }
  }

  function renderOpponentHand(container, index) {
    const hand = game.players[index].hand;
    container.replaceChildren();
    if (game.winner !== null) {
      const columns = hand.length > 10 ? Math.ceil(hand.length / 2) : hand.length;
      container.style.setProperty('--columns', Math.max(1, columns));
      for (const card of hand) container.append(cardElement(card, { mini: true }));
      return;
    }
    for (let count = 0; count < Math.min(hand.length, 12); count++) container.append(cardBack());
  }

  let mandarinVoice = null;
  let lastAnnouncement = null;

  function selectMandarinVoice() {
    const voices = window.speechSynthesis.getVoices().filter(voice =>
      /^(zh|cmn)([-_]Hans)?[-_]CN$/i.test(voice.lang));
    mandarinVoice = voices.find(voice => voice.localService) ?? voices[0] ?? null;
  }

  function announce(text, { rate = 1, pitch = 1 } = {}) {
    const speech = window.speechSynthesis;
    if (!speech || !window.SpeechSynthesisUtterance) return;
    const message = new window.SpeechSynthesisUtterance(text);
    message.lang = 'zh-CN';
    if (mandarinVoice) message.voice = mandarinVoice;
    message.rate = rate;
    message.pitch = pitch;
    lastAnnouncement = message;
    message.onend = message.onerror = () => {
      if (lastAnnouncement === message) lastAnnouncement = null;
    };
    try {
      speech.speak(message);
    } catch {
      lastAnnouncement = null;
    }
  }

  function newGame() {
    stopVictory();
    stopComputerSearch();
    bombEffectUntil = 0;
    elements['game-table'].querySelector('.heavy-blast')?.remove();
    if (lastAnnouncement) {
      lastAnnouncement = null;
      window.speechSynthesis.cancel();
    }
    window.clearTimeout(aiTimer);
    for (const view of elements.players) {
      view.root.querySelector('.bomb-effect')?.remove();
      window.clearTimeout(view.speechTimer);
      view.speech.classList.remove('visible');
    }
    const deck = shuffleForDeal();
    const names = ['牌桌玩家', '林小七', '陈阿宝'];
    game = {
      players: names.map(name => ({ name, hand: [], role: null, plays: 0 })),
      deck,
      bottom: deck.slice(51),
      phase: 'ready',
      current: Math.floor(Math.random() * 3),
      landlord: null,
      lead: null,
      playedIds: new Set(),
      actionReadyAt: 0,
      lastPlays: [null, null, null],
      robMultiplier: 1,
      bombMultiplier: 1,
      spring: '',
      multiplierEvent: '',
      auction: { passed: new Set(), robbed: new Set(), declinedRob: new Set(), caller: null, leader: null, remaining: [] },
      winner: null,
      settled: false,
      reviewing: false,
      deltas: null
    };
    selected = new Set();
    pendingWildRank = null;
    hintOptions = [];
    hintIndex = 0;
    render();
  }

  function dealCards(count) {
    game.players.forEach((player, index) => {
      player.hand = game.deck.slice(index * 17, index * 17 + count);
      sortHand(player.hand, sortMode);
    });
  }

  function beginDeal() {
    if (game.phase !== 'ready') return;
    game.phase = 'dealing';
    function dealBatch(count) {
      dealCards(count);
      if (count < 17) {
        render();
        aiTimer = window.setTimeout(() => dealBatch(Math.min(17, count + 3)), 250);
        return;
      }
      game.deck = null;
      game.phase = 'bidding';
      render();
      scheduleAI();
    }
    dealBatch(3);
  }

  function startNextRound() {
    newGame();
    beginDeal();
  }

  function assignLandlord(landlord) {
    game.landlord = landlord;
    game.players.forEach((player, index) => { player.role = index === landlord ? 'landlord' : 'farmer'; });
    game.players[landlord].hand.push(...game.bottom);
    sortHand(game.players[landlord].hand, sortMode);
    game.current = landlord;
    game.phase = 'playing';
    render();
    scheduleAI();
  }

  function nextPlayer(playerIndex) {
    // Seat order around the table: bottom (0), right (2), left (1).
    return (playerIndex + 2) % 3;
  }

  function advanceRobbing() {
    const next = game.auction.remaining[0];
    // The original caller only gets a turn if a player has taken the lead.
    if (next === undefined || next === game.auction.leader) {
      assignLandlord(game.auction.leader);
      return;
    }
    game.current = next;
    render();
    scheduleAI();
  }

  function canChooseLandlord(playerIndex) {
    if (!game || game.current !== playerIndex || game.auction.passed.has(playerIndex)) return false;
    return game.phase === 'bidding' || (game.phase === 'robbing' && game.auction.remaining[0] === playerIndex);
  }

  function chooseLandlord(playerIndex, claim) {
    if (!canChooseLandlord(playerIndex)) return;
    if (game.phase === 'bidding') {
      announce(claim ? '叫地主' : '不叫');
      if (claim) {
        const next = nextPlayer(playerIndex);
        game.auction.caller = playerIndex;
        game.auction.leader = playerIndex;
        game.auction.remaining = [next, nextPlayer(next), playerIndex].filter(index => !game.auction.passed.has(index));
        game.phase = 'robbing';
        advanceRobbing();
        return;
      }
      game.auction.passed.add(playerIndex);
      if (game.auction.passed.size === game.players.length) {
        game.phase = 'over';
        render();
        setStatus('无人叫地主，重新发牌', '马上重新叫地主', '↻');
        aiTimer = window.setTimeout(startNextRound, 1500);
        return;
      }
      game.current = nextPlayer(playerIndex);
      render();
      scheduleAI();
      return;
    }
    if (claim) {
      announce('抢地主');
      const name = playerName(playerIndex);
      const before = playerMultiplier(0);
      game.auction.leader = playerIndex;
      game.auction.robbed.add(playerIndex);
      game.robMultiplier *= 2;
      game.multiplierEvent = `${name}抢地主，×${before} → ×${playerMultiplier(0)}`;
    } else {
      game.auction.declinedRob.add(playerIndex);
      const replies = ['我不抢了。', '不抢了。', '这把不抢。'];
      announce(replies[playerIndex], { rate: 1.08, pitch: 0.94 });
    }
    game.auction.remaining.shift();
    advanceRobbing();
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

  const FARMER_GAP_MS = 1000;
  const CARD_PLAY_MS = 1000;

  function playCardOrigins(index, cards) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    if (index !== 0) {
      const backs = elements.players[index].hand.children;
      return cards.map((_, i) => backs[Math.min(i, backs.length - 1)]?.getBoundingClientRect());
    }
    const hand = Array.from(elements['human-hand'].children);
    return cards.map(card => hand.find(node => node.dataset.cardId === card.id)?.getBoundingClientRect());
  }

  function animateCardPlay(index, origins) {
    if (!origins) return;
    const nodes = Array.from(elements.players[index].lastPlay.children);
    const targets = nodes.map(node => node.getBoundingClientRect());
    nodes.forEach((node, i) => {
      const start = origins[i], end = targets[i];
      if (!start || !node.animate) return;
      const x = start.left - end.left + (start.width - end.width) / 2;
      const y = start.top - end.top + (start.height - end.height) / 2;
      const delay = Math.min(35, 150 / nodes.length) * i;
      node.animate([
        { transform: `translate(${x}px, ${y}px) scale(${start.width / end.width}) rotateY(${index === 0 ? 0 : 85}deg)`, zIndex: 2 },
        { transform: `translate(${x * .45}px, ${y * .45 - 26}px) scale(1.4)`, offset: .4, zIndex: 2 },
        { transform: 'translateY(-3px) scale(1.08)', boxShadow: '0 0 16px 3px #ffd47e', offset: .74, zIndex: 2 },
        { transform: 'none', zIndex: 2 }
      ], { duration: CARD_PLAY_MS - delay, delay, fill: 'backwards', easing: 'ease-in-out' });
    });
  }

  function updatePlayButtons() {
    const ready = game.phase === 'playing' && game.current === 0 && performance.now() >= game.actionReadyAt;
    elements['pass-button'].disabled = !ready || !game.lead || game.lead.player === 0;
    elements['play-button'].disabled = !ready || selected.size === 0;
  }

  function advanceTurn(playerIndex) {
    const next = nextPlayer(playerIndex);
    if (game.lead && next === game.lead.player) {
      game.lead = null;
      // Both pass badges stay on the table until the new lead is played.
      game.lastPlays[next] = null;
    }
    game.current = next;
    game.actionReadyAt = playerIndex !== game.landlord && next !== game.landlord
      ? performance.now() + FARMER_GAP_MS : 0;
  }

  function playCards(playerIndex, cards, wildRank = null) {
    if (!game || game.phase !== 'playing' || game.current !== playerIndex) return false;
    const player = game.players[playerIndex];
    const ids = new Set(cards.map(card => card.id));
    if (ids.size !== cards.length || cards.some(card => !player.hand.includes(card))) return false;
    if (wouldStrandWild(player.hand, cards)) return false;
    const combo = evaluatePlay(cards, wildRank, player.hand.length);
    if (!combo) return false;
    const previous = game.lead && game.lead.player !== playerIndex ? game.lead.combo : null;
    if (!beats(combo, previous)) return false;
    player.hand = player.hand.filter(card => !ids.has(card.id));
    for (const id of ids) game.playedIds.add(id);
    player.plays++;
    game.lastPlays = game.lastPlays.map(last => last?.passed ? null : last);
    const played = wildRank ? sortHand([...cards], 'rank', wildRank) : [...cards];
    const origins = playCardOrigins(playerIndex, played);
    game.lastPlays[playerIndex] = { cards: played, combo };
    game.lead = { player: playerIndex, combo };
    const bomb = BOMB_RULES[combo.type];
    if (bomb) {
      const name = playerIndex === 0 ? '你' : game.players[playerIndex].name;
      const before = playerMultiplier(0);
      game.bombMultiplier *= bomb.factor;
      game.multiplierEvent = `${name}打出${TYPE_LABELS[combo.type]}，×${before} → ×${playerMultiplier(0)}`;
    }
    showSpeech(playerIndex, `${comboLabel(combo)}${combo.wildRank ? ` · 当作 ${rankLabel(combo.wildRank)}` : ''}`);
    if (playerIndex === 0) {
      selected = new Set();
      pendingWildRank = null;
      hintOptions = [];
      hintIndex = 0;
    }
    if (player.hand.length === 0) {
      endGame(playerIndex);
    } else {
      advanceTurn(playerIndex);
      const duration = combo.type === 'doubleBomb' ? HEAVY_BOMB_MS : CARD_PLAY_MS;
      game.actionReadyAt = Math.max(game.actionReadyAt, performance.now() + duration);
      render();
    }
    if (bomb) showBombEffect(playerIndex, combo.type);
    animateCardPlay(playerIndex, origins);
    if (game.phase === 'playing') scheduleAI();
    return true;
  }

  function passTurn(playerIndex) {
    if (!game || game.phase !== 'playing' || game.current !== playerIndex || !game.lead || game.lead.player === playerIndex) return false;
    elements.players[playerIndex].speech.classList.remove('visible');
    game.lastPlays[playerIndex] = { passed: true };
    advanceTurn(playerIndex);
    selected = new Set();
    pendingWildRank = null;
    hintOptions = [];
    render();
    scheduleAI();
    return true;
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
        if (teammateLeading) return 40;
        if (urgent) return -40;
        return farmer && !guard ? 0 : -9;
      }
      if (move.cards.length === counts[index]) return 1000;
      const { length, main, chain } = move.combo;
      const bomb = bombStrength(move.combo);
      let score = length * 4 + (chain > 1 ? 4 : 0) - main * .65 - bomb * 15 - (move.wildRank ? 4 : 0);
      if (urgent) score += bomb ? 30 : main * .9;
      if (farmer && !guard) {
        // A low lead lets the other farmer finish before the landlord can act.
        if (!lead && counts[next] <= 2 && length === counts[next] && !bomb) score += 36 - main;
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

  function landlordOptions(options, counts, landlord, lead) {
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

  function hasCoverFollowUp(hand, single, landlordCount) {
    const remaining = hand.filter(card => card.id !== single.cards[0].id);
    if (canGoOut(remaining, null)) return true;

    // A new lead should change the shape without giving the landlord a
    // matching last play, or shed a long combination in one turn.
    const leads = preferIntactBombs(remaining, strategyCandidates(remaining));
    return leads.some(({ combo }) => {
      if (combo.type === 'single' || bombStrength(combo)) return false;
      if (combo.length >= 5) return true;
      if (combo.length === landlordCount) return false;
      if (combo.type === 'pair') {
        return !combo.wildRank && remaining.filter(card => card.rank === combo.main).length === 2;
      }
      return true;
    });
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

  function farmerOptions(options, counts, index, lead, landlord, samples, hand) {
    const guard = nextPlayer(index) === landlord;
    const teammateLeading = lead && lead.player !== landlord;
    // Both callers take an immediate win first. Never spend a bomb on a partner otherwise.
    if (teammateLeading) {
      if (!guard || bombStrength(lead.combo)) return [null];
      options = options.filter(move => !move || !bombStrength(move.combo));
      // The landlord acts next. Cover a low single before considering a pass
      // based on hand sizes, even when our partner is close to finishing.
      if (lead.combo.type === 'single') {
        const singles = options.filter(move => move?.combo.type === 'single');
        if (!singles.length) return [null];
        if (counts[landlord] === 1) {
          return [singles.reduce((a, b) => a.combo.main > b.combo.main ? a : b)];
        }
        if (lead.combo.main < 12) {
          const high = singles.filter(move => move.combo.main >= 12 &&
            (move.combo.main < 15 || hasCoverFollowUp(hand, move, counts[landlord])));
          const loose = high.filter(move => hand.filter(card => card.rank === move.combo.main).length === 1);
          if (loose.length) return loose;
          // Keep the later endgame checks from reintroducing a reserved two or joker.
          options = options.filter(move => !move || move.combo.main < 15 || high.includes(move));
        }
      }
    }
    if (guard && counts[landlord] <= 4) {
      options = limitImmediateExit(options, counts[index], lead, landlord, samples.map(hands => hands[landlord]));
    }
    // Both farmers should shed weak cards before leading a bomb. Apply this
    // after checking immediate losses so a forced stop is never discarded.
    const quiet = options.filter(move => !move || !bombStrength(move.combo));
    if (quiet.length && quiet.length < options.length) {
      if (!lead || counts[landlord] >= LANDLORD_LONG_HAND) {
        options = quiet;
      } else if (counts[landlord] > 2 || quiet.some(Boolean)) {
        options = options.filter(move => !move || !bombStrength(move.combo) || hasBombFollowUp(hand, move));
      }
    }
    if (!guard) return options;
    if (counts[landlord] >= LANDLORD_LONG_HAND) return teammateLeading ? [null] : options;
    if (options.length === 1) return options;
    const ordinary = options.filter(move => move && !bombStrength(move.combo));
    if (teammateLeading && options.includes(null)) {
      if (counts[lead.player] <= 2 || lead.combo.main >= 12 || lead.combo.length > 2) return [null];
      // Only overtake a teammate to close a low single or pair before the landlord.
      const covers = ordinary.filter(move => move.combo.main >= 13);
      if (!covers.length) return [null];
      return covers;
    }
    if (!ordinary.length) return options;
    if (lead && lead.combo.length <= 2 && !bombStrength(lead.combo)) {
      const threshold = Math.min(13, Math.max(...ordinary.map(move => move.combo.main)));
      return options.filter(move => move && (bombStrength(move.combo) || move.combo.main >= threshold));
    }
    if (!lead) {
      const safeLeads = ordinary.filter(move => move.combo.length > 2 || move.combo.main >= 13);
      if (safeLeads.length) return options.filter(move => bombStrength(move.combo) || safeLeads.includes(move));
    }
    return options;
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
      return { hands: samples, exact: true };
    }
    // The deal distributes whole bombs. Keep some unseen fours together in
    // samples, while allowing split ranks and respecting the public bottom cards.
    const groups = new Map();
    for (const card of pool) {
      if (!groups.has(card.rank)) groups.set(card.rank, []);
      groups.get(card.rank).push(card);
    }
    const fours = [...groups.values()].filter(group => group.length === 4);
    const samples = Array.from({ length: count }, () => {
      const hands = known.map(hand => [...hand]);
      const slots = [...missing];
      const reserved = new Set();
      for (const group of shuffle(fours)) {
        if (Math.random() < .45) continue;
        const seats = unknown.filter(seat => slots[seat] >= 4);
        if (!seats.length) break;
        const seat = seats[Math.floor(Math.random() * seats.length)];
        hands[seat].push(...group);
        slots[seat] -= 4;
        reserved.add(group[0].rank);
      }
      const loose = shuffle(pool.filter(card => !reserved.has(card.rank)));
      for (const seat of unknown) hands[seat].push(...loose.splice(0, slots[seat]));
      return hands;
    });
    return { hands: samples.filter(hands => !hands.some(hand => wouldStrandWild(hand, []))), exact: false };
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
      const options = candidatesFor(hands[current]).filter(candidate => beats(candidate.combo, lead?.combo));
      if (!options.length && !lead) break;
      const counts = hands.map(hand => hand.length);
      if (options.some(candidate => candidate.cards.length === counts[current])) return Number((current === landlord) === (observer === landlord));
      move = twoBombFinish(hands[current], options, counts, current, lead, landlord);
      if (move) continue;
      const replies = computerOptions(hands[current], options, counts, current, lead, landlord, jokersLeft === 0);
      if (lead) replies.push(null);
      const choices = current === landlord
        ? landlordOptions(replies, counts, landlord, lead)
        : farmerOptions(replies, counts, current, lead, landlord, [hands], hands[current]);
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
    if (lead ? early : saved.length) return saved;
    if (intact.some(move => !move.wildRank && move.combo.type === 'bomb')) {
      return intact.filter(move => move.combo.type !== 'bomb' || !move.wildRank);
    }
    return intact;
  }

  function searchBudget(index, counts, options, lead) {
    if (!game.playedIds.size) return 650;
    const underPressure = counts.some((count, seat) =>
      (seat === game.landlord) !== (index === game.landlord) && count <= 4);
    if (underPressure && options.length >= 5) return SEARCH_MS;
    if (underPressure || counts[index] <= 5) return 3000;
    if (options.length <= 3) return 750;
    if (lead && bombStrength(lead.combo)) return 2500;
    return lead ? 1400 : 1800;
  }

  function chooseAIPlay(playerIndex, budget = 65) {
    const started = performance.now();
    const hand = game.players[playerIndex].hand;
    const lead = game.lead;
    let options = strategyCandidates(hand, { varyWings: true, preferLoose: true }).filter(candidate => beats(candidate.combo, lead?.combo));
    if (!options.length) return null;
    const winner = options.find(candidate => candidate.cards.length === hand.length);
    if (winner) return winner;
    const counts = game.players.map(player => player.hand.length);
    const finish = twoBombFinish(hand, options, counts, playerIndex, lead, game.landlord);
    if (finish) return finish;
    const jokersOut = game.playedIds.has('joker-small') && game.playedIds.has('joker-big');
    options = computerOptions(hand, options, counts, playerIndex, lead, game.landlord, jokersOut);
    if (lead) options.push(null);
    if (options.length === 1) return options[0];

    const samples = sampleHiddenHands(playerIndex, budget === SEARCH_MS ? 32 : 12);
    if (playerIndex === game.landlord) {
      options = landlordOptions(options, counts, game.landlord, lead);
    } else {
      options = farmerOptions(options, counts, playerIndex, lead, game.landlord, samples.hands, hand);
    }
    if (options.length === 1) return options[0];
    const ranked = rankComputerMoves(options, counts, playerIndex, lead, game.landlord);
    const limit = Math.min(budget, searchBudget(playerIndex, counts, options, lead));
    return searchMoves(ranked, samples, playerIndex, started + limit);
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
        outcomes.forEach((outcome, i) => { wins[i] += outcome; });
        completed++;
        if (cache.size > 512) cache.clear();
      }
      if (batch.exact) break;
      // Stop early when one move has a clear lead over all alternatives.
      if (completed >= 32) {
        const [first, second] = [...wins].sort((a, b) => b - a);
        if (first - second > 3 * Math.sqrt(completed)) break;
        if (wins.every(score => score === completed || score === 0)) break;
        if (completed >= 128 && second === completed) break;
      }
      batch = sampleHiddenHands(index, 32);
    }
    return pickMove(trials, wins, completed, batch.exact);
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

  function stopComputerSearch() {
    computerWorker?.terminate();
    computerWorker = null;
  }

  function startComputerSearch(index) {
    const hand = game.players[index].hand;
    const bidding = game.phase === 'bidding' || game.phase === 'robbing';
    const position = bidding ? { hand, phase: game.phase, multiplier: game.robMultiplier } : {
      landlord: game.landlord, lead: game.lead, bottom: game.bottom, playedIds: game.playedIds,
      players: game.players.map((player, seat) => ({
        hand: seat === index ? hand : new Array(player.hand.length)
      }))
    };
    // An inline worker also works when the game is opened directly from disk.
    const source = new Blob(['(', runGame.toString(), ')();'], { type: 'text/javascript' });
    const url = URL.createObjectURL(source);
    const finish = choice => {
      stopComputerSearch();
      window.clearTimeout(aiTimer);
      if (bidding) {
        chooseLandlord(index, choice);
        return;
      }
      // Thinking and animations count toward the same minimum interval.
      const bombReadyAt = choice && bombStrength(choice.combo) ? bombEffectUntil : 0;
      const remaining = Math.max(game.actionReadyAt, bombReadyAt) - performance.now();
      if (remaining > 0) {
        aiTimer = window.setTimeout(() => finish(choice), Math.ceil(remaining));
        return;
      }
      if (choice) {
        const ids = new Set(choice.cards.map(card => card.id));
        if (playCards(index, hand.filter(card => ids.has(card.id)), choice.wildRank)) return;
      }
      if (!passTurn(index)) playOnTimeout(index);
    };
    const fallback = () => finish(bidding
      ? shouldAIClaimLandlord(hand, position.phase, position.multiplier, 120)
      : chooseAIPlay(index));
    try {
      const worker = new Worker(url);
      computerWorker = worker;
      worker.onmessage = event => {
        if (computerWorker === worker) finish(event.data);
      };
      worker.onerror = () => {
        if (computerWorker === worker) fallback();
      };
      worker.postMessage({ position, index });
      aiTimer = window.setTimeout(fallback, (bidding ? BID_SEARCH_MS : SEARCH_MS) + 800);
    } catch {
      fallback();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function renderRoundScores(deltas) {
    const container = elements['round-scores'];
    container.replaceChildren();
    game.players.forEach((player, index) => {
      const meta = document.createElement('div');
      meta.className = 'round-score-meta';
      const name = document.createElement('strong');
      name.textContent = index === 0 ? '我' : player.name;
      const detail = document.createElement('span');
      detail.textContent = `${player.role === 'landlord' ? '地主' : '农民'} ×${playerMultiplier(index)}`;
      const scoreLine = document.createElement('span');
      scoreLine.className = 'round-score-points';
      scoreLine.textContent = `积分 ${formatPoints.format(scores[index])}（${formatDelta(deltas[index])}）`;
      const marks = document.createElement('div');
      marks.className = 'round-score-marks';
      renderAuctionMarks(marks, index);
      meta.append(name, detail, scoreLine, marks);
      container.append(meta);
    });
  }

  let fireworksFrame = null;

  function stopVictory() {
    if (fireworksFrame !== null) cancelAnimationFrame(fireworksFrame);
    fireworksFrame = null;
    elements.victory.classList.add('hidden');
  }

  function showVictory(winner, landlordWon) {
    elements['victory-title'].textContent = landlordWon ? '地主胜利！' : '农民胜利！';
    const message = game.spring ? `${game.spring}！${playerName(winner)}率先出完，倍数翻番！`
      : landlordWon ? `${playerName(winner)}率先出完，独赢全场！` : `${playerName(winner)}率先出完，农民联手获胜！`;
    elements['victory-message'].textContent = message;
    elements.victory.classList.remove('hidden');
    const canvas = elements.victory.querySelector('canvas');
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const radius = Math.min(width * .29, height * .25);
    const sparks = [];
    for (const [delay, x, y, color] of [
      [0, .25, .3, '#ffc456'], [.18, .76, .28, '#ff827b'],
      [.52, .53, .18, '#78e7ff'], [.85, .16, .61, '#ff9384'],
      [1.08, .83, .63, '#ffd568'], [1.34, .36, .25, '#ffe082'],
      [1.48, .67, .31, '#72eaff']
    ]) {
      for (let i = 0; i < 72; i++) {
        const angle = (i + Math.random()) * Math.PI * 2 / 72;
        const speed = radius * (.45 + Math.random() * .7);
        sparks.push({ delay, x: width * x, y: height * y, color: i % 4 ? color : '#fff6c8',
          dx: speed * Math.cos(angle), dy: speed * Math.sin(angle), life: .65 + Math.random() * .55 });
      }
    }
    const start = performance.now();
    function draw(now) {
      const elapsed = (now - start) / 1000;
      ctx.clearRect(0, 0, width, height);
      for (const spark of sparks) {
        const t = elapsed - spark.delay;
        if (t < 0 || t >= spark.life) continue;
        // Drag slows the expanding ring while gravity bends the trails down.
        const tail = Math.max(0, t - .055);
        const a = 1 - Math.exp(-3 * tail), b = 1 - Math.exp(-3 * t);
        ctx.beginPath();
        ctx.moveTo(spark.x + spark.dx * a, spark.y + spark.dy * a + radius * .45 * tail * tail);
        ctx.lineTo(spark.x + spark.dx * b, spark.y + spark.dy * b + radius * .45 * t * t);
        ctx.strokeStyle = spark.color;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 1 - t / spark.life;
        ctx.stroke();
      }
      fireworksFrame = requestAnimationFrame(draw);
    }
    fireworksFrame = requestAnimationFrame(draw);
  }

  function endGame(winner) {
    game.phase = 'over';
    game.winner = winner;
    game.current = winner;
    const landlordWon = winner === game.landlord;
    const before = playerMultiplier(0);
    if (landlordWon && game.players.every((player, index) => index === game.landlord || player.plays === 0)) {
      game.spring = '春天';
    } else if (!landlordWon && game.players[game.landlord].plays === 1) {
      game.spring = '反春';
    }
    if (game.spring) game.multiplierEvent = `${game.spring}，×${before} → ×${playerMultiplier(0)}`;
    const deltas = game.players.map((player, index) => {
      const playerWon = (player.role === 'landlord') === landlordWon;
      return (playerWon ? 1 : -1) * roundStake(index);
    });
    game.deltas = deltas;
    saveScores(scores.map((score, index) => score + deltas[index]));
    const humanWon = deltas[0] > 0;
    elements['result-title'].textContent = humanWon ? '本局胜利' : '本局落败';
    const factors = [`${landlordWon ? '地主' : '农民'}获胜`, `底分 ${BASE_STAKE}`];
    if (game.robMultiplier > 1) factors.push(`抢地主 ×${game.robMultiplier}`);
    if (game.bombMultiplier > 1) factors.push(`炸弹 ×${game.bombMultiplier}`);
    if (game.spring) factors.push(`${game.spring} ×2`);
    elements['result-detail'].textContent = factors.join(' · ');
    elements['result-score'].textContent = formatDelta(deltas[0]);
    elements['result-total'].textContent = formatPoints.format(scores[0]);
    elements['round-result'].querySelector('details').open = false;
    renderRoundScores(deltas);
    render();
    showVictory(winner, landlordWon);
    const finishedRound = game;
    window.setTimeout(() => {
      if (game !== finishedRound) return;
      stopVictory();
      game.settled = true;
      render();
      elements['result-title'].focus();
    }, 2500);
  }

  function scheduleAI() {
    window.clearTimeout(aiTimer);
    if (!game || game.phase === 'over') return;
    if (game.current === 0) {
      // Allow selection and hints while the previous play is visible.
      const remaining = game.actionReadyAt - performance.now();
      if (remaining > 0) aiTimer = window.setTimeout(scheduleAI, Math.ceil(remaining));
      else updatePlayButtons();
      return;
    }
    if (game.phase === 'playing') {
      startComputerSearch(game.current);
      return;
    }
    // Some speech engines never report completion. Always let the turn proceed.
    const announcement = lastAnnouncement;
    const deadline = Date.now() + 1800;
    function act() {
      if (!game || game.current === 0 || game.phase === 'over') return;
      if (announcement && lastAnnouncement === announcement && Date.now() < deadline) {
        aiTimer = window.setTimeout(act, 60);
        return;
      }
      if (announcement && lastAnnouncement === announcement) {
        lastAnnouncement = null;
        window.speechSynthesis.cancel();
      }
      if (game.phase === 'bidding' || game.phase === 'robbing') {
        startComputerSearch(game.current);
      }
    }
    aiTimer = window.setTimeout(act, 300 + Math.random() * 200);
  }

  function showWingRule(combo) {
    if (combo.type === 'airplane') {
      setStatus(`飞机需要带 ${combo.chain} 张`, '每组三张带一张单牌，只有一次出完手牌时可以不带', '×');
      return;
    }
    setStatus('三张需要带一张', '只有最后一手才能三张不带', '×');
  }

  function submitHumanPlay() {
    if (!game || game.phase !== 'playing' || game.current !== 0 || performance.now() < game.actionReadyAt) return;
    const hand = game.players[0].hand;
    const cards = hand.filter(card => selected.has(card.id));
    if (!cards.length) return;
    const previous = game.lead && game.lead.player !== 0 ? game.lead.combo : null;
    const wildRank = autoWildRank(cards, previous, pendingWildRank, hand.length)
      ?? autoWildRank(cards, null, pendingWildRank, hand.length);
    const combo = evaluatePlay(cards, wildRank, hand.length);
    if (!combo) {
      const bare = evaluatePlay(cards, autoWildRank(cards, null, pendingWildRank));
      if (needsWing(hand.length, bare)) return showWingRule(bare);
      setStatus('这手牌不符合规则', cards.some(card => card.wild) ? '任意牌无法与所选牌组成合法牌型，请重新选择' : '请重新选择牌型', '×');
      return;
    }
    if (wouldStrandWild(hand, cards)) {
      setStatus('任意牌需要搭配普通牌', '请为任意牌留一张 3 到 2 的牌，或这手一起打出', '×');
      return;
    }
    if (!beats(combo, previous)) {
      let detail = `需要同牌型、同张数且更大的${comboLabel(previous)}，或使用炸弹`;
      if (previous.type === 'bomb') detail = '需要更大的四张炸弹、王炸或五张炸弹';
      if (previous.type === 'rocket') detail = '五张炸弹可以压过王炸';
      if (previous.type === 'doubleBomb') detail = '本局唯一的五张炸弹已打出，请选择“不出”';
      setStatus('这手牌压不过上一手', detail, '×');
      return;
    }
    playCards(0, cards, wildRank);
  }

  function rankHints(hand, previous) {
    const counts = new Array(18).fill(0);
    for (const card of hand) counts[card.rank]++;
    const splitPenalty = [0, 0, 1, 3, 7];
    const rated = [];
    for (const candidate of strategyCandidates(hand, { varyWings: true })) {
      if (!beats(candidate.combo, previous)) continue;
      const used = new Array(18).fill(0);
      for (const card of candidate.cards) used[card.rank]++;
      let splits = 0;
      for (let rank = 3; rank <= 15; rank++) {
        if (used[rank] > 0 && used[rank] < counts[rank]) splits += splitPenalty[counts[rank]];
      }
      if (counts[16] && counts[17] && used[16] !== used[17]) splits += splitPenalty[4];
      const value = candidate.combo.main * 2 + candidate.cards.length + (candidate.wildRank ? 20 : 0);
      rated.push({ candidate, finishes: Number(candidate.cards.length === hand.length), splits, value });
    }
    const fours = counts.filter(count => count === 4).length;
    const reserve = candidate => counts[0] && Number(spendsReserve(candidate, fours));
    rated.sort((a, b) =>
      b.finishes - a.finishes ||
      reserve(a.candidate) - reserve(b.candidate) ||
      bombStrength(a.candidate.combo) - bombStrength(b.candidate.combo) ||
      a.splits - b.splits || a.value - b.value
    );
    return preferIntactBombs(hand, rated.map(({ candidate }) => candidate));
  }

  function useHint() {
    if (!game || game.phase !== 'playing' || game.current !== 0) return;
    const previous = game.lead && game.lead.player !== 0 ? game.lead.combo : null;
    if (!hintOptions.length) {
      hintOptions = rankHints(game.players[0].hand, previous);
      hintIndex = 0;
    }
    if (!hintOptions.length) {
      setStatus('没有能大过的牌', '可以选择“不出”', '—');
      return;
    }
    const hint = hintOptions[hintIndex % hintOptions.length];
    hintIndex++;
    selected = new Set(hint.cards.map(card => card.id));
    pendingWildRank = hint.wildRank;
    renderHumanHand();
    updatePlayButtons();
    setStatus(`提示：${comboLabel(hint.combo)}`, hint.wildRank ? `任意牌当作 ${rankLabel(hint.wildRank)}，再次点击提示可换一手` : '再次点击提示可换一手', '✦');
  }

  function bindEvents() {
    document.getElementById('hide-result').addEventListener('click', () => {
      game.reviewing = true;
      render();
      elements['show-result'].focus();
    });
    elements['show-result'].addEventListener('click', () => {
      game.reviewing = false;
      render();
      elements['result-title'].focus();
    });
    document.getElementById('new-game-button').addEventListener('click', startNextRound);
    function playAgain() {
      startNextRound();
      announce('再来一局');
      elements['game-table'].scrollIntoView({ block: 'start' });
    }
    elements['table-play-again'].addEventListener('click', playAgain);
    document.getElementById('play-again-button').addEventListener('click', playAgain);
    document.getElementById('rules-button').addEventListener('click', () => elements['rules-dialog'].showModal());
    document.getElementById('reset-score-button').addEventListener('click', () => {
      elements['reset-score-dialog'].returnValue = '';
      elements['reset-score-dialog'].showModal();
    });
    elements['reset-score-dialog'].addEventListener('submit', event => {
      if (event.submitter?.value === 'reset') resetScores();
    });
    document.getElementById('play-button').addEventListener('click', submitHumanPlay);
    document.getElementById('pass-button').addEventListener('click', () => passTurn(0));
    document.getElementById('hint-button').addEventListener('click', useHint);
    document.getElementById('sort-button').addEventListener('click', () => {
      sortMode = sortMode === 'rank' ? 'count' : 'rank';
      sortHand(game.players[0].hand, sortMode);
      renderHumanHand();
      document.getElementById('sort-button').textContent = sortMode === 'rank' ? '按张数排序' : '按点数排序';
    });
    elements['decline-landlord'].addEventListener('click', () => chooseLandlord(0, false));
    elements['claim-landlord'].addEventListener('click', () => chooseLandlord(0, true));
    document.getElementById('start-deal').addEventListener('click', () => {
      if (game.phase !== 'ready') return;
      announce('开始');
      beginDeal();
    });
    bindHandEvents();
  }

  function updateSelection() {
    pendingWildRank = null;
    hintOptions = [];
    hintIndex = 0;
    renderHumanHand();
    updatePlayButtons();
    if (!selected.size) {
      updateDefaultStatus();
      return;
    }
    const hand = game.players[0].hand;
    const cards = hand.filter(card => selected.has(card.id));
    const previous = game.lead?.combo ?? null;
    const wildRank = autoWildRank(cards, previous, null, hand.length);
    const combo = evaluatePlay(cards, wildRank, hand.length);
    if (!combo) {
      const bare = evaluatePlay(cards, autoWildRank(cards));
      if (needsWing(hand.length, bare)) return showWingRule(bare);
    }
    if (!combo || !beats(combo, previous)) {
      setStatus(`已选 ${cards.length} 张`, '请调整选牌，点击手牌区空白可清空', '♠');
    } else if (wouldStrandWild(hand, cards)) {
      setStatus('任意牌需要搭配普通牌', '请为任意牌留一张 3 到 2 的牌，或这手一起打出', '×');
    } else {
      if (carriesRocket(cards, combo)) return setStatus('已选四带二', '可带大小王，但四带二不计炸弹或王炸倍数', '♠');
      setStatus(`已选 ${comboLabel(combo)}`, `共 ${cards.length} 张，双击所选牌或点击“出牌”`, '♠');
    }
  }

  function bindHandEvents() {
    const hand = elements['human-hand'];
    let drag = null;
    let suppressClick = false;
    const canSelect = () => game.phase === 'playing' && game.current === 0;

    hand.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || !canSelect()) return;
      suppressClick = false;
      const card = event.target.closest('[data-card-id]');
      if (!card) return;
      const cards = Array.from(hand.children);
      const start = cards.indexOf(card);
      drag = {
        pointer: event.pointerId, cards, start, end: start, adding: !selected.has(card.dataset.cardId),
        x: event.clientX, y: event.clientY
      };
      card.setPointerCapture(event.pointerId);
    });

    hand.addEventListener('pointermove', event => {
      if (drag?.pointer !== event.pointerId) return;
      const tolerance = event.pointerType === 'touch' ? 7 : 5;
      if (!suppressClick && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < tolerance) return;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-card-id]');
      const end = drag.cards.indexOf(target);
      if (end < 0 || end === drag.end) return;
      // Crossing a card edge by a few pixels should not extend the selection.
      const from = drag.cards[drag.end].getBoundingClientRect();
      const to = target.getBoundingClientRect();
      const sameRow = Math.abs(from.top - to.top) < to.height / 2;
      const x = event.clientX - (sameRow ? Math.sign(to.left - from.left) * tolerance : 0);
      const y = event.clientY - (sameRow ? 0 : Math.sign(to.top - from.top) * tolerance);
      if (!target.contains(document.elementFromPoint(x, y))) return;
      drag.end = end;
      suppressClick = true;
      lastHandClick = null;
      const first = Math.min(drag.start, end);
      const last = Math.max(drag.start, end);
      drag.cards.forEach((card, index) => {
        card.classList.toggle('in-range', index >= first && index <= last);
      });
    });

    hand.addEventListener('pointerup', event => {
      if (drag?.pointer !== event.pointerId) return;
      const { cards, adding } = drag;
      drag = null;
      if (!suppressClick || !canSelect() || !hand.contains(cards[0])) return;
      for (const card of cards) {
        if (!card.classList.contains('in-range')) continue;
        if (adding) selected.add(card.dataset.cardId);
        else selected.delete(card.dataset.cardId);
      }
      updateSelection();
    });

    hand.addEventListener('lostpointercapture', event => {
      if (drag?.pointer !== event.pointerId) return;
      drag.cards.forEach(card => card.classList.remove('in-range'));
      drag = null;
    });

    hand.addEventListener('click', event => {
      if (!canSelect() || (suppressClick && event.detail > 0)) return;
      const card = event.target.closest('[data-card-id]');
      if (!card) {
        selected.clear();
        updateSelection();
        return;
      }
      const id = card.dataset.cardId;
      const now = performance.now();
      const doubleClick = event.detail > 0 && lastHandClick?.id === id &&
        now - lastHandClick.time < 350 &&
        Math.hypot(event.clientX - lastHandClick.x, event.clientY - lastHandClick.y) <=
          (event.pointerType === 'touch' ? 10 : 6);
      if (doubleClick || !selected.has(id)) selected.add(id);
      else selected.delete(id);
      updateSelection();
      if (doubleClick) submitHumanPlay();
      else if (event.detail > 0) lastHandClick = { id, time: now, x: event.clientX, y: event.clientY };
    });
  }

  function init() {
    if (window.speechSynthesis) {
      selectMandarinVoice();
      window.speechSynthesis.addEventListener('voiceschanged', selectMandarinVoice);
    }
    cacheElements();
    scores = loadScores();
    bindEvents();
    newGame();
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createDeck, shuffle, sortHand, evaluatePlay, beats, autoWildRank, generateCandidates };
  }
  if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
    self.onmessage = ({ data }) => {
      game = data.position;
      if (game.phase === 'bidding' || game.phase === 'robbing') {
        self.postMessage(shouldAIClaimLandlord(game.hand, game.phase, game.multiplier, BID_SEARCH_MS));
      } else {
        self.postMessage(chooseAIPlay(data.index, SEARCH_MS));
      }
    };
  } else if (typeof document !== 'undefined') init();
})();
