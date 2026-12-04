#!/usr/bin/env node
/* global __dirname */
/*
 * Tests of the "Visualizza" zoom arithmetic (npm run test:zoom): src/view/zoom-math.ts, pure
 * functions only (the scrolling itself can only be tried on a phone).
 */
const path = require('path'), fs = require('fs'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const ts = require(ROOT + '/node_modules/typescript');
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, f);
const zoom = require(ROOT + '/src/view/zoom-math.ts');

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
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} ≠ ${expected}`);

// A phone like the owner's: 393 × 851 points, the bars of Visualizza
const SCREEN = { width: 393, height: 851 };
const TOP_BAR = 24 + 76;
const BOTTOM_BAR = 48 + 30 + 56 + 16;
const GAP = 18;
const PAGES = [470, 470, 470, 470, 470, 470, 470, 470, 470, 470]; // ten A4 pages at 100%
const layout = { screenWidth: SCREEN.width, screenHeight: SCREEN.height, topBar: TOP_BAR, bottomBar: BOTTOM_BAR, stackHeight: zoom.stackHeight(PAGES, GAP) };

// The formula of src/app/view/[id].tsx onScroll before the Android zoom, at scale 1 (Android's)
function pageBefore(offsetY, heights) {
  const middle = offsetY + SCREEN.height / 2;
  let top = TOP_BAR;
  for (let index = 0; index < heights.length; index++) {
    top += heights[index] + GAP;
    if (middle < top) return index + 1;
  }
  return heights.length;
}

test('limits and step: 100–200% in steps of 25%', () => {
  assert.strictEqual(zoom.ZOOM_MIN, 1);
  assert.strictEqual(zoom.ZOOM_MAX, 2);
  assert.strictEqual(zoom.ZOOM_STEP, 0.25);
  const steps = [];
  for (let value = zoom.ZOOM_MIN; value <= zoom.ZOOM_MAX + 1e-9; value = zoom.clampZoom(value + zoom.ZOOM_STEP)) {
    steps.push(value);
    if (value === zoom.ZOOM_MAX) break;
  }
  assert.deepStrictEqual(steps, [1, 1.25, 1.5, 1.75, 2]);
});

test('clampZoom: never below 100% nor above 200%, nonsense is 100%', () => {
  assert.strictEqual(zoom.clampZoom(0.75), 1);
  assert.strictEqual(zoom.clampZoom(2.25), 2);
  assert.strictEqual(zoom.clampZoom(1.5), 1.5);
  assert.strictEqual(zoom.clampZoom(NaN), 1);
  assert.strictEqual(zoom.clampZoom(Infinity), 1);
});

test('stackHeight: pages and the gaps between them', () => {
  assert.strictEqual(zoom.stackHeight([], GAP), 0);
  assert.strictEqual(zoom.stackHeight([500], GAP), 500);
  assert.strictEqual(zoom.stackHeight([500, 300], GAP), 818);
});

test('pageAt at 100%: the same page as before, at every scroll position', () => {
  for (const heights of [PAGES, [600], [300, 700, 450]]) {
    for (let y = 0; y <= zoom.stackHeight(heights, GAP) + 400; y += 7) {
      assert.strictEqual(zoom.pageAt(y, SCREEN.height, heights, 1, TOP_BAR, GAP), pageBefore(y, heights), `y ${y}`);
    }
  }
});

test('pageAt zoomed: top, middle and bottom of the document', () => {
  for (const scale of [1.5, 2]) {
    assert.strictEqual(zoom.pageAt(0, SCREEN.height, PAGES, scale, TOP_BAR, GAP), 1, `${scale} top`);
    // the middle of the screen on the middle of page 6
    const middleOfSix = TOP_BAR + (5 * (470 + GAP) + 235) * scale;
    assert.strictEqual(zoom.pageAt(middleOfSix - SCREEN.height / 2, SCREEN.height, PAGES, scale, TOP_BAR, GAP), 6, `${scale} middle`);
    assert.strictEqual(zoom.pageAt(1e6, SCREEN.height, PAGES, scale, TOP_BAR, GAP), 10, `${scale} bottom`);
  }
});

test('pageAt: one page, and no pages', () => {
  assert.strictEqual(zoom.pageAt(0, SCREEN.height, [600], 2, TOP_BAR, GAP), 1);
  assert.strictEqual(zoom.pageAt(5000, SCREEN.height, [600], 2, TOP_BAR, GAP), 1);
  assert.strictEqual(zoom.pageAt(0, SCREEN.height, [], 1, TOP_BAR, GAP), 1);
});

test('centreOffset: the point in the middle of the screen stays there', () => {
  const offset = { x: 0, y: 2000 };
  const target = zoom.centreOffset(offset, 1, 2, layout);
  const before = (offset.y + SCREEN.height / 2 - TOP_BAR) / 1;
  const after = (target.y + SCREEN.height / 2 - TOP_BAR) / 2;
  near(after, before, 'vertical point');
  near(target.x, SCREEN.width / 2, 'horizontal: the middle of the page stays in the middle');
  // and back: the same place as before
  const back = zoom.centreOffset(target, 2, 1, layout);
  near(back.y, offset.y, 'back to 100%');
  near(back.x, 0, 'back to 100%, no sideways scroll');
});

test('centreOffset: never past the edges', () => {
  const top = zoom.centreOffset({ x: 0, y: 0 }, 1, 2, layout);
  assert.ok(top.y >= 0 && top.x >= 0, 'top-left');
  const maxY2 = TOP_BAR + layout.stackHeight * 2 + BOTTOM_BAR - SCREEN.height;
  const bottom = zoom.centreOffset({ x: SCREEN.width, y: 1e6 }, 2, 2, layout);
  near(bottom.y, maxY2, 'bottom edge');
  near(bottom.x, SCREEN.width, 'right edge at 200%');
  const short = zoom.centreOffset({ x: 0, y: 0 }, 1, 1.25, { ...layout, stackHeight: 300 });
  assert.deepStrictEqual(short, { x: short.x, y: 0 }, 'content shorter than the screen: no vertical scroll');
  assert.ok(short.x >= 0 && short.x <= SCREEN.width * 0.25, 'sideways inside the content');
  const nonsense = zoom.centreOffset({ x: NaN, y: NaN }, 1, 2, layout);
  assert.deepStrictEqual(nonsense, { x: 0, y: 0 }, 'not a number: the top-left');
});

test('mountedWindow: the page in the middle and two on each side', () => {
  assert.deepStrictEqual(zoom.mountedWindow(1, 10), { first: 1, last: 3 });
  assert.deepStrictEqual(zoom.mountedWindow(6, 10), { first: 4, last: 8 });
  assert.deepStrictEqual(zoom.mountedWindow(10, 10), { first: 8, last: 10 });
  assert.deepStrictEqual(zoom.mountedWindow(1, 1), { first: 1, last: 1 });
});

test('isMounted: every page without a window (100%), only the window when zoomed', () => {
  for (let page = 1; page <= 10; page++) assert.strictEqual(zoom.isMounted(page, null), true);
  const window = zoom.mountedWindow(6, 10);
  const mounted = [];
  for (let page = 1; page <= 10; page++) if (zoom.isMounted(page, window)) mounted.push(page);
  assert.deepStrictEqual(mounted, [4, 5, 6, 7, 8]);
});

console.log(results.join('\n'));
console.log(process.exitCode ? '\n✗ zoom: failures' : `\n✓ zoom: ${results.length} tests`);
