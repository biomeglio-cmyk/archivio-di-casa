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

// "Peso massimo" of an imported PDF: a port of the PDFLeggero engine (engine.py), on pdf-lib.
// The TEXT STAYS EXACTLY THE SAME: pages are never redrawn; content streams, fonts, vector
// drawings, links, forms, page boxes and rotation are copied byte for byte. Only the images
// inside the PDF are made smaller.
//
//  1. Lossless pass: identical streams kept once (dedupe_streams), unreachable objects dropped,
//     page thumbnails and the XMP (not for PDF/A) removed, object streams on save.
//  2. Analysis: every page content (and every Form XObject it draws, with its CTM) is read to know
//     where each image is drawn: its effective ppi on the page, the pages it is on, how much of a
//     page it covers, and the pages with text (for the scan warning).
//  3. The 16-step LADDER (max ppi, JPEG quality, extra relative scale), binary search for the
//     gentlest step that fits; then grayscale as the last resort; then the leftover room spent on
//     JPEG quality at the chosen geometry.
//  4. MIN_IMAGE_BYTES (tiny images stay), the soft mask resized with its image, CMYK to RGB, and a
//     re-encoded image that is not smaller is never kept.
// Not ported (vector_opt.py): rounding path coordinates and factoring repeated blocks into Form
// XObjects rewrite the content streams (the text must stay byte-identical), merging TrueType
// subsets needs fontTools; recompressing Flate streams would change their bytes too.
//
// Pure pdf-lib: pixels are decoded and encoded by `encode` (the hidden WebView in the app, sharp
// in the node test). Nothing is written here.

// Gentle -> aggressive. [max effective ppi, JPEG quality, extra relative scale]: as in engine.py
export const LADDER: readonly (readonly [number, number, number])[] = [
  [300, 85, 1.0], [220, 80, 1.0], [180, 75, 1.0], [150, 72, 1.0],
  [150, 62, 1.0], [130, 60, 1.0], [110, 58, 1.0], [100, 55, 1.0],
  [100, 52, 0.9], [90, 50, 0.85], [80, 50, 0.8], [72, 48, 0.75],
  [60, 45, 0.7], [50, 40, 0.6], [40, 35, 0.5], [32, 30, 0.4],
];
export const READABLE_SCAN_PPI = 100; // below this, small text in scanned pages may blur
export const MIN_IMAGE_BYTES = 2048; // leave tiny images (icons) alone
export const GOOD_LEVEL = 7; // up to (100 ppi, q55, no extra shrink): still looks good
const MAX_PPI = Math.max(...LADDER.map(([ppi]) => ppi)); // highest ppi any ladder step keeps
const MAX_PIXELS = 40_000_000; // larger images are left as they are (memory)
const LAST = LADDER.length - 1;

export type EncodeInput = {
  // The image as it is in the PDF (a JPEG, decoded by the encoder) or its RGB pixels (3 bytes
  // each) already at the output size
  source: { kind: 'jpeg' | 'rgb'; data: Uint8Array; width: number; height: number };
  outWidth: number;
  outHeight: number;
  quality: number; // JPEG quality, 0–1
  gray: boolean; // drop the colour
  output: 'jpeg' | 'gray'; // a JPEG, or raw 8-bit grey pixels (soft masks)
};
export type Encode = (input: EncodeInput) => Promise<Uint8Array>;

export type ImageInfo = {
  ref: PDFRef;
  stream: PDFRawStream;
  width: number;
  height: number;
  rawBytes: number;
  maxDisplayPt: number; // largest displayed side, in points (the side matching the long side)
  pageCoverage: number; // max fraction of a page it covers
  pages: Set<number>;
};

// Effective ppi of an image on the page (Infinity if it is never drawn)
export const ppiOf = (info: ImageInfo) =>
  info.maxDisplayPt <= 0 ? Infinity : Math.max(info.width, info.height) / (info.maxDisplayPt / 72);

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

// m @ n, as pikepdf's Matrix (row vectors): the new matrix applied before the current one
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

const name = (value: string) => PDFName.of(value);
const numberOf = (value: PDFObject | undefined) => (value instanceof PDFNumber ? value.asNumber() : 0);
const isImage = (dict: PDFDict) => dict.lookup(name('Subtype')) === name('Image');

function decodeSafely(stream: PDFRawStream): Uint8Array | null {
  try {
    return decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Pages

type PageInfo = { node: PDFDict; resources?: PDFDict; area: number };

function pagesOf(doc: PDFDocument): PageInfo[] {
  const out: PageInfo[] = [];
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict, resources: PDFDict | undefined, mediaBox: PDFArray | undefined, depth: number) => {
    if (seen.has(node) || depth > 64) return;
    seen.add(node);
    const ownResources = node.lookupMaybe(name('Resources'), PDFDict) ?? resources;
    const ownBox = node.lookupMaybe(name('MediaBox'), PDFArray) ?? mediaBox;
    const kids = node.lookupMaybe(name('Kids'), PDFArray);
    if (kids) {
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.lookup(i);
        if (kid instanceof PDFDict) walk(kid, ownResources, ownBox, depth + 1);
      }
      return;
    }
    let area = 0;
    if (ownBox && ownBox.size() >= 4) {
      const box = [0, 1, 2, 3].map((i) => numberOf(ownBox.lookup(i)));
      area = Math.abs(box[2] - box[0]) * Math.abs(box[3] - box[1]);
    }
    out.push({ node, resources: ownResources, area });
  };
  const root = doc.catalog.lookupMaybe(name('Pages'), PDFDict);
  if (root) walk(root, undefined, undefined, 0);
  return out;
}

function pageContent(page: PDFDict): Uint8Array {
  const contents = page.lookup(name('Contents'));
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
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
    joined[offset++] = 0x0a;
  }
  return joined;
}

// ---------------------------------------------------------------------------------------------
// Lossless pass

// Identical streams (same dictionary without Length, same data) point at a single copy
export function dedupeStreams(doc: PDFDocument): number {
  const context = doc.context;
  const canon = new Map<string, { ref: PDFRef; stream: PDFRawStream }[]>();
  const remap = new Map<string, PDFRef>();
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const entries = object.dict
      .entries()
      .filter(([key]) => key !== name('Length'))
      .map(([key, value]) => `${key.toString()} ${value.toString()}`)
      .sort()
      .join('|');
    const key = `${entries}#${object.contents.length}#${hashBytes(object.contents)}`;
    const same = canon.get(key) ?? [];
    const match = same.find((candidate) => equalBytes(candidate.stream.contents, object.contents));
    if (match) remap.set(ref.tag, match.ref);
    else {
      same.push({ ref, stream: object });
      canon.set(key, same);
    }
  }
  if (remap.size === 0) return 0;
  const fix = (container: PDFDict | PDFArray) => {
    if (container instanceof PDFDict) {
      for (const [key, value] of container.entries()) {
        if (value instanceof PDFRef) {
          const target = remap.get(value.tag);
          if (target) container.set(key, target);
        } else if (value instanceof PDFDict || value instanceof PDFArray) fix(value);
      }
    } else {
      for (let i = 0; i < container.size(); i++) {
        const value = container.get(i);
        if (value instanceof PDFRef) {
          const target = remap.get(value.tag);
          if (target) container.set(i, target);
        } else if (value instanceof PDFDict || value instanceof PDFArray) fix(value);
      }
    }
  };
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict || object instanceof PDFArray) fix(object);
    else if (object instanceof PDFStream) fix(object.dict);
  }
  const trailer = context.trailerInfo;
  for (const key of ['Root', 'Info'] as const) {
    const value = trailer[key];
    if (value instanceof PDFRef && remap.has(value.tag)) trailer[key] = remap.get(value.tag);
  }
  return remap.size;
}

function hashBytes(data: Uint8Array): number {
  // FNV-1a on up to 64 KB spread over the data: a cheap key, equality is checked byte by byte
  let hash = 0x811c9dc5;
  const step = Math.max(1, Math.floor(data.length / 65536));
  for (let i = 0; i < data.length; i += step) {
    hash ^= data[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Objects no longer reachable from the trailer (old revisions, duplicates…) are not saved
function dropUnused(doc: PDFDocument): void {
  const context = doc.context;
  const reached = new Set<string>();
  const stack: PDFObject[] = [];
  const trailer = context.trailerInfo;
  for (const root of [trailer.Root, trailer.Info, trailer.Encrypt, trailer.ID]) if (root) stack.push(root as PDFObject);
  while (stack.length > 0) {
    const object = stack.pop()!;
    if (object instanceof PDFRef) {
      if (reached.has(object.tag)) continue;
      reached.add(object.tag);
      const target = context.lookup(object);
      if (target) stack.push(target);
    } else if (object instanceof PDFDict) {
      for (const [, value] of object.entries()) stack.push(value);
    } else if (object instanceof PDFArray) {
      for (let i = 0; i < object.size(); i++) stack.push(object.get(i));
    } else if (object instanceof PDFStream) {
      stack.push(object.dict);
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!reached.has(ref.tag)) context.delete(ref);
  }
}

// Page thumbnails and the XMP of the document (not for PDF/A, whose rules need it)
function stripExtras(doc: PDFDocument): void {
  if (!doc.catalog.has(name('OutputIntents'))) doc.catalog.delete(name('Metadata'));
  for (const page of pagesOf(doc)) page.node.delete(name('Thumb'));
}

const save = (doc: PDFDocument) => doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });

export async function lossless(source: Uint8Array): Promise<Uint8Array> {
  // Throws on an encrypted PDF (ignoreEncryption: false): it goes as it is
  const doc = await PDFDocument.load(source, { updateMetadata: false });
  stripExtras(doc);
  dedupeStreams(doc);
  dropUnused(doc);
  return save(doc);
}

// ---------------------------------------------------------------------------------------------
// Analysis

export type Analysis = { doc: PDFDocument; pages: number; infos: ImageInfo[]; textPages: Set<number> };

export async function analyse(bytes: Uint8Array): Promise<Analysis> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = doc.context;
  const found = new Map<string, ImageInfo>();
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || !isImage(object.dict)) continue;
    if (object.dict.lookup(name('ImageMask')) === PDFBool.True) continue;
    found.set(ref.tag, {
      ref,
      stream: object,
      width: numberOf(object.dict.lookup(name('Width'))),
      height: numberOf(object.dict.lookup(name('Height'))),
      rawBytes: object.contents.length,
      maxDisplayPt: 0,
      pageCoverage: 0,
      pages: new Set(),
    });
  }

  const textPages = new Set<number>();
  let budget = 20_000; // Form XObjects drawn, at most (a PDF built to loop can't hang the app)
  const walk = (content: Uint8Array, resources: PDFDict | undefined, ctm: Matrix, pageNo: number, pageArea: number, depth: number) => {
    if (depth > 8 || !resources) return;
    const xobjects = resources.lookupMaybe(name('XObject'), PDFDict);
    const stack: Matrix[] = [];
    let m = ctm;
    scanOperators(content, (operator, operands) => {
      if (operator === 'Tj' || operator === 'TJ' || operator === "'" || operator === '"') textPages.add(pageNo);
      else if (operator === 'q') stack.push(m);
      else if (operator === 'Q') m = stack.pop() ?? ctm;
      else if (operator === 'cm' && operands.length >= 6) {
        const n = operands.slice(-6).map(Number) as Matrix;
        if (n.every(Number.isFinite)) m = multiply(n, m);
      } else if (operator === 'Do' && xobjects) {
        const xname = operands[operands.length - 1];
        if (typeof xname !== 'string' || !xname.startsWith('/')) return;
        const value = xobjects.get(name(xname.slice(1)));
        const ref = value instanceof PDFRef ? value : undefined;
        const object = ref ? context.lookup(ref) : value;
        if (!(object instanceof PDFStream)) return;
        const subtype = object.dict.lookup(name('Subtype'));
        if (subtype === name('Image')) {
          const info = ref ? found.get(ref.tag) : undefined;
          if (!info) return;
          // displayed size of the unit square under m
          const w = Math.hypot(m[0], m[1]);
          const h = Math.hypot(m[2], m[3]);
          info.pages.add(pageNo);
          info.maxDisplayPt = Math.max(info.maxDisplayPt, info.width >= info.height ? w : h);
          if (pageArea > 0) info.pageCoverage = Math.max(info.pageCoverage, Math.min(1, (w * h) / pageArea));
        } else if (subtype === name('Form') && object instanceof PDFRawStream && budget-- > 0) {
          const matrix = object.dict.lookupMaybe(name('Matrix'), PDFArray);
          const fm: Matrix =
            matrix && matrix.size() === 6 ? ([0, 1, 2, 3, 4, 5].map((i) => numberOf(matrix.lookup(i))) as Matrix) : IDENTITY;
          const decoded = decodeSafely(object);
          if (decoded) {
            walk(decoded, object.dict.lookupMaybe(name('Resources'), PDFDict) ?? resources, multiply(fm, m), pageNo, pageArea, depth + 1);
          }
        }
      }
    });
  };
  const pages = pagesOf(doc);
  pages.forEach((page, index) => walk(pageContent(page.node), page.resources, IDENTITY, index + 1, page.area, 0));
  return { doc, pages: pages.length, infos: [...found.values()], textPages };
}

// ---------------------------------------------------------------------------------------------
// Decoding (what engine.py's _load_pil accepts: 8 bits, no Decode array, RGB / grey / CMYK, or
// ICCBased with 1, 3 or 4 colours; JPEG decoded by the encoder, Flate here)

type Colours = 1 | 3 | 4;

function coloursOf(doc: PDFDocument, value: PDFObject | undefined): Colours | null {
  const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value;
  if (resolved === name('DeviceRGB')) return 3;
  if (resolved === name('DeviceGray')) return 1;
  if (resolved === name('DeviceCMYK')) return 4;
  if (resolved instanceof PDFArray && resolved.size() >= 2 && resolved.lookup(0) === name('ICCBased')) {
    const profile = resolved.lookup(1);
    const n = profile instanceof PDFStream ? numberOf(profile.dict.lookup(name('N'))) || 3 : 0;
    return n === 1 || n === 3 || n === 4 ? n : null;
  }
  return null;
}

type Decodable = { kind: 'jpeg' | 'flate'; colours: Colours; predictor: boolean };

function decodable(doc: PDFDocument, stream: PDFRawStream): Decodable | null {
  const dict = stream.dict;
  if ((numberOf(dict.lookup(name('BitsPerComponent'))) || 8) !== 8) return null;
  if (dict.has(name('Decode'))) return null;
  if (dict.lookup(name('Mask')) instanceof PDFArray) return null; // colour key: lossy JPEG would break it
  const colours = coloursOf(doc, dict.lookup(name('ColorSpace')));
  if (!colours) return null;
  let filter = dict.lookup(name('Filter'));
  if (filter instanceof PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : undefined;
  let parms = dict.lookup(name('DecodeParms'));
  if (parms instanceof PDFArray) parms = parms.size() === 1 ? parms.lookup(0) : undefined;
  if (filter === name('DCTDecode')) {
    // A JPEG with an EXIF turn: the WebView would draw it turned, PDF viewers ignore EXIF
    const info = jpegInfo(stream.contents);
    if (info && info.orientation > 1) return null;
    return { kind: 'jpeg', colours, predictor: false };
  }
  if (filter === name('FlateDecode')) {
    let predictor = false;
    if (parms instanceof PDFDict) {
      const value = numberOf(parms.lookup(name('Predictor'))) || 1;
      if (value >= 10) {
        const columns = numberOf(parms.lookup(name('Columns'))) || 1;
        const pcolours = numberOf(parms.lookup(name('Colors'))) || 1;
        if (columns !== numberOf(dict.lookup(name('Width'))) || pcolours !== colours) return null;
        predictor = true;
      } else if (value !== 1) return null; // TIFF predictor
    }
    return { kind: 'flate', colours, predictor };
  }
  return null;
}

// RGB pixels of a Flate image (grey and CMYK converted), scaled to the output size (average of
// each block); grey ones as 1 byte per pixel when `grey` (soft masks)
export function flatePixels(stream: PDFRawStream, width: number, height: number, colours: Colours, predictor: boolean, outWidth: number, outHeight: number, grey = false): Uint8Array {
  const raw = decodePDFRawStream(stream).decode();
  const rowBytes = width * colours;
  const data = predictor ? unpredict(raw, rowBytes, colours, height) : raw;
  if (data.length < rowBytes * height) throw new Error('image data too short');
  const channels = grey ? 1 : 3;
  const out = new Uint8Array(outWidth * outHeight * channels);
  const sums = new Float64Array(outWidth * channels);
  const counts = new Float64Array(outWidth);
  const pixel = [0, 0, 0];
  let y = 0;
  for (let oy = 0; oy < outHeight; oy++) {
    const yEnd = Math.max(y + 1, Math.round(((oy + 1) * height) / outHeight));
    sums.fill(0);
    counts.fill(0);
    for (; y < yEnd && y < height; y++) {
      const start = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const at = start + x * colours;
        if (colours === 3) {
          pixel[0] = data[at];
          pixel[1] = data[at + 1];
          pixel[2] = data[at + 2];
        } else if (colours === 1) {
          pixel[0] = pixel[1] = pixel[2] = data[at];
        } else {
          // CMYK to RGB (no colour profile in the app: the plain conversion)
          const k = 255 - data[at + 3];
          pixel[0] = ((255 - data[at]) * k) / 255;
          pixel[1] = ((255 - data[at + 1]) * k) / 255;
          pixel[2] = ((255 - data[at + 2]) * k) / 255;
        }
        const ox = Math.min(outWidth - 1, Math.floor((x * outWidth) / width));
        if (grey) sums[ox] += colours === 1 ? pixel[0] : 0.299 * pixel[0] + 0.587 * pixel[1] + 0.114 * pixel[2];
        else {
          sums[ox * 3] += pixel[0];
          sums[ox * 3 + 1] += pixel[1];
          sums[ox * 3 + 2] += pixel[2];
        }
        counts[ox]++;
      }
    }
    for (let ox = 0; ox < outWidth; ox++) {
      const count = counts[ox] || 1;
      for (let c = 0; c < channels; c++) out[(oy * outWidth + ox) * channels + c] = Math.round(sums[ox * channels + c] / count);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Content streams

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

// Size and EXIF orientation of a JPEG (null if it is not one). A photo turned by EXIF is
// re-encoded upright before going into a PDF: PDF viewers ignore EXIF.
export function jpegInfo(data: Uint8Array): { width: number; height: number; orientation: number } | null {
  if (data[0] !== 0xff || data[1] !== 0xd8) return null;
  let orientation = 1;
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = data[i + 1];
    const length = (data[i + 2] << 8) | data[i + 3];
    if (marker === 0xe1 && data[i + 4] === 0x45 && data[i + 5] === 0x78 && data[i + 6] === 0x69 && data[i + 7] === 0x66) {
      orientation = exifOrientation(data, i + 10) ?? orientation;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = (data[i + 5] << 8) | data[i + 6];
      const width = (data[i + 7] << 8) | data[i + 8];
      return { width, height, orientation };
    }
    i += 2 + length;
  }
  return null;
}

function exifOrientation(data: Uint8Array, tiff: number): number | null {
  const little = data[tiff] === 0x49;
  const u16 = (at: number) => (little ? data[at] | (data[at + 1] << 8) : (data[at] << 8) | data[at + 1]);
  const u32 = (at: number) => (little ? u16(at) | (u16(at + 2) << 16) : (u16(at) << 16) | u16(at + 2));
  const ifd = tiff + u32(tiff + 4);
  const entries = u16(ifd);
  for (let k = 0; k < entries; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 10 > data.length) return null;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return null;
}

// Number of colour components of a JPEG (from its SOF marker), 0 if not found
export function jpegComponents(data: Uint8Array): number {
  let i = 2;
  while (i + 9 < data.length) {
    if (data[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = data[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return data[i + 9];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    i += 2 + ((data[i + 2] << 8) | data[i + 3]);
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------
// One candidate at one step (engine.py build)

export type Step = { ppi: number; quality: number; rel: number; gray: boolean };

// One candidate: its bytes and the pixel width of each image made lighter (by ref tag)
// `degraded`: an image could only be encoded smaller than the step wanted
export type Built = { bytes: Uint8Array; widths: Map<string, number>; degraded: boolean };

type Eligible = { info: ImageInfo; how: Decodable };

export function eligibleImages(analysis: Analysis): Eligible[] {
  const out: Eligible[] = [];
  for (const info of analysis.infos) {
    if (info.rawBytes < MIN_IMAGE_BYTES || info.pages.size === 0) continue;
    if (!info.width || !info.height || info.width * info.height > MAX_PIXELS) continue;
    const how = decodable(analysis.doc, info.stream);
    if (how) out.push({ info, how });
  }
  return out;
}

// Output size of an image at a step: first capped at MAX_PPI (the engine's cached copy), then the
// step's ppi, then its relative scale (never under 64 px on the long side)
export function outputSize(info: ImageInfo, step: Pick<Step, 'ppi' | 'rel'>): { width: number; height: number } {
  const ppi = ppiOf(info);
  let width = info.width;
  let height = info.height;
  if (Number.isFinite(ppi) && ppi > MAX_PPI) {
    const s = MAX_PPI / ppi;
    width = Math.max(1, Math.round(info.width * s));
    height = Math.max(1, Math.round(info.height * s));
  }
  const current = Number.isFinite(ppi) ? (ppi * width) / info.width : Infinity;
  let scale = 1;
  if (Number.isFinite(current) && current > step.ppi) scale = step.ppi / current;
  if (step.rel < 1 && Math.max(width, height) * scale * step.rel >= 64) scale *= step.rel;
  if (scale < 1) {
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }
  return { width, height };
}

export async function build(
  analysis: Analysis,
  images: Eligible[],
  step: Step,
  encode: Encode,
  options: { onImage?: (index: number, count: number) => void; check?: () => void } = {},
): Promise<Built> {
  const { doc } = analysis;
  const widths = new Map<string, number>(); // pixel width of each image made lighter
  let degraded = false;
  const context = doc.context;
  const touched = new Map<string, { ref: PDFRef; original: PDFObject }>();
  const assign = (ref: PDFRef, object: PDFRawStream) => {
    if (!touched.has(ref.tag)) touched.set(ref.tag, { ref, original: context.lookup(ref)! });
    context.assign(ref, object);
  };
  try {
    for (const [index, { info, how }] of images.entries()) {
      options.check?.();
      options.onImage?.(index + 1, images.length);
      let out = outputSize(info, step);
      const stream = info.stream;
      // An image that can't be encoded at this size (memory of the WebView, time limit) is tried
      // at half the size, twice: kept as it is, a heavy image would make this step look far too
      // big and send the search down the ladder
      let jpeg: Uint8Array | null = null;
      for (let attempt = 0; attempt < 3 && !jpeg; attempt++) {
        try {
          jpeg = await encode({
            source:
              how.kind === 'jpeg'
                ? { kind: 'jpeg', data: stream.contents, width: info.width, height: info.height }
                : { kind: 'rgb', data: flatePixels(stream, info.width, info.height, how.colours, how.predictor, out.width, out.height), width: out.width, height: out.height },
            outWidth: out.width,
            outHeight: out.height,
            quality: step.quality / 100,
            gray: step.gray,
            output: 'jpeg',
          });
        } catch (error) {
          if (error instanceof Error && error.name === 'ReduceCancelled') throw error;
          console.warn(`[pdf] image ${info.ref} (${info.width}×${info.height}) not encoded at ${out.width}×${out.height}: ${String(error)}`);
          out = { width: Math.max(1, Math.round(out.width / 2)), height: Math.max(1, Math.round(out.height / 2)) };
        }
      }
      if (!jpeg) continue; // this image stays as it is
      if (out.width < outputSize(info, step).width) degraded = true;
      const components = jpegComponents(jpeg);
      // Never a re-encoded image that is not smaller
      if (jpeg.length >= info.rawBytes || (components !== 1 && components !== 3)) continue;

      // The soft mask follows the new size (or the image stays as it is)
      const resized = out.width !== info.width || out.height !== info.height;
      const maskRef = stream.dict.get(name('SMask'));
      if (resized && maskRef instanceof PDFRef) {
        const mask = await resizedMask(analysis, maskRef, out.width, out.height, encode);
        if (mask === false) continue;
        if (mask) assign(maskRef, mask);
      }

      const dict = stream.dict.clone(context);
      for (const key of ['Filter', 'DecodeParms', 'Decode', 'Length']) dict.delete(name(key));
      dict.set(name('Filter'), name('DCTDecode'));
      dict.set(name('Width'), PDFNumber.of(out.width));
      dict.set(name('Height'), PDFNumber.of(out.height));
      dict.set(name('ColorSpace'), name(components === 1 ? 'DeviceGray' : 'DeviceRGB'));
      dict.set(name('BitsPerComponent'), PDFNumber.of(8));
      assign(info.ref, PDFRawStream.of(dict, jpeg));
      widths.set(info.ref.tag, out.width);
    }
    options.check?.();
    return { bytes: await save(doc), widths, degraded };
  } finally {
    // The next step starts again from the images as they were
    for (const { ref, original } of touched.values()) context.assign(ref, original as PDFRawStream);
  }
}

// The soft mask at the new size, as Flate grey (engine.py _resize_smask); null = already that
// size, false = it can't be resized (the image then stays as it is)
async function resizedMask(analysis: Analysis, ref: PDFRef, width: number, height: number, encode: Encode): Promise<PDFRawStream | null | false> {
  const context = analysis.doc.context;
  const mask = context.lookup(ref);
  if (!(mask instanceof PDFRawStream)) return false;
  const maskWidth = numberOf(mask.dict.lookup(name('Width')));
  const maskHeight = numberOf(mask.dict.lookup(name('Height')));
  if (maskWidth === width && maskHeight === height) return null;
  const how = decodable(analysis.doc, mask);
  if (!how || how.colours !== 1 || !maskWidth || !maskHeight) return false;
  let grey: Uint8Array;
  try {
    grey =
      how.kind === 'flate'
        ? flatePixels(mask, maskWidth, maskHeight, 1, how.predictor, width, height, true)
        : await encode({ source: { kind: 'jpeg', data: mask.contents, width: maskWidth, height: maskHeight }, outWidth: width, outHeight: height, quality: 1, gray: true, output: 'gray' });
  } catch (error) {
    if (error instanceof Error && error.name === 'ReduceCancelled') throw error;
    return false;
  }
  if (grey.length !== width * height) return false;
  const fresh = context.flateStream(grey);
  for (const [key, value] of mask.dict.entries()) {
    if (['Filter', 'DecodeParms', 'Decode', 'Length', 'Width', 'Height'].includes(key.asString().slice(1))) continue;
    fresh.dict.set(key, value);
  }
  fresh.dict.set(name('Width'), PDFNumber.of(width));
  fresh.dict.set(name('Height'), PDFNumber.of(height));
  return fresh;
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

// ---------------------------------------------------------------------------------------------
// To a limit (engine.py compress_to_limit), with the minimum computed first

// What is known of one file, kept between limits: the lossless version, the sizes of the steps
// already built, the smallest version
export type Memo = {
  base?: Uint8Array; // the lossless version, or the original if that is not smaller
  pages?: number;
  sizes: Map<string, number>;
  smallest?: { bytes: Uint8Array; size: number; level: number; gray: boolean; widths: Map<string, number>; degraded: boolean } | null; // null: not safe
};

export const newMemo = (): Memo => ({ sizes: new Map() });

export type OptimizeResult =
  // bytes null = the original as it is; level -1 = only the lossless pass; level ≥ 16 = grayscale
  | { kind: 'file'; bytes: Uint8Array | null; size: number; fits: boolean; minBytes: number; level: number; scanPpi: number | null; ppi: number | null; jpegQuality?: number; degraded?: boolean }
  // Over the limit even at the smallest: nothing is made, the user decides
  | { kind: 'unreachable'; minBytes: number; nothingToSave: boolean }
  // A result did not open again with the same pages: the original stays
  | { kind: 'unsafe' };

export type OptimizeOptions = {
  allowOverLimit: boolean; // the user chose "Invia a…": the smallest goes even over the limit
  allowGray?: boolean; // grayscale as the last resort (default true)
  memo?: Memo;
  check?: () => void; // throws to stop
  onProgress?: (phase: 'minimum' | 'fit', index: number, count: number) => void;
};

export async function optimizeToLimit(source: Uint8Array, limitBytes: number, encode: Encode, options: OptimizeOptions): Promise<OptimizeResult> {
  const memo = options.memo ?? newMemo();
  const allowGray = options.allowGray ?? true;
  const check = () => options.check?.();

  // 1. Lossless pass
  if (!memo.base) {
    const pass = await lossless(source);
    memo.base = pass.length < source.length ? pass : source;
    memo.pages = (await PDFDocument.load(source, { updateMetadata: false })).getPageCount();
  }
  check();
  const base = memo.base;
  const pages = memo.pages!;
  const baseIsOriginal = base === source;
  if (base.length <= limitBytes) {
    if (!baseIsOriginal && !(await validate(base, pages))) return { kind: 'unsafe' };
    return { kind: 'file', bytes: baseIsOriginal ? null : base, size: base.length, fits: true, minBytes: base.length, level: -1, scanPpi: null, ppi: null };
  }

  // 2. The images, from the lossless version
  const analysis = await analyse(base);
  const images = eligibleImages(analysis);
  check();
  const asIs = () => ({ bytes: baseIsOriginal ? null : base, size: base.length });
  if (images.length === 0) {
    if (!options.allowOverLimit) return { kind: 'unreachable', minBytes: base.length, nothingToSave: true };
    return { kind: 'file', ...asIs(), fits: false, minBytes: base.length, level: -1, scanPpi: null, ppi: null };
  }

  const built = new Map<string, Built>(); // this call only
  const keyOf = (level: number, gray: boolean, quality?: number) => `${level}${gray ? 'g' : ''}${quality ? `q${quality}` : ''}`;
  const stepOf = (level: number, gray: boolean, quality?: number): Step => {
    const [ppi, q, rel] = LADDER[level];
    return { ppi, quality: quality ?? q, rel, gray };
  };
  const make = async (level: number, gray: boolean, phase: 'minimum' | 'fit', quality?: number) => {
    const key = keyOf(level, gray, quality);
    let result = built.get(key);
    if (!result) {
      result = await build(analysis, images, stepOf(level, gray, quality), encode, {
        check,
        onImage: (index, count) => options.onProgress?.(phase, index, count),
      });
      built.set(key, result);
      // A build where an image had to be made smaller is not a size to trust for the next limit
      if (!result.degraded) memo.sizes.set(key, result.bytes.length);
    }
    return result;
  };
  const sizeAt = async (level: number, gray: boolean) => memo.sizes.get(keyOf(level, gray)) ?? (await make(level, gray, 'fit')).bytes.length;

  // 3. The smallest: the last step (in grey when allowed), or the lossless version if smaller
  if (memo.smallest === undefined) {
    const { bytes, widths, degraded } = await make(LAST, allowGray, 'minimum');
    memo.smallest = (await validate(bytes, pages)) ? { bytes, size: bytes.length, level: LAST, gray: allowGray, widths, degraded } : null;
    if (!memo.smallest) return { kind: 'unsafe' };
  }
  const smallest = memo.smallest;
  if (!smallest) return { kind: 'unsafe' };
  const minBytes = Math.min(smallest.size, base.length);
  if (minBytes > limitBytes) {
    if (!options.allowOverLimit) return { kind: 'unreachable', minBytes, nothingToSave: false };
    if (base.length <= smallest.size) return { kind: 'file', ...asIs(), fits: false, minBytes, level: -1, scanPpi: null, ppi: null };
    return {
      kind: 'file',
      bytes: smallest.bytes,
      size: smallest.size,
      fits: false,
      minBytes,
      level: smallest.level + (smallest.gray ? LADDER.length : 0),
      scanPpi: scanPpi(analysis, smallest.widths),
      ppi: reachedPpi(images, smallest.widths),
      degraded: smallest.degraded,
    };
  }

  // 4. Binary search for the gentlest step that fits, in colour, then in grey
  const search = async (gray: boolean) => {
    let lo = 0;
    let hi = LAST;
    let best: number | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((await sizeAt(mid, gray)) <= limitBytes) {
        best = mid;
        hi = mid - 1;
      } else lo = mid + 1;
    }
    return best;
  };
  // The search and the refinement; the result is measured again at the end. Sizes remembered from
  // an earlier limit come from a build that the WebView may encode differently now (memory, time
  // limits): a result over the limit makes the search run once more on fresh builds, and is never
  // returned as fitting.
  const pick = async () => {
    let gray = false;
    let best = await search(false);
    if (best === null && allowGray) {
      best = await search(true);
      gray = best !== null;
    }
    if (best === null) return null;

    // 5. Leftover room spent on JPEG quality at the chosen geometry
    let chosen = built.get(keyOf(best, gray)) ?? (await make(best, gray, 'fit'));
    const [, q] = LADDER[best];
    let jpegQuality = q;
    if (chosen.bytes.length < limitBytes * 0.97) {
      for (let q2 = Math.min(q + 20, 90); q2 > q; q2 -= 4) {
        const candidate = await make(best, gray, 'fit', q2);
        if (candidate.bytes.length <= limitBytes) {
          chosen = candidate;
          jpegQuality = q2;
          break;
        }
      }
    }
    return { best, gray, chosen, jpegQuality };
  };
  let picked = await pick();
  if (picked && picked.chosen.bytes.length > limitBytes) {
    memo.sizes.clear();
    built.clear();
    picked = await pick();
  }
  if (!picked || picked.chosen.bytes.length > limitBytes) {
    // Never send over the limit on our own: the sheet asks first
    return { kind: 'unreachable', minBytes, nothingToSave: false };
  }
  const { best, gray, chosen, jpegQuality } = picked;
  if (chosen.bytes.length >= source.length) return { kind: 'file', bytes: null, size: source.length, fits: source.length <= limitBytes, minBytes, level: -1, scanPpi: null, ppi: null };
  if (!(await validate(chosen.bytes, pages))) return { kind: 'unsafe' };
  return {
    kind: 'file',
    bytes: chosen.bytes,
    size: chosen.bytes.length,
    fits: true,
    minBytes,
    level: best + (gray ? LADDER.length : 0),
    scanPpi: scanPpi(analysis, chosen.widths),
    ppi: reachedPpi(images, chosen.widths),
    jpegQuality,
    degraded: chosen.degraded,
  };
}

// The ppi on the page of an image in the file actually made (its width there, or as it was)
const ppiIn = (info: ImageInfo, widths: Map<string, number>) => (ppiOf(info) * (widths.get(info.ref.tag) ?? info.width)) / info.width;

// The lowest ppi on the page of the images, in the file actually made (null if none is drawn)
function reachedPpi(images: Eligible[], widths: Map<string, number>): number | null {
  let lowest = Infinity;
  for (const { info } of images) {
    if (Number.isFinite(ppiOf(info))) lowest = Math.min(lowest, ppiIn(info, widths));
  }
  return Number.isFinite(lowest) ? lowest : null;
}

// Legibility: an image filling most of a page with no real text on it is a scan; its ppi in the
// file actually made (null when there are no such pages)
function scanPpi(analysis: Analysis, widths: Map<string, number>): number | null {
  const scans = analysis.infos.filter(
    (info) => info.pageCoverage > 0.6 && info.pages.size > 0 && ![...info.pages].some((page) => analysis.textPages.has(page)),
  );
  if (scans.length === 0) return null;
  return Math.min(...scans.map((info) => ppiIn(info, widths)));
}

// Engine quality: -1 identical (only lossless), ≤ 4 high, ≤ GOOD_LEVEL good, then reduced (and grey;
// and any file where an image had to be made smaller than its step wanted)
export function qualityOfLevel(level: number, degraded = false): 'original' | 'high' | 'good' | 'reduced' {
  if (level < 0) return 'original';
  if (degraded) return 'reduced';
  if (level >= LADDER.length) return 'reduced';
  if (level <= 4) return 'high';
  if (level <= GOOD_LEVEL) return 'good';
  return 'reduced';
}
