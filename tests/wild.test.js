const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeck, evaluatePlay, generateCandidates, decide, autoWildRank } = require('../game');
const { position, publicView } = require('./positions');

function view(hand, last = null, seat = 1, owner = 0) {
  const rest = [3,4,5,7,8,9,10,11,13,14,15].filter(rank =>
    hand.filter(r => r === rank).length + (last || []).filter(r => r === rank).length < 3);
  const hands = [rest,rest,rest];
  hands[seat] = hand;
  return publicView(position(hands,last,owner,0),seat);
}

test('a last triple and wild score as a bomb on every rank, even over a triple with a wing', () => {
  for (let rank = 3; rank <= 15; rank++) {
    for (const seat of [0,1,2]) {
      for (const last of [null,rank === 3 ? [4,4,4,5] : [3,3,3,5]]) {
        const state = view([rank,rank,rank,0],last,seat,seat ? 0 : 1);
        const move = decide(state,seat,0);
        assert.equal(move.combo.type,'bomb');
        assert.equal(move.wildRank,rank);
        assert.equal(autoWildRank(move.cards,state.lead?.combo),rank);
      }
    }
  }
});

test('a five-card bomb guarantees the lead for the final single, pair or run', () => {
  for (const rest of [[3],[17],[15,15],[3,4,5,6,7]]) {
    for (const seat of [0,1,2]) {
      const state = view([0,12,12,12,12,...rest],null,seat);
      const move = decide(state,seat,0);
      assert.equal(move.combo.type,'doubleBomb');
      assert.deepEqual(state.players[seat].hand.filter(c => !move.cards.includes(c)).map(c => c.rank),rest);
    }
  }
});

test('do not spend the five-card bomb to overtake a partner with a safe lead', () => {
  const state = view([0,12,12,12,12,15,15],[10,10],1,2);
  assert.equal(decide(state,1,65),null);
});

test('keep the triple and wild together when shedding spare pairs or singles', () => {
  for (const rest of [[3,7,9],[8,8,3,5]]) {
    const state = view([0,12,12,12,...rest]);
    for (const budget of [0,65]) {
      const move = decide(state,1,budget);
      assert.ok(move.cards.every(c => rest.includes(c.rank)));
    }
  }
});

test('use a wild to complete a run over the opponent and leave a natural four', () => {
  for (const [cards, last, type] of [
    [[4,5,6,8],[3,4,5,6,7],'straight'],
    [[4,4,5,6,6],[3,3,4,4,5,5],'pairStraight'],
    [[5,5,5,6,6,7,8],[3,3,3,4,4,4,9,10],'airplane']
  ]) {
    const state = view([0,12,12,12,12,...cards],last);
    const move = decide(state,1,0);
    assert.equal(move?.combo.type,type);
    assert.ok(move.wildRank);
    assert.ok(move.cards.every(c => c.rank !== 12));
  }
});

test('every legal wild finish through six cards is generated and no move strands the wild', () => {
  const deck = createDeck();
  const groups = Array.from({length:18}, (_,r) => deck.filter(c => c.rank === r));
  const hand = [groups[0][0]];
  function visit(low) {
    const options = generateCandidates(hand,{varyWings:true,preferLoose:true});
    const finishes = new Set(options.filter(m => m.cards.length === hand.length)
      .map(m => m.combo.type + ':' + m.combo.main));
    for (let rank = 3; rank <= 15; rank++) {
      const play = evaluatePlay(hand,rank);
      if (play) assert.ok(finishes.has(play.type + ':' + play.main), hand.map(c=>c.rank).join(','));
    }
    for (const move of options) {
      if (!move.wildRank) {
        assert.ok(hand.some(c => !c.wild && !c.joker && !move.cards.includes(c)));
      }
    }
    if (hand.length === 6) return;
    for (let rank = low; rank <= 17; rank++) {
      const card = groups[rank].find(c => !hand.includes(c));
      if (!card) continue;
      hand.push(card);
      visit(rank);
      hand.pop();
    }
  }
  visit(3);
});

test('a non-final wild kicker still follows the same type and an explicit rank is respected', () => {
  const state = view([12,12,12,0],[5,5,5,4]);
  const cards = state.players[1].hand;
  const previous = state.lead.combo;
  assert.equal(evaluatePlay(cards,autoWildRank(cards,previous,null,7)).type,'tripleSingle');
  assert.equal(autoWildRank(cards,previous,8,4),8);
});
