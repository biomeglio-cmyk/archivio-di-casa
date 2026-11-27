// Android icons: every SF Symbol name written in src/ must have its Material Symbol in
// src/constants/android-icons.ts, with the right code point of the Material Symbols font.
// Run: npm run check:icons
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// All SF Symbol names (sf-symbols-typescript, a dependency of expo-symbols)
const sfTypes = require.resolve('sf-symbols-typescript/dist/index.d.ts', {
  paths: [path.dirname(require.resolve('expo-symbols/package.json'))],
});
const sfNames = new Set(fs.readFileSync(sfTypes, 'utf8').match(/(?<=['"])[a-z0-9][a-z0-9.]*(?=['"])/g));

// String literals of src/ that are not icons although they are SF Symbol names
const NOT_ICONS = new Set(['1.0', 'bold', 'document', 'function', 'grid', 'info', 'left', 'mail', 'network', 'purchased', 'radio', 'right', 'target', 'underline']);

const glyphs = JSON.parse(
  fs.readFileSync(path.join(path.dirname(require.resolve('expo-symbols/package.json')), 'build/android/symbols.json'), 'utf8'),
);
const map = new Map();
for (const [, sf, name, code] of read('src/constants/android-icons.ts').matchAll(/'([^']+)': \['([^']+)', 0x([0-9a-f]+)/g)) {
  map.set(sf, { name, code: parseInt(code, 16) });
}

const problems = [];
for (const [sf, { name, code }] of map) {
  if (glyphs[name] !== code) problems.push(`${sf} → ${name}: not in the Material Symbols font, or wrong code point`);
}

function walk(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (/\.tsx?$/.test(entry.name) && !file.endsWith(path.join('constants', 'android-icons.ts'))) {
      for (const [, literal] of read(file).matchAll(/['"`]([a-z0-9][a-z0-9.]*)['"`]/g)) {
        if (sfNames.has(literal) && !NOT_ICONS.has(literal) && !map.has(literal)) {
          problems.push(`${file}: "${literal}" has no Android icon`);
        }
      }
    }
  }
}
walk('src');

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Android icons OK: ${map.size} symbols mapped`);
