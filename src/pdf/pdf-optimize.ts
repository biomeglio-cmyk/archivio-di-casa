import {
  decodePDFRawStream,
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  type PDFObject,
} from 'pdf-lib';

// A lighter copy of a PDF where the TEXT STAYS EXACTLY THE SAME: only the images inside it are
// made smaller (fewer pixels, JPEG quality). Pages are never redrawn. Fonts, content streams
// (text and vector drawings), links, form fields, page boxes and rotation are copied byte for byte.
//
// What is made lighter, each object once (also when it is shared by many pages or sits inside a
// Form XObject): images in JPEG (DCTDecode) or Flate 8-bit RGB / grey / ICC (3 or 1 colours) /
// Indexed. Everything else is left as it is: CMYK, JBIG2, CCITT, JPEG 2000, 1-bit masks, images
// with a Decode array or a colour-key mask, the soft masks (SMask) themselves (they may keep their
// own size: the PDF maps both on the same square), other colour spaces. Correctness over savings.
//
// Pure pdf-lib: the pixels are decoded and encoded by `encode` (the hidden WebView in the app, a
// stand-in in the tests). Nothing is written here.

export type EncodeInput = {
  kind: 'jpeg' | 'rgb'; // the JPEG of the image as it is, or RGB pixels already at the output size
  data: Uint8Array;
  width: number;
  height: number;
  outWidth: number;
  outHeight: number;
  quality: number; // 0–1
};
export type Encode = (input: EncodeInput) => Promise<Uint8Array>; // JPEG bytes

export type ImageLevel = { dpi: number; quality: number };

// From the gentlest; the last one is the legibility floor of images: about 100 dpi at the size
// they are placed on the page, JPEG quality 0.45
export const IMAGE_LEVELS: readonly ImageLevel[] = [
  { dpi: 220, quality: 0.8 },
  { dpi: 180, quality: 0.72 },
  { dpi: 150, quality: 0.65 },
  { dpi: 130, quality: 0.55 },
  { dpi: 100, quality: 0.45 },
];
export const IMAGE_FLOOR = IMAGE_LEVELS.length - 1;

const MIN_IMAGE_BYTES = 12_000; // smaller images are not worth it
const MAX_PIXELS = 40_000_000; // larger ones are left as they are (memory)
const MAX_RGB_PIXELS = 8_000_000; // pixels sent to the WebView at most
const POINTS_PER_INCH = 72;

type ColourSpace = { components: 1 | 3; output: PDFObject; indexed?: { base: 1 | 3; hival: number; lookup: Uint8Array } };

export type Candidate = {
  ref: PDFRef;
  original: PDFRawStream;
  kind: 'jpeg' | 'flate';
  width: number;
  height: number;
  bits: number;
  colour: ColourSpace;
  predictor: { columns: number; colors: number; bits: number } | null; // PNG predictor of a Flate image
  placed: { width: number; height: number }; // largest size it is drawn at, in points
};

export type Analysis = {
  doc: PDFDocument;
  pages: number;
  candidates: Candidate[];
};

export type Built = {
  bytes: Uint8Array;
  changed: number; // images made lighter
  lowestDpi: number; // lowest dpi of a changed image at its placed size (Infinity if none)
  quality: number; // JPEG quality of the level (0–1)
};

// ---------------------------------------------------------------------------------------------
// Opening

export async function analyzePdf(bytes: Uint8Array): Promise<Analysis> {
  // Throws on an encrypted PDF (ignoreEncryption: false): it goes as it is
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = doc.context;
  const pages = doc.getPageCount();

  stripExtras(doc);
  dropUnused(doc);

  const placed = placements(doc);
  const fallback = largestPage(doc);

  // Soft masks and stencil masks of other images: never changed
  const masks = new Set<string>();
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFStream) || !isImage(object.dict)) continue;
    for (const key of ['SMask', 'Mask']) {
      const value = object.dict.get(PDFName.of(key));
      if (value instanceof PDFRef) masks.add(value.tag);
    }
  }

  const candidates: Candidate[] = [];
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || !isImage(object.dict) || masks.has(ref.tag)) continue;
    const candidate = candidateOf(doc, ref, object, placed.get(ref.tag) ?? fallback);
    if (candidate) candidates.push(candidate);
  }
  return { doc, pages, candidates };
}

function isImage(dict: PDFDict): boolean {
  return dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image');
}

// Page thumbnails and the XMP of the document (not for PDF/A, whose rules need it) are dropped
function stripExtras(doc: PDFDocument): void {
  const catalog = doc.catalog;
  if (!catalog.has(PDFName.of('OutputIntents'))) catalog.delete(PDFName.of('Metadata'));
  forEachPage(doc, (page) => page.delete(PDFName.of('Thumb')));
}

// Objects no longer reachable from the trailer (old revisions, object streams…) are not saved
function dropUnused(doc: PDFDocument): void {
  const context = doc.context;
  const reached = new Set<string>();
  const visit = (object: PDFObject | undefined, depth: number) => {
    if (!object || depth > 500) return;
    if (object instanceof PDFRef) {
      if (reached.has(object.tag)) return;
      reached.add(object.tag);
      visit(context.lookup(object), depth + 1);
    } else if (object instanceof PDFDict) {
      for (const [, value] of object.entries()) visit(value, depth + 1);
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) visit(object.get(i), depth + 1);
    } else if (object instanceof PDFStream) {
      visit(object.dict, depth + 1);
    }
  };
  const trailer = context.trailerInfo;
  for (const root of [trailer.Root, trailer.Info, trailer.Encrypt, trailer.ID]) visit(root as PDFObject | undefined, 0);
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reached.has(ref.tag)) context.delete(ref);
  }
}

function forEachPage(doc: PDFDocument, visit: (page: PDFDict, inherited: { resources?: PDFDict; mediaBox?: PDFArray }) => void) {
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict, inherited: { resources?: PDFDict; mediaBox?: PDFArray }, depth: number) => {
    if (seen.has(node) || depth > 64) return;
    seen.add(node);
    const here = {
      resources: node.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? inherited.resources,
      mediaBox: node.lookupMaybe(PDFName.of('MediaBox'), PDFArray) ?? inherited.mediaBox,
    };
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) {
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.lookup(i);
        if (kid instanceof PDFDict) walk(kid, here, depth + 1);
      }
    } else {
      visit(node, here);
    }
  };
  const root = doc.catalog.lookupMaybe(PDFName.of('Pages'), PDFDict);
  if (root) walk(root, {}, 0);
}

function largestPage(doc: PDFDocument): { width: number; height: number } {
  let width = 612;
  let height = 792;
  let area = 0;
  forEachPage(doc, (_, { mediaBox }) => {
    if (!mediaBox || mediaBox.size() < 4) return;
    const box = [0, 1, 2, 3].map((i) => numberAt(mediaBox, i));
    const w = Math.abs(box[2] - box[0]);
    const h = Math.abs(box[3] - box[1]);
    if (w * h > area) {
      area = w * h;
      width = w;
      height = h;
    }
  });
  return { width, height };
}

function numberAt(array: PDFArray, index: number): number {
  const value = array.lookup(index);
  return value instanceof PDFNumber ? value.asNumber() : 0;
}

// ---------------------------------------------------------------------------------------------
// Where images are drawn: the content of every page (and of the Form XObjects it uses) is read
// for its cm, q, Q and Do operators only, to know the largest size each image is placed at

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function placements(doc: PDFDocument): Map<string, { width: number; height: number }> {
  const context = doc.context;
  const sizes = new Map<string, { width: number; height: number }>();
  let budget = 20_000; // Form XObjects drawn, at most (a PDF built to loop can't hang the app)

  const run = (content: Uint8Array, resources: PDFDict | undefined, start: Matrix, depth: number) => {
    const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    let ctm = start;
    const stack: Matrix[] = [];
    scanOperators(content, (operator, operands) => {
      if (operator === 'q') stack.push(ctm);
      else if (operator === 'Q') ctm = stack.pop() ?? ctm;
      else if (operator === 'cm' && operands.length >= 6) {
        const m = operands.slice(-6).map(Number) as Matrix;
        if (m.every(Number.isFinite)) ctm = multiply(m, ctm);
      } else if (operator === 'Do' && xobjects) {
        const name = operands[operands.length - 1];
        if (typeof name !== 'string' || !name.startsWith('/')) return;
        const ref = xobjects.get(PDFName.of(name.slice(1)));
        const object = ref instanceof PDFRef ? context.lookup(ref) : undefined;
        if (!(ref instanceof PDFRef) || !(object instanceof PDFStream)) return;
        const subtype = object.dict.lookup(PDFName.of('Subtype'));
        if (subtype === PDFName.of('Image')) {
          const width = Math.hypot(ctm[0], ctm[1]);
          const height = Math.hypot(ctm[2], ctm[3]);
          const known = sizes.get(ref.tag);
          sizes.set(ref.tag, { width: Math.max(width, known?.width ?? 0), height: Math.max(height, known?.height ?? 0) });
        } else if (subtype === PDFName.of('Form') && depth < 12 && budget-- > 0 && object instanceof PDFRawStream) {
          const matrix = object.dict.lookupMaybe(PDFName.of('Matrix'), PDFArray);
          const m: Matrix = matrix && matrix.size() === 6 ? ([0, 1, 2, 3, 4, 5].map((i) => numberAt(matrix, i)) as Matrix) : IDENTITY;
          const own = object.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? resources;
          const decoded = decodeSafely(object);
          if (decoded) run(decoded, own, multiply(m, ctm), depth + 1);
        }
      }
    });
  };

  forEachPage(doc, (page, { resources }) => {
    const contents = page.lookup(PDFName.of('Contents'));
    const streams: PDFRawStream[] = [];
    if (contents instanceof PDFRawStream) streams.push(contents);
    else if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const item = contents.lookup(i);
        if (item instanceof PDFRawStream) streams.push(item);
      }
    }
    // The streams of a page are one content, split anywhere: read together
    const parts = streams.map(decodeSafely).filter((part): part is Uint8Array => part !== null);
    const total = parts.reduce((sum, part) => sum + part.length + 1, 0);
    const joined = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      joined.set(part, offset);
      offset += part.length;
      joined[offset++] = 0x0a;
    }
    run(joined, resources, IDENTITY, 0);
  });
  return sizes;
}

function decodeSafely(stream: PDFRawStream): Uint8Array | null {
  try {
    return decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }
}

const WHITE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIMITER = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

// The operators of a content stream with their operands (numbers as strings, names as "/Name");
// strings, arrays, dictionaries and inline images are skipped
export function scanOperators(data: Uint8Array, onOperator: (operator: string, operands: string[]) => void): void {
  const n = data.length;
  let i = 0;
  let operands: string[] = [];
  const word = (from: number) => {
    let end = from;
    while (end < n && !WHITE.has(data[end]) && !DELIMITER.has(data[end])) end++;
    return end;
  };
  const text = (from: number, to: number) => {
    let s = '';
    for (let k = from; k < to; k++) s += String.fromCharCode(data[k]);
    return s;
  };
  while (i < n) {
    const c = data[i];
    if (WHITE.has(c)) {
      i++;
    } else if (c === 0x25) {
      // % comment
      while (i < n && data[i] !== 0x0a && data[i] !== 0x0d) i++;
    } else if (c === 0x28) {
      // (literal string), nested parentheses and escapes
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        if (data[i] === 0x5c) i += 2;
        else {
          if (data[i] === 0x28) depth++;
          else if (data[i] === 0x29) depth--;
          i++;
        }
      }
      operands.push('(');
    } else if (c === 0x3c && data[i + 1] === 0x3c) {
      i += 2; // << of an inline dictionary: its contents are read as operands, then dropped
    } else if (c === 0x3e && data[i + 1] === 0x3e) {
      i += 2;
    } else if (c === 0x3c) {
      while (i < n && data[i] !== 0x3e) i++;
      i++;
      operands.push('<');
    } else if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x29 || c === 0x3e) {
      i++;
    } else if (c === 0x2f) {
      const end = word(i + 1);
      operands.push(text(i, end));
      i = end;
    } else {
      const end = Math.max(word(i), i + 1);
      const token = text(i, end);
      i = end;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(token)) {
        operands.push(token);
      } else if (token === 'BI') {
        // Inline image: its data runs from "ID " to a whitespace, "EI" and a whitespace
        const id = findSequence(data, i, [0x49, 0x44]);
        let k = id < 0 ? n : id + 3;
        while (k < n) {
          if (
            data[k] === 0x45 &&
            data[k + 1] === 0x49 &&
            WHITE.has(data[k - 1]) &&
            (k + 2 >= n || WHITE.has(data[k + 2]) || DELIMITER.has(data[k + 2]))
          ) {
            break;
          }
          k++;
        }
        i = k + 2;
        operands = [];
      } else {
        onOperator(token, operands);
        operands = [];
      }
    }
  }
}

function findSequence(data: Uint8Array, from: number, sequence: number[]): number {
  for (let i = from; i + sequence.length <= data.length; i++) {
    if (sequence.every((byte, k) => data[i + k] === byte) && (i === 0 || WHITE.has(data[i - 1])) && WHITE.has(data[i + 2] ?? 0x20)) {
      return i;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------------------------
// Which images can be made lighter

function candidateOf(
  doc: PDFDocument,
  ref: PDFRef,
  stream: PDFRawStream,
  placed: { width: number; height: number },
): Candidate | null {
  const dict = stream.dict;
  const get = (key: string) => dict.lookup(PDFName.of(key));
  if (get('ImageMask') === PDFBool.True) return null;
  if (dict.has(PDFName.of('Decode'))) return null;
  if (get('Mask') instanceof PDFArray) return null; // colour key: a lossy JPEG would break it
  if (dict.has(PDFName.of('SMaskInData'))) return null;
  if (stream.contents.length < MIN_IMAGE_BYTES) return null;

  let filter = get('Filter');
  if (filter instanceof PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : undefined;
  const kind = filter === PDFName.of('DCTDecode') ? 'jpeg' : filter === PDFName.of('FlateDecode') ? 'flate' : null;
  if (!kind) return null;

  const width = numberOf(get('Width'));
  const height = numberOf(get('Height'));
  const bits = numberOf(get('BitsPerComponent'));
  if (!width || !height || width * height > MAX_PIXELS) return null;

  const colour = colourSpaceOf(doc, get('ColorSpace'), kind === 'flate');
  if (!colour) return null;

  let predictor: Candidate['predictor'] = null;
  let parms = get('DecodeParms');
  if (parms instanceof PDFArray) parms = parms.size() === 1 ? parms.lookup(0) : undefined;
  if (parms instanceof PDFDict) {
    if (kind === 'jpeg') return null; // ColorTransform and the like: not ours to guess
    const value = numberOf(parms.lookup(PDFName.of('Predictor'))) || 1;
    if (value >= 10) {
      const colors = numberOf(parms.lookup(PDFName.of('Colors'))) || 1;
      const pbits = numberOf(parms.lookup(PDFName.of('BitsPerComponent'))) || 8;
      const columns = numberOf(parms.lookup(PDFName.of('Columns'))) || 1;
      if (columns !== width || pbits !== bits || colors !== (colour.indexed ? 1 : colour.components)) return null;
      predictor = { columns, colors, bits: pbits };
    } else if (value !== 1) {
      return null; // TIFF predictor
    }
  }

  if (kind === 'jpeg' && bits !== 8) return null;
  if (kind === 'flate' && (colour.indexed ? ![1, 2, 4, 8].includes(bits) : bits !== 8)) return null;

  return { ref, original: stream, kind, width, height, bits, colour, predictor, placed };
}

function numberOf(value: PDFObject | undefined): number {
  return value instanceof PDFNumber ? value.asNumber() : 0;
}

// RGB, grey and ICC with 3 or 1 colours, and Indexed on one of them; null for anything else
function colourSpaceOf(doc: PDFDocument, value: PDFObject | undefined, allowIndexed: boolean): ColourSpace | null {
  const context = doc.context;
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  const rgb = PDFName.of('DeviceRGB');
  if (resolved === rgb) return { components: 3, output: rgb };
  if (resolved === PDFName.of('DeviceGray')) return { components: 1, output: rgb };
  if (!(resolved instanceof PDFArray) || resolved.size() < 2) return null;
  const family = resolved.lookup(0);
  if (family === PDFName.of('ICCBased')) {
    const profile = resolved.lookup(1);
    if (!(profile instanceof PDFStream)) return null;
    const components = numberOf(profile.dict.lookup(PDFName.of('N')));
    // RGB profile kept with the image (the values don't change); a grey one becomes RGB
    if (components === 3) return { components: 3, output: value ?? resolved };
    if (components === 1) return { components: 1, output: rgb };
    return null;
  }
  if (family === PDFName.of('Indexed') && allowIndexed && resolved.size() === 4) {
    const base = colourSpaceOf(doc, resolved.get(1), false);
    if (!base || base.indexed) return null;
    const hival = numberOf(resolved.lookup(2));
    const table = resolved.lookup(3);
    let lookup: Uint8Array | null = null;
    if (table instanceof PDFRawStream) lookup = decodeSafely(table);
    else if (table && 'asBytes' in table && typeof (table as { asBytes: unknown }).asBytes === 'function') {
      lookup = (table as unknown as { asBytes: () => Uint8Array }).asBytes();
    }
    if (!lookup || lookup.length < (hival + 1) * base.components) return null;
    return { components: 3, output: base.output, indexed: { base: base.components, hival, lookup } };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Building a lighter copy at one level

// Output size of an image at a level: never more pixels than it has, never under the level's dpi
// at the largest size it is drawn
export function targetSize(candidate: Candidate, level: ImageLevel): { width: number; height: number; dpi: number } {
  const inchesWide = candidate.placed.width / POINTS_PER_INCH;
  const inchesHigh = candidate.placed.height / POINTS_PER_INCH;
  const need = Math.max(
    inchesWide > 0 ? (inchesWide * level.dpi) / candidate.width : 0,
    inchesHigh > 0 ? (inchesHigh * level.dpi) / candidate.height : 0,
  );
  let scale = Math.min(1, need || 1);
  if (scale > 0.95) scale = 1;
  if (candidate.kind === 'flate') scale = Math.min(scale, Math.sqrt(MAX_RGB_PIXELS / (candidate.width * candidate.height)));
  const width = Math.max(1, Math.round(candidate.width * scale));
  const height = Math.max(1, Math.round(candidate.height * scale));
  const dpi = inchesWide > 0 ? width / inchesWide : Infinity;
  return { width, height, dpi };
}

export async function buildAtLevel(
  analysis: Analysis,
  levelIndex: number,
  encode: Encode,
  options: { onImage?: (index: number, count: number) => void; check?: () => void } = {},
): Promise<Built> {
  const { doc, candidates } = analysis;
  const level = IMAGE_LEVELS[levelIndex];
  let changed = 0;
  let lowestDpi = Infinity;
  try {
    for (const [index, candidate] of candidates.entries()) {
      options.check?.();
      options.onImage?.(index + 1, candidates.length);
      const size = targetSize(candidate, level);
      let jpeg: Uint8Array;
      try {
        jpeg = await encode(
          candidate.kind === 'jpeg'
            ? { kind: 'jpeg', data: candidate.original.contents, width: candidate.width, height: candidate.height, outWidth: size.width, outHeight: size.height, quality: level.quality }
            : { kind: 'rgb', data: rgbPixels(candidate, size.width, size.height), width: size.width, height: size.height, outWidth: size.width, outHeight: size.height, quality: level.quality },
        );
      } catch (error) {
        if (isCancel(error)) throw error;
        continue; // this image stays as it is
      }
      // Only when it is really lighter
      if (jpeg.length >= candidate.original.contents.length * 0.9) continue;
      doc.context.assign(candidate.ref, replacement(doc, candidate, jpeg, size));
      changed++;
      lowestDpi = Math.min(lowestDpi, size.dpi);
    }
    options.check?.();
    const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
    return { bytes, changed, lowestDpi, quality: level.quality };
  } finally {
    // The next level starts again from the original images
    for (const candidate of candidates) doc.context.assign(candidate.ref, candidate.original);
  }
}

function isCancel(error: unknown): boolean {
  return error instanceof Error && error.name === 'ReduceCancelled';
}

function replacement(doc: PDFDocument, candidate: Candidate, jpeg: Uint8Array, size: { width: number; height: number }): PDFRawStream {
  const dict = candidate.original.dict.clone(doc.context);
  for (const key of ['Filter', 'DecodeParms', 'Length', 'Metadata', 'Alternates']) dict.delete(PDFName.of(key));
  dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
  dict.set(PDFName.of('Width'), PDFNumber.of(size.width));
  dict.set(PDFName.of('Height'), PDFNumber.of(size.height));
  dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
  dict.set(PDFName.of('ColorSpace'), candidate.colour.output);
  return PDFRawStream.of(dict, jpeg);
}

// ---------------------------------------------------------------------------------------------
// Pixels of a Flate image: decoded, PNG predictor undone, palette expanded, scaled down to the
// output size (average of each block), as RGB

export function rgbPixels(candidate: Candidate, outWidth: number, outHeight: number): Uint8Array {
  const raw = decodePDFRawStream(candidate.original).decode();
  const { width, height, bits, colour } = candidate;
  const samples = colour.indexed ? 1 : colour.components;
  const rowBytes = Math.ceil((width * samples * bits) / 8);
  const data = candidate.predictor ? unpredict(raw, rowBytes, Math.max(1, Math.ceil((samples * bits) / 8)), height) : raw;
  if (data.length < rowBytes * height) throw new Error('image data too short');

  // One row of the source as RGB
  const row = new Uint8Array(width * 3);
  const readRow = (y: number) => {
    const start = y * rowBytes;
    if (colour.indexed) {
      const { base, hival, lookup } = colour.indexed;
      for (let x = 0; x < width; x++) {
        let index: number;
        if (bits === 8) index = data[start + x];
        else {
          const bit = x * bits;
          index = (data[start + (bit >> 3)] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
        }
        index = Math.min(index, hival);
        if (base === 3) {
          row[x * 3] = lookup[index * 3];
          row[x * 3 + 1] = lookup[index * 3 + 1];
          row[x * 3 + 2] = lookup[index * 3 + 2];
        } else {
          row[x * 3] = row[x * 3 + 1] = row[x * 3 + 2] = lookup[index];
        }
      }
    } else if (samples === 3) {
      row.set(data.subarray(start, start + width * 3));
    } else {
      for (let x = 0; x < width; x++) row[x * 3] = row[x * 3 + 1] = row[x * 3 + 2] = data[start + x];
    }
  };

  const out = new Uint8Array(outWidth * outHeight * 3);
  const sums = new Float64Array(outWidth * 3);
  const counts = new Float64Array(outWidth);
  let y = 0;
  for (let oy = 0; oy < outHeight; oy++) {
    const yEnd = Math.max(y + 1, Math.round(((oy + 1) * height) / outHeight));
    sums.fill(0);
    counts.fill(0);
    for (; y < yEnd && y < height; y++) {
      readRow(y);
      for (let x = 0; x < width; x++) {
        const ox = Math.min(outWidth - 1, Math.floor((x * outWidth) / width));
        sums[ox * 3] += row[x * 3];
        sums[ox * 3 + 1] += row[x * 3 + 1];
        sums[ox * 3 + 2] += row[x * 3 + 2];
        counts[ox]++;
      }
    }
    for (let ox = 0; ox < outWidth; ox++) {
      const count = counts[ox] || 1;
      const at = (oy * outWidth + ox) * 3;
      out[at] = Math.round(sums[ox * 3] / count);
      out[at + 1] = Math.round(sums[ox * 3 + 1] / count);
      out[at + 2] = Math.round(sums[ox * 3 + 2] / count);
    }
  }
  return out;
}

// PNG predictors (10–15): each row starts with its filter type
function unpredict(data: Uint8Array, rowBytes: number, pixelBytes: number, height: number): Uint8Array {
  const out = new Uint8Array(rowBytes * height);
  let previous = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    const start = y * (rowBytes + 1);
    if (start + rowBytes >= data.length + 1) break;
    const type = data[start];
    const row = out.subarray(y * rowBytes, (y + 1) * rowBytes);
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[start + 1 + x] ?? 0;
      const left = x >= pixelBytes ? row[x - pixelBytes] : 0;
      const up = previous[x];
      const upLeft = x >= pixelBytes ? previous[x - pixelBytes] : 0;
      let value: number;
      switch (type) {
        case 1:
          value = raw + left;
          break;
        case 2:
          value = raw + up;
          break;
        case 3:
          value = raw + ((left + up) >> 1);
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          value = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default:
          value = raw;
      }
      row[x] = value & 0xff;
    }
    previous = row;
  }
  return out;
}

// The output must open and have the same pages
export async function validate(bytes: Uint8Array, pages: number): Promise<boolean> {
  try {
    const check = await PDFDocument.load(bytes, { updateMetadata: false });
    return check.getPageCount() === pages;
  } catch {
    return false;
  }
}

export function qualityOf(built: Built): { dpi: number; quality: number } | null {
  return built.changed > 0 ? { dpi: built.lowestDpi, quality: built.quality } : null;
}

// ---------------------------------------------------------------------------------------------
// To a limit

// The smallest version of a file: its images at the floor (bytes), or the original (null)
export type Smallest = { bytes: Uint8Array | null; size: number; nothingToSave: boolean; reached: Reached | null };
export type Reached = { dpi: number; quality: number }; // lowest dpi of a changed image, JPEG quality 0–1

export type OptimizeResult =
  // bytes null = the original as it is
  | { kind: 'file'; bytes: Uint8Array | null; size: number; fits: boolean; minBytes: number; reached: Reached | null }
  // Over the limit even at the smallest: nothing is made, the user decides
  | { kind: 'unreachable'; minBytes: number; nothingToSave: boolean };

export type OptimizeOptions = {
  allowOverLimit: boolean; // the user chose "Invia a…": the smallest goes even over the limit
  smallest?: Smallest | null; // known from an earlier limit for the same file
  check?: () => void; // throws to stop
  onProgress?: (phase: 'minimum' | 'fit', index: number, count: number) => void;
};

// 1. the smallest (every image at the floor, or the original if that is smaller); 2. over the
// limit: unreachable (or the smallest, if allowed); 3. the gentlest level that fits, at most
// ceil(log2(levels)) more builds. Every build must open again with the same pages, and nothing is
// ever larger than the original.
export async function optimizeToLimit(
  source: Uint8Array,
  limitBytes: number,
  encode: Encode,
  options: OptimizeOptions,
): Promise<{ result: OptimizeResult; smallest: Smallest }> {
  const analysis = await analyzePdf(source); // throws on encrypted or damaged PDFs
  options.check?.();

  const build = async (level: number, phase: 'minimum' | 'fit'): Promise<Built | null> => {
    const built = await buildAtLevel(analysis, level, encode, {
      check: options.check,
      onImage: (index, count) => options.onProgress?.(phase, index, count),
    });
    options.check?.();
    return (await validate(built.bytes, analysis.pages)) ? built : null;
  };

  let smallest = options.smallest ?? null;
  if (!smallest) {
    const floor = analysis.candidates.length > 0 ? await build(IMAGE_FLOOR, 'minimum') : null;
    smallest =
      floor && floor.bytes.length < source.length
        ? { bytes: floor.bytes, size: floor.bytes.length, nothingToSave: floor.changed === 0, reached: qualityOf(floor) }
        : { bytes: null, size: source.length, nothingToSave: true, reached: null };
  }

  if (smallest.size > limitBytes) {
    const result: OptimizeResult = options.allowOverLimit
      ? { kind: 'file', bytes: smallest.bytes, size: smallest.size, fits: false, minBytes: smallest.size, reached: smallest.reached }
      : { kind: 'unreachable', minBytes: smallest.size, nothingToSave: smallest.nothingToSave };
    return { result, smallest };
  }

  // The floor fits: a gentler level, if one fits too
  const best = await searchLevel(
    async (level) => (await build(level, 'fit')) ?? { bytes: new Uint8Array(limitBytes + 1), changed: 0, lowestDpi: Infinity, quality: 1 },
    limitBytes,
    0,
    IMAGE_FLOOR - 1,
  );
  const chosen =
    best && best.built.bytes.length <= limitBytes && best.built.bytes.length < source.length
      ? { bytes: best.built.bytes, size: best.built.bytes.length, reached: qualityOf(best.built) }
      : { bytes: smallest.bytes, size: smallest.size, reached: smallest.reached };
  return { result: { kind: 'file', ...chosen, fits: true, minBytes: smallest.size }, smallest };
}

// The gentlest level whose size fits, searching between `from` and `to` (sizes shrink as the
// level grows)
export async function searchLevel(
  build: (level: number) => Promise<Built>,
  limitBytes: number,
  from: number,
  to: number,
): Promise<{ level: number; built: Built } | null> {
  let low = from;
  let high = to;
  let best: { level: number; built: Built } | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const built = await build(mid);
    if (built.bytes.length <= limitBytes) {
      best = { level: mid, built };
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  return best;
}
