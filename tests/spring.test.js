const test = require('node:test');
const assert = require('node:assert/strict');
const { springFor, sharedMultiplier } = require('../game');

test('spring and reverse spring each double the combined stake once', () => {
  for (const landlord of [0,1,2]) {
    for (const winner of [0,1,2]) {
      const players = [0,1,2].map(i => ({ plays: Number(i === landlord || i === winner) }));
      const spring = springFor(players, landlord, winner);
      assert.equal(spring, winner === landlord ? '春天' : '反春');
      assert.equal(sharedMultiplier({robMultiplier: 1, bombMultiplier: 1, spring}), 2);
      assert.equal(sharedMultiplier({robMultiplier: 2, bombMultiplier: 4, spring}), 16);
      players[winner === landlord ? (landlord + 1) % 3 : landlord].plays++;
      const normal = springFor(players, landlord, winner);
      assert.equal(normal, '');
      assert.equal(sharedMultiplier({robMultiplier: 2, bombMultiplier: 4, spring: normal}), 8);
    }
  }
});
