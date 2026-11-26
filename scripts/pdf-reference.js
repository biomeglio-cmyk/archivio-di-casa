#!/usr/bin/env node
/* global __dirname */
/*
 * Acceptance of the PDF reduction on the real reference file (npm run test:won):
 * src/pdf/pdf-optimize.ts (the port of PDFLeggero's engine.py) on ./riferimento/won.pdf, with real
 * JPEG decoding and encoding by sharp in place of the app's hidden WebView canvas. Like the canvas,
 * JPEGs are 4:2:0 and a grey image is still a 3-channel JPEG.
 *
 * Ground truth (engine.py on won.pdf): 1 MB → 969 KB, 500 KB → 494 KB, 200 KB → not reachable,
 * minimum about 236–256 KB. Here the minimum is about 40 KB higher, measured: engine.py's lossless
 * pass saves those 40 KB only with round_vectors (vector_opt.py), which rewrites the content
 * streams; the text and vectors must stay byte-identical, so it is not ported (and the canvas makes
 * a grey JPEG with 3 channels, not 1). The check accepts 236–300 KB for that reason.
 * ./riferimento is never committed: without it this script says so.
 *
 *   node scripts/pdf-reference.js [file.pdf] [-v]
 */
const path = require('path'), fs = require('fs'), Module = require('module');
const ROOT = path.join(__dirname, '..');
const ts = require(ROOT + '/node_modules/typescript');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
  if (req.startsWith('@/')) { const base = path.join(ROOT, 'src', req.slice(2)); for (const ext of ['.ts', '.tsx']) if (fs.existsSync(base + ext)) return base + ext; }
  return origResolve.call(this, req, parent, ...rest);
};
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, f);

const sharp = require('sharp');
const optimize = require(ROOT + '/src/pdf/pdf-optimize.ts');

// The encoder of the app, with sharp: decode, resize (Lanczos), grey if asked, JPEG 4:2:0
async function encode(input) {
  const { source } = input;
  let image =
    source.kind === 'jpeg'
      ? sharp(Buffer.from(source.data), { failOn: 'none' })
      : sharp(Buffer.from(source.data), { raw: { width: source.width, height: source.height, channels: 3 } });
  image = image.resize(input.outWidth, input.outHeight, { fit: 'fill', kernel: 'lanczos3' });
  if (input.output === 'gray') {
    const { data, info } = await image.toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
    if (info.channels === 1) return new Uint8Array(data);
    const grey = new Uint8Array(info.width * info.height);
    for (let i = 0; i < grey.length; i++) grey[i] = data[i * info.channels];
    return grey;
  }
  if (input.gray) image = image.grayscale().toColourspace('srgb');
  const jpeg = await image.jpeg({ quality: Math.round(input.quality * 100), chromaSubsampling: '4:2:0', optimiseCoding: true }).toBuffer();
  return new Uint8Array(jpeg);
}

module.exports = { encode };

if (require.main === module) {
  const args = process.argv.slice(2);
  const verbose = args.includes('-v');
  const file = args.find((a) => !a.startsWith('-')) ?? path.join(ROOT, 'riferimento', 'won.pdf');
  if (!fs.existsSync(file)) {
    console.log(`(${path.relative(ROOT, file)} not found: copy the reference file there to run this check)`);
    process.exit(0);
  }
  const kb = (bytes) => `${Math.round(bytes / 1000)} KB`;
  (async () => {
    const source = new Uint8Array(fs.readFileSync(file));
    const memo = optimize.newMemo();
    const analysis = await optimize.analyse(source);
    const eligible = optimize.eligibleImages(analysis);
    console.log(`${path.basename(file)}: ${kb(source.length)}, ${analysis.pages} pages, ${analysis.infos.length} images (${kb(analysis.infos.reduce((s, i) => s + i.rawBytes, 0))}), ${eligible.length} to reduce`);
    const expected = { 1_000_000: (r) => r.kind === 'file' && r.fits, 500_000: (r) => r.kind === 'file' && r.fits, 200_000: (r) => r.kind === 'unreachable' && r.minBytes >= 236_000 && r.minBytes <= 300_000 };
    let failed = false;
    for (const limit of [1_000_000, 500_000, 200_000]) {
      const started = Date.now();
      let builds = 0;
      const result = await optimize.optimizeToLimit(source, limit, async (input) => encode(input), {
        allowOverLimit: false,
        memo,
        onProgress: (phase, index) => { if (index === 1) builds++; },
      });
      const line =
        result.kind === 'file'
          ? `${kb(result.size)}${result.fits ? '' : ' (over the limit)'}, level ${result.level}, quality ${optimize.qualityOfLevel(result.level)}, minimum ${kb(result.minBytes)}${result.scanPpi !== null && result.scanPpi < optimize.READABLE_SCAN_PPI ? `, scans at about ${Math.round(result.scanPpi)} ppi` : ''}`
          : result.kind === 'unreachable'
            ? `not reachable, minimum ${kb(result.minBytes)}`
            : 'not reduced safely';
      const ok = expected[limit](result);
      if (!ok) failed = true;
      console.log(`${ok ? '✓' : '✗'} limit ${kb(limit)}: ${line} (${builds} builds, ${((Date.now() - started) / 1000).toFixed(1)} s)`);
      if (verbose) console.log('   sizes so far:', [...memo.sizes].map(([k, v]) => `${k}=${kb(v)}`).join(' '));
    }
    if (memo.base) console.log(`lossless pass: ${kb(memo.base.length)} (engine.py: 1208 KB, 40 KB of it from round_vectors, not ported)`);
    process.exit(failed ? 1 : 0);
  })().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
