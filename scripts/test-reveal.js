#!/usr/bin/env node
/* global __dirname */
/*
 * Tests of when a saved secret may be shown, and when the app lock can work (npm run test:reveal):
 * src/security/reveal-policy.ts and src/security/lock-policy.ts, pure functions only (the system
 * prompt itself can only be tried on a phone).
 */
const path = require('path'), fs = require('fs'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const ts = require(ROOT + '/node_modules/typescript');
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, f);
const policy = require(ROOT + '/src/security/reveal-policy.ts');
const lockPolicy = require(ROOT + '/src/security/lock-policy.ts');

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

// expo-local-authentication SecurityLevel: NONE 0, SECRET 1, BIOMETRIC_WEAK 2, BIOMETRIC_STRONG 3
test('no screen lock: allowed at once', () => {
  assert.strictEqual(policy.revealDecision(0), 'allow');
});

test('a screen lock or biometrics: the system prompt', () => {
  for (const level of [1, 2, 3]) assert.strictEqual(policy.revealDecision(level), 'ask', `level ${level}`);
});

test('level not known (getEnrolledLevelAsync threw): the system prompt', () => {
  assert.strictEqual(policy.revealDecision(null), 'ask');
});

test('cancelled by the user or the system: no message', () => {
  for (const error of ['user_cancel', 'system_cancel', 'app_cancel', 'user_fallback']) {
    assert.strictEqual(policy.isSilentFailure(error), true, error);
  }
});

test('any other failure: the message', () => {
  for (const error of ['not_enrolled', 'passcode_not_set', 'not_available', 'lockout', 'timeout', 'authentication_failed', 'unknown', undefined]) {
    assert.strictEqual(policy.isSilentFailure(error), false, String(error));
  }
});

test('app lock: no screen lock any more, turned off (never a lock-out)', () => {
  assert.strictEqual(lockPolicy.appLockPossible(0), false);
});

test('app lock: a screen lock or biometrics, kept', () => {
  for (const level of [1, 2, 3]) assert.strictEqual(lockPolicy.appLockPossible(level), true, `level ${level}`);
});

test('app lock: level not known (getEnrolledLevelAsync threw), kept and asks', () => {
  assert.strictEqual(lockPolicy.appLockPossible(null), true);
});

console.log(results.join('\n'));
console.log(process.exitCode ? '\n✗ reveal: failures' : `\n✓ reveal: ${results.length} tests`);
