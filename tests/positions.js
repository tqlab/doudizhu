const { createDeck, evaluatePlay } = require('../game');

function position(ranks, last, owner = 2, known = ranks[0].length) {
  const pool = createDeck();
  const take = list => list.map(rank => {
    const i = pool.findIndex(card => card.rank === rank);
    if (i < 0) throw Error('Invalid fixture');
    return pool.splice(i, 1)[0];
  });
  const players = ranks.map(list => ({ hand: take(list) }));
  const playedIds = new Set(pool.map(card => card.id));
  const lead = last ? { player: owner, combo: evaluatePlay(take(last)) } : null;
  const bottom = players[0].hand.slice(0, known).concat(pool.slice(0, 4 - known));
  return { landlord: 0, players, bottom, playedIds, lead, history: [] };
}

function publicView(state, index) {
  return { ...state, players: state.players.map(({ hand }, i) =>
    ({ hand: index === i ? hand : Array(hand.length) })) };
}
module.exports = { position, publicView };
