const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../game');
const { publicView, position } = require('./positions');

// Each pair has the same lead and opponent cards. Replace loose cards
// with a closing pair and only then does taking control save the game.
for (const [name,landlord,partner,lead,control,loose,rescue] of [
  ['single with a two-card partner',[12],[4,5],[7],[13],[11,8],'single'],
  ['triple',[14,14,14],[3],[9,9,9],[7,7,7,7],[4,6,8],'bomb'],
  ['triple with kicker',[14,14,14,5],[3],[9,9,9,4],[7,7,7,7],[4,6,8],'bomb'],
  ['straight with a hidden wild',[9,10,11,12,0],[3],[4,5,6,7,8],[13,13,13,13],[4,5,6],'bomb'],
  ['rocket over partner bomb',[14,14,14,14],[3],[7,7,7,7],[16,17],[4,6],'rocket']
]) {
  test('compare passing and taking over a ' + name, () => {
    for (const tail of [loose,[loose[0],loose[0]]]) {
      const state = position([landlord,control.concat(tail),partner],lead,2,Math.min(4,landlord.length));
      for (let rotation = 0; rotation < 3; rotation++) {
        const actor = (rotation+1)%3;
        const view = publicView(state,actor);
        for (const budget of [0,65,2400]) {
          const move = decide(view,actor,budget);
          if (tail === loose) assert.equal(move,null);
          else assert.equal(move?.combo.type,rescue);
        }
        state.players.unshift(state.players.pop());
        state.landlord = (state.landlord+1)%3;
        state.lead.player = (state.lead.player+1)%3;
      }
    }
  });
}

test('landlord also avoids a futile bomb against two one-card farmers', () => {
  for (const tail of [[4,6,8],[4,4]]) {
    const state = position([[7,7,7,7,...tail],[3],[17]],[9],1,4);
    for (const budget of [0,65,2400]) {
      const move = decide(publicView(state,0),0,budget);
      if (tail.length === 3) assert.equal(move,null);
      else assert.equal(move?.combo.type,'bomb');
    }
  }
});

// Replay whole deals to check that the policy can follow through on a
// multi-play rescue even when the short rollout originally missed it.
for (const seed of [100857,101363]) {
  test('recover a long hand with unanswerable leads, deal ' + seed, () => {
    const {execFileSync} = require('node:child_process');
    const json = execFileSync(process.execPath, [
      require.resolve('./arena'), '1','160',String(seed),'self'
    ], {env:{...process.env,TICKS:'1'},encoding:'utf8'});
    const result = JSON.parse(json).stats.current;
    assert.equal(result.missedStops,0);
    assert.equal(result.wins,1);
  });
}
