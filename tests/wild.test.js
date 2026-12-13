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

test('lead 66, retake with the five-card bomb and finish on 5', () => {
  const four = [12,12,12,12];
  const rivals = [7,8,9,10];
  for (const seat of [0,1,2]) {
    const state = (hand, last = null) => {
      const hands = [rivals,rivals,rivals];
      hands[seat] = hand;
      return publicView(position(hands,last,seat === 0 ? 1 : 0,0),seat);
    };
    for (const budget of [0,65,2400]) {
      const first = decide(state([...four,6,6,5,0]),seat,budget);
      assert.deepEqual(first.cards.map(c => c.rank),[6,6]);
      for (const last of [null,[11,11],[14,14,14,14],[16,17]]) {
        const next = state([...four,5,0],last);
        const move = decide(next,seat,budget);
        assert.equal(move.combo.type,'doubleBomb');
        assert.equal(move.wildRank,12);
        const rest = next.players[seat].hand.filter(c => !move.cards.includes(c));
        assert.deepEqual(rest.map(c => c.rank),[5]);
        assert.equal(decide(state([5]),seat,budget).combo.type,'single');
      }
    }
  }
});

test('save the heavy bomb across all distinct natural four, pair and singleton ranks', () => {
  const ranks = Array.from({length:13}, (_,i) => i+3);
  for (const four of ranks) for (const pair of ranks) for (const single of ranks) {
    if (new Set([four,pair,single]).size < 3) continue;
    const rivals = ranks.filter(r => ![four,pair,single].includes(r)).slice(0,4);
    const hand = [0,single,pair,pair,four,four,four,four];
    for (const seat of [0,1,2]) {
      const hands = [rivals,rivals,rivals];
      hands[seat] = hand;
      const state = publicView(position(hands,null,0,0),seat);
      const move = decide(state,seat,0);
      assert.deepEqual(move.cards.map(c => c.rank),[pair,pair]);
    }
  }
});

test('take the immediate eight-card win against possible finishing bombs or a matching lead', () => {
  const hand = [12,12,12,12,6,6,5,0];
  for (const [hands,seat,known,last] of [
    [[[16,17],hand,[7,8,10,11]],1,0,null],
    [[hand,[7,8,10,16],[9,17]],0,0,null],
    [[[9,9,9,9],hand,[7,8,10,11]],1,4,null],
    [[[7,8,10,11],hand,[7,8,10,11]],1,0,[4,4,4,4,3,3,9,9]]
  ]) {
    const state = publicView(position(hands,last,0,known),seat);
    assert.equal(decide(state,seat,65).combo.type,'fourTwoPairs');
  }
});

const heavyHand = [12,12,12,12,6,6,5,0];

test('choose the safe opener from known bottom cards, including lower and higher pairs', () => {
  for (const seat of [1,2]) {
    for (const [ranks,type] of [
      [[14,13],'pair'], [[4,4],'pair'], [[9,9],'single'], [[16,17],'fourTwoPairs'],
      [[17],'pair'], [[9,9,9],'pair'], [[9,9,9,9],'fourTwoPairs']
    ]) {
      const hands = [ranks,[7,8,16,17].filter(r => !ranks.includes(r)),[3,4,10]];
      hands[seat] = heavyHand;
      const state = publicView(position(hands,null,0,ranks.length),seat);
      for (const budget of [0,65,2400]) {
        const move = decide(state,seat,budget);
        assert.equal(move.combo.type,type);
        if (type === 'single') assert.equal(move.combo.main,5);
        if (type === 'pair') assert.equal(move.combo.main,6);
      }
    }
  }
});

test('both defenders must be safe across every split, including a possible rocket', () => {
  for (const [left,right,type] of [
    [[7,8,10,11],[9,9],'single'],
    [[9,10],[9,11],'single'],
    [[9,10],[13,11],'pair'],
    [[9,9],[14],'fourTwoPairs'],
    [[9,9],[3],'fourTwoPairs'],
    [[9,16],[10,17],'fourTwoPairs'],
    [[9,9,8,8],[9,9,7,7],'fourTwoPairs']
  ]) {
    const state = publicView(position([heavyHand,left,right],null,0,0),0);
    assert.equal(decide(state,0,0).combo.type,type);
  }
});

test('keep the pair after a safe single, with or without a partner covering the lead', () => {
  const state = publicView(position([[9],[12,12,12,12,0,6,6],[7,8,10]], [11],2,0),1);
  state.history = [
    {seat:1,combo:{type:'single',length:1,main:5},played:[5]},
    {seat:0,passed:{type:'single',length:1,main:5},owner:1},
    {seat:2,combo:state.lead.combo,played:[11]}
  ];
  for (const owner of [2,0]) {
    state.lead.player = owner;
    const move = decide(state,1,0);
    assert.equal(move.combo.type,'doubleBomb');
    assert.deepEqual(state.players[1].hand.filter(c => !move.cards.includes(c)).map(c => c.rank),[6,6]);
  }
});

test('all 103 legal two-card rank combinations choose the safe opening on either farmer seat', () => {
  let cases = 0;
  for (let a = 3; a <= 17; a++) for (let b = a; b <= 17; b++) {
    if (a === 12 || b === 12 || (a === b && a >= 16)) continue;
    const expected = a === 16 && b === 17 ? 'fourTwoPairs' : a === b && a > 6 ? 'single' : 'pair';
    for (const seat of [1,2]) {
      const hands = [[a,b],[3,4,7],[3,4,7]];
      hands[seat] = heavyHand;
      const state = publicView(position(hands,null,0,2),seat);
      assert.equal(decide(state,seat,0).combo.type,expected,JSON.stringify({a,b,seat}));
    }
    cases++;
  }
  assert.equal(cases,103);
});
