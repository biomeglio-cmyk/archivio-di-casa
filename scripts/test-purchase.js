#!/usr/bin/env node
/* global __dirname */
/*
 * Tests of the purchase logic (npm run test:purchase): src/purchase/purchase-logic.ts, pure
 * functions only (the store itself can only be tested in a store build, docs/in-app-purchase.md).
 */
const path = require('path'), fs = require('fs'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const ts = require(ROOT + '/node_modules/typescript');
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, f);
const logic = require(ROOT + '/src/purchase/purchase-logic.ts');

const results = [];
function test(name, body) {
  try {
    body();
    results.push(`✓ ${name}`);
  } catch (error) {
    results.push(`✗ ${name}\n    ${error.stack.split('\n').slice(0, 3).join('\n    ')}`);
    process.exitCode = 1;
  }
}

const run = (events, from = logic.INITIAL_PURCHASE_STATE) => events.reduce(logic.purchaseReducer, from);

test('free limit: only adding is blocked, and only when enforced or previewed', () => {
  const base = { used: 7, limit: 7, unlocked: false, enforced: true, preview: false };
  assert.strictEqual(logic.isAddBlocked(base), true, 'at the limit, store build');
  assert.strictEqual(logic.isAddBlocked({ ...base, used: 6 }), false, 'below the limit');
  assert.strictEqual(logic.isAddBlocked({ ...base, used: 30 }), true, 'over the limit (documents kept)');
  assert.strictEqual(logic.isAddBlocked({ ...base, unlocked: true }), false, 'unlocked');
  assert.strictEqual(logic.isAddBlocked({ ...base, unlocked: true, preview: true }), false, 'unlocked wins over the preview');
  assert.strictEqual(logic.isAddBlocked({ ...base, enforced: false }), false, 'Expo Go: not enforced');
  assert.strictEqual(logic.isAddBlocked({ ...base, enforced: false, used: 0, preview: true }), true, 'Expo Go: the preview');
});

test('store errors are told apart', () => {
  const cases = {
    'user-cancelled': 'cancelled', 'deferred-payment': 'pending', pending: 'pending', 'already-owned': 'alreadyOwned',
    'network-error': 'network', 'service-timeout': 'network', 'iap-not-available': 'unavailable',
    'billing-unavailable': 'unavailable', 'not-prepared': 'unavailable', 'item-unavailable': 'other', unknown: 'other',
  };
  for (const [code, kind] of Object.entries(cases)) assert.strictEqual(logic.classifyStoreError(code), kind, code);
  assert.strictEqual(logic.classifyStoreError(undefined), 'other');
});

test('purchase: success', () => {
  const s = run([{ type: 'connected' }, { type: 'priceLoaded', price: '0,99 €' }, { type: 'buy' }, { type: 'purchased' }]);
  assert.strictEqual(s.status, 'unlocked');
  assert.strictEqual(s.price, '0,99 €');
});

test('purchase: cancelled goes back quietly, network shows an error and can retry', () => {
  let s = run([{ type: 'connected' }, { type: 'buy' }, { type: 'failed', kind: 'cancelled' }]);
  assert.deepStrictEqual([s.status, s.error], ['ready', null]);
  s = run([{ type: 'buy' }, { type: 'failed', kind: 'network' }], s);
  assert.deepStrictEqual([s.status, s.error], ['ready', 'network']);
  s = run([{ type: 'buy' }], s);
  assert.deepStrictEqual([s.status, s.error], ['purchasing', null], 'retry clears the error');
});

test('purchase: pending (Ask to Buy, slow payment), then approved', () => {
  let s = run([{ type: 'connected' }, { type: 'buy' }, { type: 'pendingPurchase' }]);
  assert.strictEqual(s.status, 'pending');
  s = run([{ type: 'failed', kind: 'pending' }], run([{ type: 'connected' }, { type: 'buy' }]));
  assert.strictEqual(s.status, 'pending', 'deferred reported as an error');
  s = run([{ type: 'purchased' }], s);
  assert.strictEqual(s.status, 'unlocked');
});

test('purchase: already owned turns into a restore', () => {
  let s = run([{ type: 'connected' }, { type: 'buy' }, { type: 'failed', kind: 'alreadyOwned' }]);
  assert.strictEqual(s.status, 'restoring');
  s = run([{ type: 'restoreDone', owned: true }], s);
  assert.deepStrictEqual([s.status, s.restoreResult], ['unlocked', 'restored']);
});

test('one purchase at a time; none when unlocked or unavailable', () => {
  const purchasing = run([{ type: 'connected' }, { type: 'buy' }]);
  assert.strictEqual(run([{ type: 'buy' }], purchasing), purchasing, 'second tap ignored');
  const unlocked = run([{ type: 'purchased' }]);
  assert.strictEqual(run([{ type: 'buy' }], unlocked).status, 'unlocked');
  assert.strictEqual(run([{ type: 'unavailable' }, { type: 'buy' }]).status, 'unavailable');
});

test('no store in this build: a failed restore or purchase leaves it unavailable', () => {
  const s = run([{ type: 'unavailable' }, { type: 'failed', kind: 'unavailable' }]);
  assert.deepStrictEqual([s.status, s.error], ['unavailable', 'unavailable']);
  assert.strictEqual(run([{ type: 'buy' }], s).status, 'unavailable', 'the button stays disabled');
  assert.strictEqual(run([{ type: 'connected' }], s).status, 'ready', 'a later connection makes it usable');
});

test('restore: found, not found, and revocation', () => {
  let s = run([{ type: 'connected' }, { type: 'restore' }, { type: 'restoreDone', owned: false }]);
  assert.deepStrictEqual([s.status, s.restoreResult], ['ready', 'none']);
  s = run([{ type: 'restore' }, { type: 'restoreDone', owned: true }], s);
  assert.deepStrictEqual([s.status, s.restoreResult], ['unlocked', 'restored']);
  s = run([{ type: 'revoked' }], s);
  assert.strictEqual(s.status, 'ready', 'a refund removes the unlock');
  // An unlocked app stays unlocked when the store is unreachable
  assert.strictEqual(run([{ type: 'unavailable' }], run([{ type: 'purchased' }])).status, 'unlocked');
});

test('price: loaded, failed with no price, kept on a later failure', () => {
  let s = run([{ type: 'connected' }, { type: 'priceFailed' }]);
  assert.deepStrictEqual([s.price, s.priceFailed], [null, true]);
  s = run([{ type: 'priceLoaded', price: '$0.99' }, { type: 'priceFailed' }], s);
  assert.deepStrictEqual([s.price, s.priceFailed], ['$0.99', false]);
});

test('entitlement: owned unlocks at once; "could not ask" changes nothing', () => {
  const H = 60 * 60 * 1000, T0 = 1_700_000_000_000;
  const none = logic.NO_ENTITLEMENT, paid = { entitled: true, firstMissAt: null };
  assert.deepStrictEqual(logic.decideEntitlement(none, true, T0), paid, 'new phone / restore: unlocked at once');
  assert.deepStrictEqual(logic.decideEntitlement(paid, null, T0), paid, 'offline: still unlocked');
  assert.deepStrictEqual(logic.decideEntitlement(none, null, T0), none);
  assert.deepStrictEqual(logic.decideEntitlement(none, false, T0), none, 'never bought stays free');
  const missed = { entitled: true, firstMissAt: T0 };
  assert.deepStrictEqual(logic.decideEntitlement(missed, null, T0 + 48 * H), missed, 'no answer keeps the first miss');
  assert.deepStrictEqual(logic.decideEntitlement(missed, true, T0 + H), paid, 'a positive answer clears the miss');
});

test('entitlement: revoked only after two "not owned" answers 24 hours apart', () => {
  const H = 60 * 60 * 1000, T0 = 1_700_000_000_000;
  let e = { entitled: true, firstMissAt: null };
  e = logic.decideEntitlement(e, false, T0);
  assert.deepStrictEqual(e, { entitled: true, firstMissAt: T0 }, 'first miss: still unlocked, time kept');
  e = logic.decideEntitlement(e, false, T0 + 1 * H);
  assert.deepStrictEqual(e, { entitled: true, firstMissAt: T0 }, 'second miss within 24 h: still unlocked, first time kept');
  e = logic.decideEntitlement(e, false, T0 + 23 * H + 59 * 60 * 1000);
  assert.strictEqual(e.entitled, true, 'just under 24 h');
  e = logic.decideEntitlement(e, false, T0 + 24 * H);
  assert.deepStrictEqual(e, logic.NO_ENTITLEMENT, '24 h after the first miss: revoked');
  // A positive answer in between starts over
  let f = logic.decideEntitlement({ entitled: true, firstMissAt: null }, false, T0);
  f = logic.decideEntitlement(f, true, T0 + 12 * H);
  f = logic.decideEntitlement(f, false, T0 + 30 * H);
  assert.deepStrictEqual(f, { entitled: true, firstMissAt: T0 + 30 * H }, 'after a positive answer the count starts again');
  // A clock set back never revokes: the miss restarts from now
  const g = logic.decideEntitlement({ entitled: true, firstMissAt: T0 }, false, T0 - 10 * H);
  assert.deepStrictEqual(g, { entitled: true, firstMissAt: T0 - 10 * H });
});

test('restore with "not owned" says so but keeps a cached unlock', () => {
  const s = run([{ type: 'purchased' }, { type: 'restore' }, { type: 'restoreDone', owned: false }]);
  assert.deepStrictEqual([s.status, s.restoreResult], ['unlocked', 'none']);
});

test('ownsUnlock: only the unlock, and only paid', () => {
  const P = logic.UNLOCK_PRODUCT_ID;
  assert.strictEqual(logic.ownsUnlock([{ productId: P, purchaseState: 'purchased' }]), true);
  assert.strictEqual(logic.ownsUnlock([{ productId: P, purchaseState: 'pending' }]), false, 'pending is not paid yet');
  assert.strictEqual(logic.ownsUnlock([{ productId: 'other', purchaseState: 'purchased' }]), false);
  assert.strictEqual(logic.ownsUnlock([]), false);
});

test('simulated store: counts only in test builds, and replaces the real one there', () => {
  const e = (debugTools, simulating, simulatedOwned, realEntitled) =>
    logic.effectiveEntitlement({ debugTools, simulating, simulatedOwned, realEntitled });
  assert.strictEqual(e(true, true, true, false), true, 'test build, simulated purchase');
  assert.strictEqual(e(true, true, false, true), false, 'while simulating, the real unlock is set aside');
  assert.strictEqual(e(true, false, true, false), false, 'switch off: the real store counts');
  assert.strictEqual(e(true, false, false, true), true);
  assert.strictEqual(e(false, true, true, false), false, 'production: a simulated purchase never unlocks');
  assert.strictEqual(e(false, true, false, true), true, 'production: the paid unlock always counts');
});

console.log(results.join('\n'));
console.log(process.exitCode ? '\n✗ purchase: failures' : `\n✓ purchase: ${results.length} tests`);
