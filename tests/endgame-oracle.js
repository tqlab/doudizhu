// Independent exhaustive referee for small, publicly determined farmer turns.
// The policy only gets the public view. The referee enumerates subsets without
// using the policy's candidate generator, pruning, scoring or search deadline.
const assert = require('node:assert/strict');
const { decide, createDeck, shuffle, beats, evaluatePlay, wouldStrandWild, nextPlayer, inferHands } = require('../game');
const { position, publicView } = require('./positions');

function legal(hand, lead) {
  const moves = new Map();
  if (lead) moves.set('pass', null);
  for (let mask = 1; mask < 1 << hand.length; mask++) {
    const cards = hand.filter((_,i) => mask & (1 << i));
    if (wouldStrandWild(hand, cards)) continue;
    const wild = cards.some(c => c.wild);
    for (let rank = wild ? 3 : 0; rank <= (wild ? 15 : 0); rank++) {
      const combo = evaluatePlay(cards, rank || null, hand.length);
      if (!beats(combo, lead?.combo)) continue;
      const key = JSON.stringify([cards.map(c => c.rank).sort(), combo.type, combo.main]);
      moves.set(key, { cards, combo });
    }
  }
  return [...moves.values()];
}

function referee(state, actor) {
  const memo = new Map();
  function win(hands,seat,lead,move) {
    if (move) {
      if (move.cards.length === hands[seat].length) return seat !== state.landlord;
      hands = hands.slice();
      hands[seat] = hands[seat].filter(c => !move.cards.includes(c));
      lead = {player:seat, combo:move.combo};
    }
    seat = nextPlayer(seat);
    if (lead?.player === seat) lead = null;
    const key = JSON.stringify([hands.map(h => h.map(c => c.rank)),seat,lead]);
    if (memo.has(key)) return memo.get(key);
    const farmer = seat !== state.landlord;
    const canForce = legal(hands[seat],lead).some(m => win(hands,seat,lead,m) === farmer);
    const answer = canForce ? farmer : !farmer;
    memo.set(key,answer);
    return answer;
  }
  const hands = state.players.map(p => p.hand);
  const options = legal(hands[actor],state.lead);
  return {options, wins:move => win(hands,actor,state.lead,move)};
}

function check(state, actor) {
  const view = publicView(state,actor);
  const batch = inferHands(view,actor);
  if (!batch.exact || batch.hands.length !== 1) return;
  const {options,wins} = referee(state,actor);
  if (options.length < 2) return;
  const winners = options.filter(wins);
  if (!winners.length || winners.length === options.length) return;
  const move = decide(view,actor,2400);
  return wins(move);
}

module.exports = {referee};

if (require.main === module) for (const [total, attempts, expected] of [
  [10,2000,374], [11,5500,171], [12,1200,26], [13,1200,8], [14,1200,1]
]) {
  let seed = 10, tested = 0, missed = 0;
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296;
  const deck = createDeck();
  for (let i = 0; i < attempts; i++) {
    const pool = shuffle(deck,random);
    const take = k => pool.splice(0,k).map(c => c.rank);
    const actor = 1 + i%2;
    const small = total === 10;
    const lengths = Array.from({length:3}, () => 1 + Math.floor(random() * (small ? 3 : 4)));
    lengths[actor] = small ? 2 + Math.floor(random()*4) : 4 + Math.floor(random()*3);
    const size = lengths.reduce((a,b) => a+b);
    if (small ? size > total : size !== total) continue;
    const hands = lengths.map(take);
    const previous = i%4 < 2 ? null : take(1);
    if (previous?.[0] === 0) continue;
    const state = position(hands,previous,0);
    if (state.players.some(p => wouldStrandWild(p.hand,[]))) continue;
    const won = check(state,actor);
    if (won === undefined) continue;
    tested++;
    if (!won) {
      missed++;
      console.error({hands,actor,previous});
    }
  }
  console.log({ total, attempts, tested, missed });
  assert.equal(tested,expected);
  assert.equal(missed,0);
}
