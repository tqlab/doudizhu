// Synthetic endgames. Draw without replacement, with no inferred play
// history before the last trick. All four public bottom cards are spent.
const { createDeck, shuffle, evaluatePlay, nextPlayer, wouldStrandWild, sortHand } = require('../game');

function singlesPosition(landlord, kind, seed) {
  const high = kind === 'kq' ? 13 : 4 + Math.floor(Math.random() * 14);
  const low = kind === 'kq' ? 12 : 3 + Math.floor(Math.random() * (Math.min(high, 16) - 3));
  const rank = kind === 'kq' ? 3 + Math.floor(seed / 6) % 9 :
    3 + Math.floor(Math.random() * (high - 3));
  const deck = shuffle(createDeck());
  const take = r => deck.splice(deck.findIndex(c => c.rank === r), 1)[0];
  const players = Array.from({length: 3}, () => ({hand: []}));
  players[landlord].hand = [take(high), take(low)];
  const card = take(rank);
  const next = nextPlayer(landlord);
  const previous = nextPlayer(next);
  const owner = seed % 2 ? previous : next;
  for (const seat of [previous, next]) {
    const count = 1 + Math.floor(Math.random() * 8);
    let hand;
    do {
      hand = shuffle(deck).slice(0, count);
    } while (wouldStrandWild(hand, []));
    players[seat].hand = sortHand(hand);
    for (const c of hand) deck.splice(deck.indexOf(c), 1);
  }
  const lead = {player: owner, combo: evaluatePlay([card])};
  const history = [{seat: owner, combo: lead.combo, played: [rank]}];
  if (owner !== previous) history.push({seat: previous, passed: lead.combo, owner});
  const playedIds = new Set([...deck, card].map(c => c.id));
  return {players, lead, playedIds, history, landlord, bottom: deck.slice(0,4)};
}
module.exports = { singlesPosition };
