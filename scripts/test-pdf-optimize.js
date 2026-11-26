#!/usr/bin/env node
/* global __dirname */
/*
 * Test of the PDF size reduction that keeps the text intact (npm run test:pdf): src/pdf/pdf-optimize.ts
 * on PDFs generated here with pdf-lib. The JPEG encoder of the app (the hidden WebView) is replaced by
 * a stand-in that returns bytes of a realistic size (pixels × quality); everything else is the real code.
 *
 *  1. text only: nothing to make lighter → unreachable below its size, the original when allowed
 *  2. text + large JPEG images: under the limit when it can be, never over the original; text content
 *     streams and fonts byte for byte the same, same pages, boxes and rotation
 *  3. one image shared by many pages, drawn through a Form XObject: made lighter once, at the size it
 *     is drawn (not the page size)
 *  4. a Flate image with a PNG predictor and a soft mask: pixels decoded exactly, mask untouched
 *  5. filters and colours not handled (JBIG2, CMYK JPEG): left as they are
 */
const path = require('path'), fs = require('fs'), Module = require('module'), zlib = require('zlib'), assert = require('assert');
const ROOT = path.join(__dirname, '..');
const ts = require(ROOT + '/node_modules/typescript');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, parent, ...rest) {
  if (req.startsWith('@/')) { const base = path.join(ROOT, 'src', req.slice(2)); for (const ext of ['.ts', '.tsx']) if (fs.existsSync(base + ext)) return base + ext; }
  return origResolve.call(this, req, parent, ...rest);
};
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, f);

const {
  PDFDocument, StandardFonts, PDFName, PDFRawStream, PDFStream, PDFDict, PDFArray, degrees,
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

// The stand-in encoder: a JPEG-looking result of a realistic size; counts its calls
function fakeEncoder() {
  const calls = [];
  const encode = async (input) => {
    calls.push(input);
    if (input.kind === 'rgb') assert.strictEqual(input.data.length, input.outWidth * input.outHeight * 3, 'rgb pixels at the output size');
    const size = Math.round(input.outWidth * input.outHeight * (0.02 + input.quality * 0.3)) + 600;
    const out = noise(size);
    out[0] = 0xff; out[1] = 0xd8;
    return out;
  };
  return { encode, calls };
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
  // Same pages, boxes and rotation
  assert.strictEqual(after.getPageCount(), before.getPageCount(), 'page count');
  before.getPages().forEach((page, i) => {
    const other = after.getPage(i);
    assert.deepStrictEqual(other.getMediaBox(), page.getMediaBox(), `MediaBox of page ${i + 1}`);
    assert.strictEqual(other.getRotation().angle, page.getRotation().angle, `rotation of page ${i + 1}`);
  });
  return compared;
}

const results = [];
async function test(name, run) {
  try {
    await run();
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
    const { encode, calls } = fakeEncoder();
    const analysis = await optimize.analyzePdf(original);
    assert.strictEqual(analysis.candidates.length, 0);
    const blocked = await optimize.optimizeToLimit(original, 1000, encode, { allowOverLimit: false });
    assert.strictEqual(blocked.result.kind, 'unreachable');
    assert.strictEqual(blocked.result.nothingToSave, true);
    assert.strictEqual(blocked.result.minBytes, original.length);
    const allowed = await optimize.optimizeToLimit(original, 1000, encode, { allowOverLimit: true, smallest: blocked.smallest });
    assert.strictEqual(allowed.result.kind, 'file');
    assert.strictEqual(allowed.result.bytes, null, 'the original goes');
    assert.strictEqual(calls.length, 0);
  });

  await test('text + large JPEG images: under the limit, text intact, never over the original', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 4; i++) {
      const page = await textPage(doc, font, `Fattura ${i + 1}`, i === 1 ? [842, 595] : [595, 842]);
      if (i === 2) page.setRotation(degrees(90));
      const image = addImage(doc, { filter: 'DCTDecode', width: 2400, height: 3300, bytes: noise(900_000) });
      place(page, 'Im0', image, 40, 40, 300, 412); // 300 × 412 points: 2400 px are 576 dpi there
    }
    const original = await doc.save();
    const { encode } = fakeEncoder();

    const fit = await optimize.optimizeToLimit(original, 1_000_000, encode, { allowOverLimit: false });
    assert.strictEqual(fit.result.kind, 'file');
    assert.ok(fit.result.fits && fit.result.size <= 1_000_000, `fits: ${fit.result.size}`);
    assert.ok(fit.result.size < original.length);
    const compared = await assertTextIntact(original, fit.result.bytes);
    assert.ok(compared >= 4, 'content streams compared');
    // The gentlest level that fits, not the floor
    assert.ok(fit.result.reached.quality > optimize.IMAGE_LEVELS[optimize.IMAGE_FLOOR].quality, 'better than the floor');

    // A limit under the smallest: nothing made, the minimum said
    const blocked = await optimize.optimizeToLimit(original, 50_000, encode, { allowOverLimit: false, smallest: fit.smallest });
    assert.strictEqual(blocked.result.kind, 'unreachable');
    assert.ok(blocked.result.minBytes > 50_000 && blocked.result.minBytes < original.length);
    // "Invia a …": exactly that smallest file
    const allowed = await optimize.optimizeToLimit(original, 50_000, encode, { allowOverLimit: true, smallest: fit.smallest });
    assert.strictEqual(allowed.result.size, blocked.result.minBytes);
    assert.ok(allowed.result.size <= original.length);
    await assertTextIntact(original, allowed.result.bytes);
    // The floor: at least 100 dpi where the image is drawn (300 points = 4.17 inches)
    const floorDpi = allowed.result.reached.dpi;
    assert.ok(floorDpi >= 99 && floorDpi <= 110, `floor dpi ${floorDpi}`);
  });

  await test('shared image inside a Form XObject: once, at the size it is drawn', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const logo = addImage(doc, { filter: 'DCTDecode', width: 1500, height: 1500, bytes: noise(300_000) });
    const formContent = Buffer.from('q 72 0 0 72 0 0 cm /Logo Do Q');
    const form = doc.context.register(
      PDFRawStream.of(doc.context.obj({ Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 72, 72], Resources: { XObject: { Logo: logo } } }), formContent),
    );
    for (let i = 0; i < 10; i++) {
      const page = await textPage(doc, font, `Pagina ${i + 1}`);
      page.node.setXObject(PDFName.of('Fm0'), form);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, 450, 740), drawObject('Fm0'), popGraphicsState());
    }
    const original = await doc.save();
    const analysis = await optimize.analyzePdf(original);
    assert.strictEqual(analysis.candidates.length, 1, 'one image object');
    const [logoCandidate] = analysis.candidates;
    assert.ok(Math.abs(logoCandidate.placed.width - 72) < 0.01, `placed at 1 inch, not the page: ${logoCandidate.placed.width}`);
    const { encode, calls } = fakeEncoder();
    const built = await optimize.buildAtLevel(analysis, optimize.IMAGE_FLOOR, encode);
    assert.strictEqual(calls.length, 1, 'encoded once for 10 pages');
    assert.strictEqual(calls[0].outWidth, 100, '100 dpi on 1 inch');
    await assertTextIntact(original, built.bytes);
  });

  await test('Flate image with PNG predictor and soft mask: exact pixels, mask untouched', async () => {
    const width = 400, height = 300;
    const pixels = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      pixels[i] = x & 255; pixels[i + 1] = y & 255; pixels[i + 2] = (x * y) & 255;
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
    const maskBytes = zlib.deflateSync(Buffer.from(noise(width * height)));
    const mask = addImage(doc, { filter: 'FlateDecode', width, height, bytes: maskBytes, colorSpace: 'DeviceGray' });
    const image = addImage(doc, {
      filter: 'FlateDecode', width, height, bytes: zlib.deflateSync(filtered),
      extra: { SMask: mask, DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width } },
    });
    place(page, 'Im0', image, 40, 40, 400, 300);
    const original = await doc.save();
    const analysis = await optimize.analyzePdf(original);
    assert.strictEqual(analysis.candidates.length, 1, 'the image, not its mask');
    const decoded = optimize.rgbPixels(analysis.candidates[0], width, height);
    assert.deepStrictEqual(Buffer.from(decoded), Buffer.from(pixels), 'predictor undone exactly');

    const { encode } = fakeEncoder();
    const built = await optimize.buildAtLevel(analysis, optimize.IMAGE_FLOOR, encode);
    const after = await PDFDocument.load(built.bytes);
    const outImage = after.context.lookup(image);
    assert.strictEqual(outImage.dict.lookup(PDFName.of('Filter')), PDFName.of('DCTDecode'));
    assert.ok(outImage.dict.get(PDFName.of('SMask')) !== undefined, 'still has its mask');
    assert.ok(!outImage.dict.has(PDFName.of('DecodeParms')));
    const outMask = after.context.lookup(mask);
    assert.deepStrictEqual(Buffer.from(outMask.contents), Buffer.from(maskBytes), 'mask byte-identical');
    await assertTextIntact(original, built.bytes);
  });

  await test('filters and colours not handled: left as they are', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = await textPage(doc, font, 'Strani');
    const jbig2 = addImage(doc, { filter: 'JBIG2Decode', width: 2000, height: 2000, bytes: noise(200_000), colorSpace: 'DeviceGray', bits: 1 });
    const cmyk = addImage(doc, { filter: 'DCTDecode', width: 2000, height: 2000, bytes: noise(400_000), colorSpace: 'DeviceCMYK' });
    const decode = addImage(doc, { filter: 'DCTDecode', width: 2000, height: 2000, bytes: noise(400_000), extra: { Decode: [1, 0, 1, 0, 1, 0] } });
    place(page, 'Im0', jbig2, 0, 0, 200, 200);
    place(page, 'Im1', cmyk, 200, 0, 200, 200);
    place(page, 'Im2', decode, 400, 0, 100, 100);
    const original = await doc.save();
    const analysis = await optimize.analyzePdf(original);
    assert.strictEqual(analysis.candidates.length, 0);
    const { encode } = fakeEncoder();
    const result = await optimize.optimizeToLimit(original, 100_000, encode, { allowOverLimit: false });
    assert.strictEqual(result.result.kind, 'unreachable');
    assert.strictEqual(result.result.nothingToSave, true);
  });

  await test('an encrypted PDF is refused (the original goes)', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const bytes = await doc.save({ useObjectStreams: false });
    // A trailer with /Encrypt is enough for pdf-lib to refuse it
    const plain = Buffer.from(bytes).toString('latin1');
    assert.ok(plain.includes('trailer\n<<'));
    const text = plain.replace('trailer\n<<', 'trailer\n<<\n/Encrypt << /Filter /Standard >>');
    await assert.rejects(optimize.analyzePdf(Buffer.from(text, 'latin1')));
  });

  console.log(results.join('\n'));
  if (process.exitCode) console.log('\n✗ pdf optimize: failures');
  else console.log(`\n✓ pdf optimize: ${results.length} tests`);
})();
