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
const path = require('path'), fs = require('fs'), zlib = require('zlib'), assert = require('assert');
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
    const built = await optimize.build(analysis, images, { ppi: p, quality: q, rel: r, gray: false }, enc);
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
    const built = await optimize.build(analysis, images, { ppi: p, quality: q, rel: r, gray: false }, encode);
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
    const built = await optimize.build(analysis, images, { ppi: p, quality: q, rel: r, gray: false }, encode);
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

  console.log(results.join('\n'));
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
