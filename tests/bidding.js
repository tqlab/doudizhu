// Evaluate the same 17 cards with three different external random streams.
// Use the actual inline worker for both revisions and a deterministic deadline.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const current = require('../game');
const previous = require('./control').beforeAudit();

function seeded(seed) {
  return () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0) / 4294967296;
}

function bidder(engine) {
  class WorkerGlobalScope {}
  const self = new WorkerGlobalScope();
  let result;
  self.postMessage = value => { result = value; };
  const math = Object.create(Math);
  // Allow up to 110,000 clock checks per bid, enough for the full trial cap.
  let tick;
  vm.runInNewContext(engine.workerSource(), {
    self, WorkerGlobalScope, Math:math, performance:{now:() => tick++ / 100}
  });
  return (hand, seed) => {
    result = undefined;
    tick = 0;
    math.random = seeded(seed);
    self.onmessage({data:{position:{hand,phase:'bidding',multiplier:1},index:1}});
    assert.equal(typeof result,'boolean');
    return result;
  };
}

const baseline = bidder(previous), revised = bidder(current);
let unstableBefore = 0, unstableAfter = 0;
const cases = Number(process.argv[2] || 20);
const entropy = Math.random;
try {
  for (let i = 1; i <= cases; i++) {
    Math.random = seeded(i*59);
    const hand = current.shuffleForDeal().slice(0,17);
    const varies = bid => new Set([1,2,3].map(j => bid(hand,i*1949+j))).size > 1;
    if (varies(baseline)) unstableBefore++;
    if (varies(revised)) unstableAfter++;
  }
} finally {
  Math.random = entropy;
}
console.log({cases,unstableBefore,unstableAfter});
assert.equal(unstableAfter,0);
