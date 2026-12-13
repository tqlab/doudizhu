const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeck, evaluatePlay, autoWildRank, beats, generateCandidates, decide } = require('../game');
const { position, publicView } = require('./positions');

function cards(ranks) {
  const pool = createDeck();
  return ranks.map(r => {
    const index = pool.findIndex(c => c.rank === r);
    assert.notEqual(index,-1);
    return pool.splice(index,1)[0];
  });
}

function play(ranks, handSize = 17) {
  const hand = cards(ranks);
  return evaluatePlay(hand,autoWildRank(hand,null,null,handSize),handSize);
}

test('triples can lead mid-hand, and only matching types compare by core', () => {
  const bare = play([6,6,6]);
  const single = play([6,6,6,8]);
  const pair = play([6,6,6,15,15]);
  const two = play([6,6,6,6,8,8]);
  const pairs = play([6,6,6,6,8,8,15,15]);
  assert.deepEqual([bare,single,pair,two,pairs].map(p => p.type),
    ['triple','tripleSingle','triplePair','fourTwo','fourTwoPairs']);
  assert.ok(beats(play([7,7,7]),bare));
  assert.ok(beats(play([7,7,7,3,3]),pair));
  assert.ok(beats(play([7,7,7,7,3,3,4,4]),pairs));
  assert.ok(!beats(play([6,6,6,3,3]),pair));
  assert.ok(!beats(play([7,7,7,3,3]),play([3,4,5,6,7])));
  assert.ok(!beats(play([7,7,7,7,3,3,4,4]),play([3,3,4,4,5,5,6,6])));
  for (const move of [bare,pair,pairs]) {
    assert.ok(beats(play([3,3,3,3]),move));
    assert.ok(!beats(move,play([3,3,3,3])));
  }
});

test('attachments require distinct real pair ranks and do not change airplane rules', () => {
  for (const ranks of [[6,6,6,4,5],[6,6,6,16,17],[6,6,6,6,7,7,7,7],
    [6,6,6,6,7,7,8,9],[6,6,6,6,7,7,16,17],[6,6,6,7,7,7]]) {
    assert.equal(play(ranks),null);
  }
  assert.equal(play([6,6,6,7,7,7],6).type,'airplane');
});

test('wild can fill the core or either attached pair in AI and hint candidates', () => {
  for (const [type, ranks, main] of [
    ['triple',[7,7,0],7],
    ['triplePair',[7,7,0,3,3],7],
    ['triplePair',[7,7,7,3,0],7],
    ['fourTwoPairs',[7,7,7,0,3,3,15,15],7],
    ['fourTwoPairs',[7,7,7,7,3,0,15,15],7],
    ['fourTwoPairs',[7,7,7,7,3,3,15,0],7]
  ]) {
    const hand = cards([...ranks,10]);
    assert.equal(play(ranks).type,type);
    for (const mode of [{},{forHint:true},{varyWings:true,preferLoose:true}]) {
      assert.ok(generateCandidates(hand,mode).some(m => m.combo.type === type &&
        m.combo.main === main && m.wildRank && !m.cards.includes(hand.at(-1))));
    }
  }
});

test('AI can go out with the new types, including four with two pairs instead of splitting the hand', () => {
  for (const [hand,last,type] of [
    [[8,8,8],[7,7,7],'triple'],
    [[8,8,8,9,9],[7,7,7,15,15],'triplePair'],
    [[8,8,8,8,3,3,4,4],[7,7,7,7,10,10,11,11],'fourTwoPairs'],
    [[0,12,12,12,8,8,3,3],null,'fourTwoPairs']
  ]) {
    const state = publicView(position([[5,6,9,10,11,13,14,15],hand,[4,6]], last,0,0),1);
    const move = decide(state,1,65);
    assert.equal(move?.combo.type,type);
    assert.equal(move.cards.length,hand.length);
  }
});

test('all natural core and pair combinations are generated before the last turn', () => {
  const ranks = Array.from({length:13}, (_,i) => i+3);
  for (const core of ranks) {
    const wings = ranks.filter(r => r !== core);
    const triple = [core,core,core];
    for (const a of wings) {
      const pair = [...triple,a,a];
      const has = (ranks,type) => generateCandidates(cards([...ranks,16]))
        .some(m => m.combo.type === type && m.combo.main === core && m.cards.length === ranks.length);
      assert.ok(has(pair,'triplePair'));
      for (const b of wings) if (b > a) assert.ok(has([...pair,core,b,b],'fourTwoPairs'));
    }
  }
});
