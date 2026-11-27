#!/usr/bin/env node
/* global __dirname */
/*
 * Test of the PDF size reduction that keeps the text intact (npm run test:pdf): src/pdf/pdf-optimize.ts
 * (the port of PDFLeggero's engine.py) on PDFs generated here with pdf-lib and real JPEGs made with
 * sharp; the encoder is the sharp stand-in of the app's WebView canvas (scripts/pdf-reference.js).
 *
 *  1. text only: nothing to make lighter → not reachable below its size, the original when allowed
 *  2. text + large JPEG images: under the limit when it can be, never over the original; content
 *     streams and fonts byte for byte the same, same pages, boxes and rotation
 *  3. one image shared by many pages, drawn through a Form XObject: reduced once, at its drawn ppi
 *  4. a Flate image with a PNG predictor and a soft mask: pixels decoded exactly, mask resized with it
 *  5. CMYK JPEG converted to RGB; JBIG2, Decode arrays and tiny images left as they are
 *  6. an image-only page at low ppi: the scan warning
 *  7. an encrypted PDF is refused
 * Then, if ./riferimento/won.pdf is there, the acceptance on it (scripts/pdf-reference.js).
 */
const path = require('path'), fs = require('fs'), Module = require('module'), zlib = require('zlib'), assert = require('assert');
const { encode } = require('./pdf-reference.js'); // also installs the TypeScript loader
const ROOT = path.join(__dirname, '..');
const sharp = require('sharp');
const {
  PDFDocument, StandardFonts, PDFName, PDFRawStream, PDFStream, degrees,
  pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject,
} = require('pdf-lib');
const optimize = require(ROOT + '/src/pdf/pdf-optimize.ts');

// ---- helpers ----

let seed = 1;
function noise(length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; out[i] = seed >> 16; }
  return out;
}

// A real photo-like JPEG (noise over a gradient: heavy, like a scan)
async function photo(width, height, { cmyk = false, quality = 92 } = {}) {
  const pixels = Buffer.alloc(width * height * 3);
  const grain = noise(width * height);
  for (let i = 0; i < width * height; i++) {
    const x = i % width, y = Math.floor(i / width);
    pixels[i * 3] = (x * 255) / width; pixels[i * 3 + 1] = (y * 255) / height; pixels[i * 3 + 2] = grain[i];
  }
  let image = sharp(pixels, { raw: { width, height, channels: 3 } });
  if (cmyk) image = image.toColourspace('cmyk');
  return new Uint8Array(await image.jpeg({ quality }).toBuffer());
}

// A phone scan of an A4 page of text: 2480 × 3508 px (300 ppi), off-white paper with grain, black
// 10 pt text and a heading, JPEG 0.9 like the scanner's
async function scanPhoto(seedValue, quality = 90, W = 2480, H = 3508) {
  const words = 'il contribuente dichiara che i dati indicati nel presente modello sono veritieri e che le spese sostenute nel periodo di imposta ammontano a euro come risulta dalla documentazione allegata ai sensi dell articolo comma lettera del testo unico'.split(' ');
  let s = seedValue * 7;
  const lines = [];
  for (let line = 0; line < 62; line++) {
    let text = '';
    while (text.length < 92) text += words[(s++ * 13) % words.length] + ' ';
    lines.push(`<text x="236" y="${520 + line * 46}" font-family="Helvetica" font-size="40" fill="#1a1a1a">${text}</text>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#f4f1ea"/>` +
    `<text x="236" y="380" font-family="Helvetica" font-weight="bold" font-size="72" fill="#111">Ricevuta n. ${seedValue} – Spese mediche 2025</text>${lines.join('')}</svg>`;
  const { data } = await sharp(Buffer.from(svg)).raw().toBuffer({ resolveWithObject: true });
  const grain = noise(W * H);
  const channels = data.length / (W * H);
  const rgb = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const shade = (grain[i] % 13) - 6 - Math.round((Math.abs(i % W - W / 2) / W) * 18); // grain and a soft shadow at the sides
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.max(0, Math.min(255, data[i * channels + c] + shade));
  }
  return new Uint8Array(await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality }).toBuffer());
}

function addImage(doc, { filter, width, height, bytes, colorSpace = 'DeviceRGB', bits = 8, extra = {} }) {
  const dict = doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: colorSpace, BitsPerComponent: bits, Filter: filter, ...extra });
  return doc.context.register(PDFRawStream.of(dict, bytes));
}

function place(page, name, ref, x, y, w, h) {
  page.node.setXObject(PDFName.of(name), ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w, 0, 0, h, x, y), drawObject(name), popGraphicsState());
}

async function textPage(doc, font, label, size = [595, 842]) {
  const page = doc.addPage(size);
  for (let line = 0; line < 30; line++) page.drawText(`${label} – riga ${line + 1}: il testo deve restare identico`, { x: 40, y: size[1] - 60 - line * 14, size: 10, font });
  return page;
}

// Counts the calls of the real encoder
function counted() {
  const calls = [];
  return { calls, encode: async (input) => { calls.push(input); return encode(input); } };
}

// Every stream that is not an image: same raw bytes in the output (content streams, fonts, forms…)
async function assertTextIntact(originalBytes, outputBytes) {
  const before = await PDFDocument.load(originalBytes);
  const after = await PDFDocument.load(outputBytes);
  let compared = 0;
  for (const [ref, object] of before.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFStream)) continue;
    if (object.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image')) continue;
    const type = object.dict.lookup(PDFName.of('Type'));
    if (type === PDFName.of('ObjStm') || type === PDFName.of('XRef')) continue;
    const other = after.context.lookup(ref);
    assert.ok(other instanceof PDFRawStream, `stream ${ref} kept`);
    assert.deepStrictEqual(Buffer.from(other.contents), Buffer.from(object.contents), `stream ${ref} byte-identical`);
    compared++;
  }
  assert.strictEqual(after.getPageCount(), before.getPageCount(), 'page count');
  before.getPages().forEach((page, i) => {
    const other = after.getPage(i);
    assert.deepStrictEqual(other.getMediaBox(), page.getMediaBox(), `MediaBox of page ${i + 1}`);
    assert.strictEqual(other.getRotation().angle, page.getRotation().angle, `rotation of page ${i + 1}`);
  });
  return compared;
}

const run = (source, limit, encoder, extra = {}) => optimize.optimizeToLimit(source, limit, encoder, { allowOverLimit: false, ...extra });

const results = [];
async function test(name, body) {
  try {
    await body();
    results.push(`✓ ${name}`);
  } catch (error) {
    results.push(`✗ ${name}\n    ${error.stack.split('\n').slice(0, 3).join('\n    ')}`);
    process.exitCode = 1;
  }
}

(async () => {
  await test('text only: nothing to make lighter', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 3; i++) await textPage(doc, font, `Pagina ${i + 1}`);
    const original = await doc.save();
    const { encode: enc, calls } = counted();
    const memo = optimize.newMemo();
    const blocked = await run(original, 1000, enc, { memo });
    assert.strictEqual(blocked.kind, 'unreachable');
    assert.strictEqual(blocked.nothingToSave, true);
    assert.ok(blocked.minBytes <= original.length);
    const allowed = await run(original, 1000, enc, { memo, allowOverLimit: true });
    assert.strictEqual(allowed.kind, 'file');
    assert.ok(allowed.size <= original.length);
    assert.strictEqual(calls.length, 0);
  });

  await test('text + large JPEG images: under the limit, text intact, never over the original', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 4; i++) {
      const jpeg = await photo(1600, 2200); // a different photo on each page (equal ones are kept once)
      const page = await textPage(doc, font, `Fattura ${i + 1}`, i === 1 ? [842, 595] : [595, 842]);
      if (i === 2) page.setRotation(degrees(90));
      const image = addImage(doc, { filter: 'DCTDecode', width: 1600, height: 2200, bytes: jpeg });
      place(page, 'Im0', image, 40, 40, 300, 412); // 2200 px on 412 points: 384 ppi
    }
    const original = await doc.save();
    const memo = optimize.newMemo();
    const limit = Math.round(original.length / 3);
    const fit = await run(original, limit, encode, { memo });
    assert.strictEqual(fit.kind, 'file');
    assert.ok(fit.fits && fit.size <= limit, `fits: ${fit.size} <= ${limit}`);
    assert.ok(fit.size < original.length);
    assert.ok(fit.level >= 0 && fit.level < optimize.LADDER.length, `a colour level: ${fit.level}`);
    assert.ok((await assertTextIntact(original, fit.bytes)) >= 4, 'content streams compared');

    const blocked = await run(original, 5_000, encode, { memo });
    assert.strictEqual(blocked.kind, 'unreachable');
    assert.ok(blocked.minBytes > 5_000 && blocked.minBytes < original.length);
    const allowed = await run(original, 5_000, encode, { memo, allowOverLimit: true });
    assert.strictEqual(allowed.size, blocked.minBytes, '"Invia a…" sends exactly the minimum');
    assert.ok(allowed.level >= optimize.LADDER.length, 'the minimum is the last step in grey');
    await assertTextIntact(original, allowed.bytes);
  });

  await test('shared image inside a Form XObject: once, at the ppi it is drawn', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const logo = addImage(doc, { filter: 'DCTDecode', width: 900, height: 900, bytes: await photo(900, 900) });
    const form = doc.context.register(
      PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 72, 72], Resources: { XObject: { Logo: logo } } }), Buffer.from('q 72 0 0 72 0 0 cm /Logo Do Q')),
    );
    for (let i = 0; i < 10; i++) {
      const page = await textPage(doc, font, `Pagina ${i + 1}`);
      page.node.setXObject(PDFName.of('Fm0'), form);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 450, 740), drawObject('Fm0'), popGraphicsState());
    }
    const original = await doc.save();
    const analysis = await optimize.analyse(original);
    const images = optimize.eligibleImages(analysis);
    assert.strictEqual(images.length, 1, 'one image object');
    assert.strictEqual(images[0].info.pages.size, 10, 'on 10 pages');
    assert.ok(Math.abs(optimize.ppiOf(images[0].info) - 900) < 0.5, `900 px on 1 inch: ${optimize.ppiOf(images[0].info)}`);
    const { encode: enc, calls } = counted();
    const [p, q, r] = optimize.LADDER[7];
    const { bytes: built } = await optimize.build(analysis, images, { ppi: p, quality: q, rel: r, gray: false }, enc);
    assert.strictEqual(calls.length, 1, 'encoded once for 10 pages');
    assert.strictEqual(calls[0].outWidth, 100, '100 ppi on 1 inch');
    await assertTextIntact(original, built);
  });

  await test('Flate image with PNG predictor and soft mask: exact pixels, mask resized with it', async () => {
    const width = 400, height = 300;
    const pixels = new Uint8Array(width * height * 3);
    const grain = noise(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      pixels[i] = x & 255; pixels[i + 1] = y & 255; pixels[i + 2] = grain[y * width + x];
    }
    // PNG filters: a different type on each row (None, Sub, Up, Average, Paeth)
    const rowBytes = width * 3;
    const filtered = Buffer.alloc((rowBytes + 1) * height);
    for (let y = 0; y < height; y++) {
      const type = y % 5;
      filtered[y * (rowBytes + 1)] = type;
      for (let x = 0; x < rowBytes; x++) {
        const raw = pixels[y * rowBytes + x];
        const left = x >= 3 ? pixels[y * rowBytes + x - 3] : 0;
        const up = y > 0 ? pixels[(y - 1) * rowBytes + x] : 0;
        const upLeft = x >= 3 && y > 0 ? pixels[(y - 1) * rowBytes + x - 3] : 0;
        let predicted = 0;
        if (type === 1) predicted = left;
        else if (type === 2) predicted = up;
        else if (type === 3) predicted = (left + up) >> 1;
        else if (type === 4) {
          const p = left + up - upLeft, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
          predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        filtered[y * (rowBytes + 1) + 1 + x] = (raw - predicted) & 255;
      }
    }
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = await textPage(doc, font, 'Con trasparenza');
    const mask = addImage(doc, { filter: 'FlateDecode', width, height, bytes: zlib.deflateSync(Buffer.from(noise(width * height))), colorSpace: 'DeviceGray' });
    const image = addImage(doc, {
      filter: 'FlateDecode', width, height, bytes: zlib.deflateSync(filtered),
      extra: { SMask: mask, DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width } },
    });
    place(page, 'Im0', image, 40, 40, 200, 150); // 400 px on 200 points: 144 ppi
    const original = await doc.save();
    const analysis = await optimize.analyse(original);
    const images = optimize.eligibleImages(analysis);
    assert.strictEqual(images.length, 1, 'the image (its mask is never drawn by itself)');
    const decoded = optimize.flatePixels(images[0].info.stream, width, height, 3, true, width, height);
    assert.deepStrictEqual(Buffer.from(decoded), Buffer.from(pixels), 'predictor undone exactly');

    const [p, q, r] = optimize.LADDER[9]; // 90 ppi, then 85 %
    const { bytes: built } = await optimize.build(analysis, images, { ppi: p, quality: q, rel: r, gray: false }, encode);
    const after = await PDFDocument.load(built);
    const outImage = after.context.lookup(image);
    assert.strictEqual(outImage.dict.lookup(PDFName.of('Filter')), PDFName.of('DCTDecode'));
    assert.ok(!outImage.dict.has(PDFName.of('DecodeParms')));
    const outMask = after.context.lookup(outImage.dict.get(PDFName.of('SMask')));
    assert.strictEqual(outMask.dict.lookup(PDFName.of('Width')).asNumber(), outImage.dict.lookup(PDFName.of('Width')).asNumber(), 'mask as wide as the image');
    assert.strictEqual(outMask.dict.lookup(PDFName.of('Height')).asNumber(), outImage.dict.lookup(PDFName.of('Height')).asNumber());
    assert.ok(outImage.dict.lookup(PDFName.of('Width')).asNumber() < width, 'resized');
    await assertTextIntact(original, built);
  });

  await test('CMYK JPEG to RGB; JBIG2, Decode arrays and tiny images left as they are', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = await textPage(doc, font, 'Strani');
    const cmyk = addImage(doc, { filter: 'DCTDecode', width: 1200, height: 1200, bytes: await photo(1200, 1200, { cmyk: true }), colorSpace: 'DeviceCMYK' });
    const jbig2 = addImage(doc, { filter: 'JBIG2Decode', width: 2000, height: 2000, bytes: noise(200_000), colorSpace: 'DeviceGray', bits: 1 });
    const decode = addImage(doc, { filter: 'DCTDecode', width: 800, height: 800, bytes: await photo(800, 800), extra: { Decode: [1, 0, 1, 0, 1, 0] } });
    const tiny = addImage(doc, { filter: 'DCTDecode', width: 40, height: 40, bytes: await photo(40, 40, { quality: 50 }) });
    place(page, 'Im0', cmyk, 0, 0, 200, 200);
    place(page, 'Im1', jbig2, 200, 0, 200, 200);
    place(page, 'Im2', decode, 400, 0, 100, 100);
    place(page, 'Im3', tiny, 500, 0, 40, 40);
    const original = await doc.save();
    const analysis = await optimize.analyse(original);
    const images = optimize.eligibleImages(analysis);
    assert.deepStrictEqual(images.map((i) => i.info.ref.tag), [cmyk.tag], 'only the CMYK JPEG');
    const [p, q, r] = optimize.LADDER[7];
    const { bytes: built } = await optimize.build(analysis, images, { ppi: p, quality: q, rel: r, gray: false }, encode);
    const after = await PDFDocument.load(built);
    assert.strictEqual(after.context.lookup(cmyk).dict.lookup(PDFName.of('ColorSpace')), PDFName.of('DeviceRGB'));
    for (const ref of [jbig2, decode, tiny]) {
      assert.deepStrictEqual(Buffer.from(after.context.lookup(ref).contents), Buffer.from(analysis.doc.context.lookup(ref).contents), `${ref} untouched`);
    }
  });

  await test('image-only page at low ppi: the scan warning', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const scan = addImage(doc, { filter: 'DCTDecode', width: 1240, height: 1754, bytes: await photo(1240, 1754) }); // 150 ppi on A4
    place(page, 'Im0', scan, 0, 0, 595, 842);
    const original = await doc.save();
    const result = await run(original, 20_000, encode, { allowOverLimit: true });
    assert.strictEqual(result.kind, 'file');
    assert.ok(result.scanPpi !== null && result.scanPpi < optimize.READABLE_SCAN_PPI, `scan at ${result.scanPpi} ppi`);
  });

  await test('an encrypted PDF is refused', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const bytes = await doc.save({ useObjectStreams: false });
    const plain = Buffer.from(bytes).toString('latin1');
    assert.ok(plain.includes('trailer\n<<'));
    const text = plain.replace('trailer\n<<', 'trailer\n<<\n/Encrypt << /Filter /Standard >>');
    await assert.rejects(optimize.lossless(new Uint8Array(Buffer.from(text, 'latin1'))));
  });

  // ---- Scans made in the app: A4 photos of text, as one PDF at full quality, then the engine ----
  const photoPdf = require(ROOT + '/src/send/photo-pdf.ts');
  const physical = require(ROOT + '/src/send/physical-size.ts');
  const scanLines = [];
  await test('scan-like documents (A4 photos of text): 1 page and 10 pages', async () => {
    const page1 = await scanPhoto(1);
    const one = await photoPdf.buildPhotoPdf([scanPage(page1)]);
    const ten = await photoPdf.buildPhotoPdf(await Promise.all(Array.from({ length: 10 }, async (_, i) => scanPage(await scanPhoto(i + 1)))));
    // The PDF of photos keeps the stored JPEG as it is (no re-encoding)
    const [back] = await photoPdf.jpegsOfPages(one);
    assert.deepStrictEqual(Buffer.from(back), Buffer.from(page1), 'the original JPEG inside');
    for (const [label, source] of [['1 page', one], ['10 pages', ten]]) {
      const memo = optimize.newMemo();
      for (const limit of [200_000, 500_000, 1_000_000]) {
        const r = await optimize.optimizeToLimit(source, limit, encode, { allowOverLimit: false, memo });
        const kb = (b) => `${Math.round(b / 1000)} KB`;
        scanLines.push(
          r.kind === 'file'
            ? `  ${label.padEnd(8)} (${kb(source.length)}) at ${kb(limit).padStart(7)}: ${kb(r.size).padStart(7)}, level ${r.level}, ${r.ppi === null ? 'original' : `${Math.round(r.ppi)} ppi`}, JPEG q ${r.jpegQuality ?? (r.level >= 0 ? optimize.LADDER[r.level % 16][1] : '-')}, ${optimize.qualityOfLevel(r.level)}`
            : `  ${label.padEnd(8)} (${kb(source.length)}) at ${kb(limit).padStart(7)}: not reachable, minimum ${kb(r.minBytes)}`,
        );
        if (r.kind === 'file') {
          assert.ok(r.size <= limit && r.size <= source.length, 'under the limit, never over the original');
          // Uses the budget: close to the limit when it had to reduce
          if (r.level >= 0) assert.ok(r.size > limit * 0.6, `uses the budget: ${r.size} of ${limit}`);
        }
        if (label === '1 page' && limit === 200_000) {
          assert.strictEqual(r.kind, 'file');
          assert.ok(['high', 'good'].includes(optimize.qualityOfLevel(r.level)), `a single A4 page at 200 KB is at least "buona": level ${r.level}`);
        }
      }
    }
  });
  // ---- Print format: the user's choice, else the automatic rule (never the shape alone) ----
  const formatLines = [];
  await test('print format: choice first, then Tessere e card / Documenti with 2 card photos / page', async () => {
    const documenti = { builtinKey: 'person.text.rectangle' };
    const tessere = { builtinKey: 'creditcard' };
    const other = { builtinKey: 'doc.text' };
    const near = (a, b) => Math.abs(a - b) < 0.1;
    // [label, category, aspects, stored choice, expected format, expected sizes (mm) per photo]
    const cases = [
      ['Documenti 1 photo 422/638', documenti, [422 / 638], null, 'page', [[183.2, 277.0]]],
      ['Documenti 1 photo 638/945', documenti, [638 / 945], null, 'page', [[187.0, 277.0]]],
      ['Documenti 1 photo 1923/2699', documenti, [1923 / 2699], null, 'page', [[190, 266.7]]],
      ['Documenti [1.585]', documenti, [1.585], null, 'page', [[190, 119.9]]],
      ['Documenti [1.585, 1.59]', documenti, [1.585, 1.59], null, 'card', [[85.6, 54.0], [85.6, 53.8]]],
      ['Documenti narrow sheets', documenti, [0.661, 0.675], null, 'page', null],
      ['Documenti two A4', documenti, [0.707, 0.707], null, 'page', null],
      ['Documenti mixed', documenti, [1.585, 0.707], null, 'page', null],
      ['Documenti three pages', documenti, [0.707, 0.707, 0.707], null, 'page', null],
      ['Documenti [1.585] + card', documenti, [1.585], 'card', 'card', [[85.6, 54.0]]],
      ['Documenti narrow + page', documenti, [0.661, 0.675], 'page', 'page', [[183.1, 277.0], [187.0, 277.0]]],
      ['Tessere [1.585]', tessere, [1.585], null, 'card', [[85.6, 54.0]]],
      ['Tessere [0.631]', tessere, [0.631], null, 'card', [[54.0, 85.6]]],
      ['Tessere [0.707] + page', tessere, [0.707], 'page', 'page', [[190, 268.7]]],
      ['other [1.585, 1.585]', other, [1.585, 1.585], null, 'page', null],
      ['other + card ignored', other, [1.585], 'card', 'page', null],
    ];
    for (const [label, category, aspects, stored, expected, sizes] of cases) {
      const got = physical.effectivePrintFormat(category, aspects, stored);
      assert.strictEqual(got, expected, `${label}: ${got}`);
      const printed = aspects.map((aspect) => physical.printedSizeMm(got, aspect, false));
      if (sizes) {
        sizes.forEach(([w, h], i) => assert.ok(near(printed[i].width, w) && near(printed[i].height, h), `${label} photo ${i + 1}: ${printed[i].width.toFixed(1)} × ${printed[i].height.toFixed(1)}`));
      }
      formatLines.push(`  ${label.padEnd(28)} → ${got.padEnd(4)} ${printed.map((p) => `${p.width.toFixed(1)} × ${p.height.toFixed(1)}`).join(', ')} mm`);
    }
    // Labels follow the effective format; until the proportions are known: the choice, else the category
    const resolve = Module._resolveFilename;
    Module._resolveFilename = function (request, ...rest) {
      return request === '@/i18n' ? '@/i18n' : resolve.call(this, request, ...rest);
    };
    require.cache['@/i18n'] = { id: '@/i18n', filename: '@/i18n', loaded: true, exports: { t: (key) => key } };
    const labels = require(ROOT + '/src/utils/page-labels.ts');
    assert.strictEqual(labels.usesFrontBack(documenti, 2, [1.585, 1.59]), true, 'ID front and back');
    assert.strictEqual(labels.usesFrontBack(documenti, 2, [0.661, 0.675]), false, 'two sheets: Pagina 1 / Pagina 2');
    assert.strictEqual(labels.usesFrontBack(documenti, 2, [0.661, 0.675], 'card'), true, 'chosen Misura reale');
    assert.strictEqual(labels.usesFrontBack(tessere, 2, [0.707, 0.707], 'page'), false, 'chosen Pagina intera');
    assert.strictEqual(labels.usesFrontBack(other, 2, [1.585, 1.585], 'card'), false);
    assert.strictEqual(labels.usesFrontBack(documenti, 1, [1.585]), false, 'one photo');
    assert.strictEqual(labels.usesFrontBack(documenti, 2), true, 'proportions not known yet: the category');
    // "Aggiungi retro" after the first photo
    assert.strictEqual(physical.expectsBack(documenti, 0.707, null), false, 'after an A4 sheet: Aggiungi pagina');
    assert.strictEqual(physical.expectsBack(documenti, 1.585, null), true, 'after a card-shaped photo: Aggiungi retro');
    assert.strictEqual(physical.expectsBack(tessere, 0.707, null), true);
    assert.strictEqual(physical.expectsBack(documenti, 1.585, 'page'), false);
    assert.strictEqual(physical.expectsBack(other, 1.585, null), false);
  });

  await test('an A4 text page in Documenti at 200 KB keeps the size of an A4 page', async () => {
    // A letter-like page (30 lines, light grain): the same page gives 1122 × 1587 px, 150 ppi, q 66,
    // 187 KB with engine.py; a page twice as dense gives 748 × 1058 px with both engines
    const jpeg = await letterPage(2483, 3512);
    const cardCategory = { builtinKey: 'person.text.rectangle' };
    const aspect = 2483 / 3512;
    const layout = async (format) => {
      const printed = physical.printedSizeMm(format, aspect, false);
      const source = await photoPdf.buildPhotoPdf([{ faces: [{ jpeg, widthMm: printed.width, heightMm: printed.height }] }]);
      const r = await optimize.optimizeToLimit(source, 200_000, encode, { allowOverLimit: false });
      const out = await optimize.analyse(r.bytes ?? source);
      const info = out.infos.find((i) => i.pages.size > 0);
      const heightMm = (info.maxDisplayPt / 72) * 25.4;
      return { r, info, printed, heightMm };
    };
    const layout2 = async (printed) => {
      const source = await photoPdf.buildPhotoPdf([{ faces: [{ jpeg, widthMm: printed.width, heightMm: printed.height }] }]);
      const r = await optimize.optimizeToLimit(source, 200_000, encode, { allowOverLimit: false });
      const out = await optimize.analyse(r.bytes ?? source);
      const info = out.infos.find((i) => i.pages.size > 0);
      return { r, info, printed, heightMm: (info.maxDisplayPt / 72) * 25.4 };
    };
    const now = await layout(physical.effectivePrintFormat(cardCategory, [aspect], null));
    // The old rule: the category alone, every photo fitted into a lying 85.6 × 54 mm card box
    const oldWidth = Math.min(85.6, 54 * aspect);
    const old = await layout2({ width: oldWidth, height: oldWidth / aspect });
    formatLines.push(
      `  A4 page 2483×3512 in Documenti at 200 KB: drawn ${now.printed.width.toFixed(1)} × ${now.heightMm.toFixed(1)} mm, ${now.info.width} × ${now.info.height} px, ${Math.round(now.r.size / 1000)} KB, level ${now.r.level}, ${Math.round(now.r.ppi)} ppi, q ${now.r.jpegQuality}`,
      `  (old rule, category only: drawn ${old.printed.width.toFixed(1)} × ${old.heightMm.toFixed(1)} mm, ${old.info.width} × ${old.info.height} px)`,
    );
    assert.ok(near2(now.printed.width, 190) && near2(now.heightMm, 268.7), `drawn ${now.printed.width} × ${now.heightMm}`);
    assert.ok(now.info.width >= 1000, `keeps at least 1000 px of width: ${now.info.width}`);
    assert.ok(now.r.kind === 'file' && now.r.size <= 200_000);
  });
  function near2(a, b) {
    return Math.abs(a - b) < 0.2;
  }
  async function letterPage(W, H) {
    const words = 'il contribuente dichiara che i dati indicati nel presente modello sono veritieri e che le spese sostenute nel periodo di imposta ammontano a euro come risulta dalla documentazione allegata ai sensi dell articolo comma lettera del testo unico'.split(' ');
    let s = 7;
    const lines = [];
    for (let l = 0; l < 30; l++) {
      let text = '';
      while (text.length < 92) text += words[(s++ * 13) % words.length] + ' ';
      lines.push(`<text x="236" y="${520 + l * 46}" font-family="Helvetica" font-size="40" fill="#1a1a1a">${text}</text>`);
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="#f4f1ea"/>${lines.join('')}</svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).raw().toBuffer({ resolveWithObject: true });
    const grain = noise(W * H);
    const rgb = Buffer.alloc(W * H * 3);
    for (let i = 0; i < W * H; i++) {
      const d = (grain[i] % 5) - 2;
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.max(0, Math.min(255, data[i * info.channels + c] + d));
    }
    return new Uint8Array(await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 90 }).toBuffer());
  }

  // ---- Imported PDFs made of scanned pages (~1.5 MB each): page 2 turned, page 3 inside a Form ----
  const scannedLines = [];
  await test('imported scanned PDFs (2–4 pages of ~1.5 MB) at 200 KB', async () => {
    const scans = [];
    for (let i = 0; i < 4; i++) scans.push(await scanPhoto(20 + i, 80));
    // A stand-in of a phone WebView that can't encode large images: fails over 0.3 MP, so even
    // the step that fits (about 0.4 MP a page) has to fall back to half the size
    const fragile = async (input) => {
      if (input.outWidth * input.outHeight > 300_000) throw new Error('canvas too large');
      return encode(input);
    };
    for (const count of [2, 3, 4]) {
      const source = await scannedPdf(scans.slice(0, count));
      const analysis = await optimize.analyse(source);
      for (const info of analysis.infos) assert.ok(Math.abs(optimize.ppiOf(info) - 300) < 1, `scan at 300 ppi, read ${optimize.ppiOf(info)}`);
      for (const [label, encoder] of [['', encode], [' (fragile WebView)', fragile]]) {
        const r = await optimize.optimizeToLimit(source, 200_000, encoder, { allowOverLimit: false, memo: optimize.newMemo() });
        assert.strictEqual(r.kind, 'file', `${count} pages${label}: ${r.kind}`);
        scannedLines.push(`  ${count} pages (${Math.round(source.length / 1000)} KB)${label}: ${Math.round(r.size / 1000)} KB, level ${r.level}, ${Math.round(r.ppi)} ppi, JPEG q ${r.jpegQuality}, ${optimize.qualityOfLevel(r.level, r.degraded)}${r.degraded ? ' (images made smaller than the step)' : ''}, minimum ${Math.round(r.minBytes / 1000)} KB${r.scanPpi !== null && r.scanPpi < optimize.READABLE_SCAN_PPI ? `, scan warning at ${Math.round(r.scanPpi)} ppi` : ''}`);
        if (encoder === encode) {
          assert.ok(r.size >= 150_000 && r.size <= 200_000, `${count} pages: ${r.size} between 150 and 200 KB`);
          assert.ok(r.level <= 12, `${count} pages: level ${r.level} well above the bottom of the ladder`);
        } else {
          // Never over the limit, and never described better than it is
          assert.ok(r.size <= 200_000, `${count} pages${label}: ${r.size}`);
          if (r.degraded) assert.strictEqual(optimize.qualityOfLevel(r.level, r.degraded), 'reduced');
        }
        assert.ok(r.bytes && r.bytes.length === r.size && r.size > 0, 'non-empty output');
        const back = await PDFDocument.load(r.bytes);
        assert.strictEqual(back.getPageCount(), count, 'reloads with its pages');
        assert.strictEqual(back.getPage(1).getRotation().angle, 90, 'page 2 still turned');
        // The ppi said is the ppi of the file made
        const out = await optimize.analyse(r.bytes);
        const real = Math.min(...out.infos.filter((i) => i.pages.size > 0).map((i) => optimize.ppiOf(i)));
        assert.ok(Math.abs(real - r.ppi) < 1.5, `ppi said ${r.ppi}, in the file ${real}`);
      }
    }
  });

  await test('remembered sizes that are wrong never give a result over the limit', async () => {
    const source = await scannedPdf([await scanPhoto(40, 80), await scanPhoto(41, 80)]);
    const memo = optimize.newMemo();
    // As if an earlier run had measured every step far too small (the WebView encoded differently)
    for (let level = 0; level < optimize.LADDER.length; level++) memo.sizes.set(String(level), 10_000);
    const r = await optimize.optimizeToLimit(source, 200_000, encode, { allowOverLimit: false, memo });
    assert.ok(r.kind === 'unreachable' || (r.kind === 'file' && r.fits && r.size <= 200_000), `${r.kind} ${r.size}`);
  });

  async function scannedPdf(jpegs) {
    const doc = await PDFDocument.create();
    for (const [p, jpeg] of jpegs.entries()) {
      const image = addImage(doc, { filter: 'DCTDecode', width: 2480, height: 3508, bytes: jpeg });
      const page = doc.addPage([595, 842]);
      if (p === 1) page.setRotation(degrees(90));
      if (p === 2) {
        // The scan inside a Form XObject drawn at half its size (Matrix 0.5, CTM × 1190 × 1684)
        const form = doc.context.register(
          PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1190, 1684], Matrix: [0.5, 0, 0, 0.5, 0, 0], Resources: { XObject: { Im0: image } } }), Buffer.from('q 1190 0 0 1684 0 0 cm /Im0 Do Q')),
        );
        page.node.setXObject(PDFName.of('Fm0'), form);
        page.pushOperators(drawObject('Fm0'));
      } else {
        place(page, 'Im0', image, 0, 0, 595, 842);
      }
    }
    return doc.save();
  }

  function scanPage(jpeg) {
    const info = photoPdf.jpegInfo(jpeg);
    const printed = physical.printedSizeMm('page', info.width / info.height, false);
    return { faces: [{ jpeg, widthMm: printed.width, heightMm: printed.height }] };
  }

  console.log(results.join('\n'));
  if (scanLines.length) console.log(scanLines.join('\n'));
  if (formatLines.length) console.log(formatLines.join('\n'));
  if (scannedLines.length) console.log(scannedLines.join('\n'));
  if (process.exitCode) console.log('\n✗ pdf optimize: failures');
  else console.log(`\n✓ pdf optimize: ${results.length} tests`);

  // The reference file, when it is there
  const reference = path.join(ROOT, 'riferimento', 'won.pdf');
  if (fs.existsSync(reference) && !process.exitCode) {
    console.log('');
    const { status } = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'pdf-reference.js'), reference], { stdio: 'inherit' });
    if (status) process.exitCode = status;
  }
})();
