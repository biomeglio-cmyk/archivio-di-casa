import { Directory, File, Paths } from 'expo-file-system';
import { PDFDocument } from 'pdf-lib';

import type { ComposeOptions } from '@/components/front-back-composer';
import type { Category, DocumentFile } from '@/db/types';
import { t } from '@/i18n';
import { resolveDocumentFile } from '@/storage/document-files';
import { validate } from '@/pdf/pdf-optimize';
import { formatBytes } from '@/send/bytes';
import { imageSize } from '@/send/images';
import { buildPhotoPdf, jpegsOfPages, type PhotoFace, type PhotoPage } from '@/send/photo-pdf';
import { loadJpeg } from '@/send/photo-source';
import { effectivePrintFormat, printedSizeMm, type PrintFormat } from '@/send/physical-size';
import { reducePdf, ReduceCancelled, type PdfQuality, type ReduceProgress, type ReduceResult } from '@/send/reduce-pdf';

// From the documents and the options of the "Invia" sheet to ready-to-share files in the cache.
// The originals in documents/ are only read, never changed.

export type SendFormat = 'pdf' | 'jpeg';

export type SendOptions = {
  format: SendFormat;
  together: boolean; // IDs and cards with 2 photos: front and back on one PDF page / in one JPEG
  limitBytes: number | null; // null = "Originale"
  // The limit can't be reached and the user chose "Invia a 750 KB": the smallest file goes.
  // Without it nothing over the limit is ever prepared to be sent.
  allowOverLimit?: boolean;
  // A reduction to a limit: image by image, and it can be stopped
  signal?: AbortSignal;
  onProgress?: (progress: ReduceProgress) => void;
};

// What happened to an imported PDF: sent as it is ("Originale" or the smallest is the original),
// already under the limit (the original, untouched), or with lighter images (text unchanged)
export type PdfOutcome = 'original' | 'underLimit' | 'reduced';

// Why a limit can't be reached: an imported PDF with the text intact, a PDF with nothing to make
// lighter, a PDF that can't be opened (protected or damaged), scans and photos
export type UnreachableReason = 'text' | 'nothingToSave' | 'notReducible' | 'photos';

export type SendDocument = {
  title: string;
  category: Pick<Category, 'builtinKey'>;
  files: DocumentFile[];
  printFormat?: PrintFormat | null; // "Formato" chosen for it; null / absent = automatic
};

export type PreparedFile = { uri: string; name: string; bytes: number };

export type PreparedSend = {
  files: PreparedFile[];
  pages: number | null; // PDF pages (null for JPEG or an imported PDF we don't open)
  bytes: number; // total, of the files that will actually be sent
  quality: PdfQuality; // the engine's: identica, alta, buona, ridotta
  warnings: string[];
  pdf?: { outcome: PdfOutcome; originalBytes: number };
  minBytes?: number; // the smallest this document can get (with a limit)
  // Over the limit even at the smallest: no files, the sheet asks before anything goes
  unreachable?: { minBytes: number; reason: UnreachableReason };
};

function unreachable(minBytes: number, reason: UnreachableReason): PreparedSend {
  return { files: [], pages: null, bytes: 0, quality: 'original', warnings: [], minBytes, unreachable: { minBytes, reason } };
}

export { ReduceCancelled };

// Draws two faces into one JPEG (the off-screen FrontBackComposer of the sheet)
export type Composer = (options: ComposeOptions) => Promise<{ uri: string; width: number }>;

const OUTPUT_FOLDER = 'invio';

type Face = { uri: string; side: 'front' | 'back'; aspect: number };

async function facesOf(doc: SendDocument): Promise<Face[]> {
  // listDocumentFiles already gives the photos in page order (front, back, page 3…)
  const images = doc.files.filter((f) => f.kind === 'image');
  const faces: Face[] = [];
  for (const [index, file] of images.entries()) {
    const uri = resolveDocumentFile(file.path).uri;
    const size = await imageSize(uri);
    faces.push({ uri, side: index === 1 ? 'back' : 'front', aspect: size.width / size.height });
  }
  return faces;
}

// Same rule as usesFrontBack (utils/page-labels): an ID or a card with exactly two photos. `format`
// is the decision for this document (effectivePrintFormat: the user's choice, else the automatic
// rule), so two A4 pages in Documenti never share a page and are never called front and back.
function isFrontBack(format: PrintFormat, faces: Face[]): boolean {
  return format === 'card' && faces.length === 2;
}

// Each preparation writes into a folder of its own, Paths.cache/invio/<n>/ (the readable names
// stay): a run replaced by another option or by Interrompi can never overwrite the file the sheet
// now offers. Starting a run removes the folders of the earlier ones (their files are no longer
// offered), so copies of documents don't pile up in the cache.
let runs = 0;
function runFolder(): Directory {
  const root = new Directory(Paths.cache, OUTPUT_FOLDER);
  if (!root.exists) root.create({ intermediates: true, idempotent: true });
  const name = `${Date.now().toString(36)}-${++runs}`;
  try {
    for (const entry of root.list()) if (entry instanceof Directory) entry.delete();
  } catch {
    // the cache is cleared by the system anyway
  }
  const folder = new Directory(root, name);
  folder.create({ intermediates: true, idempotent: true });
  return folder;
}

// A file that would be offered but is missing, empty or not what was made: never sent
export class UnsafeOutput extends Error {
  constructor(detail: string) {
    super(`output not valid: ${detail}`);
    this.name = 'UnsafeOutput';
  }
}

// The file as it is on disk: it must exist and not be empty (and have `expected` bytes)
function checkedSize(uri: string, expected?: number): number {
  const file = new File(uri);
  const size = file.exists ? (file.size ?? 0) : 0;
  if (size <= 0 || (expected !== undefined && size !== expected)) {
    throw new UnsafeOutput(`${file.name}: ${size} bytes on disk${expected !== undefined ? ` of ${expected}` : ''}`);
  }
  return size;
}

// Where one preparation puts its files: copy, write and write a PDF, each checked on disk. Nothing
// is written any more once the run was stopped (another option, Interrompi, the sheet closed).
type Output = {
  copy: (uri: string, name: string) => Promise<PreparedFile>;
  write: (bytes: Uint8Array, name: string) => Promise<PreparedFile>;
  pdf: (bytes: Uint8Array, name: string, pages: number) => Promise<PreparedFile>;
};

function outputOf(signal: AbortSignal | undefined): Output {
  const folder = runFolder();
  const target = (name: string) => {
    if (signal?.aborted) throw new ReduceCancelled();
    const file = new File(folder, name);
    if (file.exists) file.delete();
    return file;
  };
  // write() is asynchronous: the size is read only once it has finished (before: "0 B")
  const write = async (bytes: Uint8Array, name: string): Promise<PreparedFile> => {
    const file = target(name);
    await file.write(bytes);
    return { uri: file.uri, name, bytes: checkedSize(file.uri, bytes.length) };
  };
  return {
    copy: async (uri, name) => {
      const file = target(name);
      await new File(uri).copy(file);
      return { uri: file.uri, name, bytes: checkedSize(file.uri, fileBytes(uri)) };
    },
    write,
    // A PDF about to be offered: read back from disk, it must open with its pages
    pdf: async (bytes, name, pages) => {
      const file = await write(bytes, name);
      const back = await new File(file.uri).bytes();
      if (back.length !== bytes.length || !(await validate(back, pages))) throw new UnsafeOutput(`${name} does not open with ${pages} pages`);
      return file;
    },
  };
}

function fileBytes(uri: string): number {
  return new File(uri).size ?? 0;
}

const atMinimum = (bytes: number, limit: number) => t('sendCompression.atMinimum', { size: formatBytes(bytes), limit: formatBytes(limit) });

// A result of the engine for the sheet: the bytes to send (null = the source as it is) with their
// quality and notices, or the "non raggiungibile" state
type Applied =
  | { kind: 'blocked'; prepared: PreparedSend }
  | { kind: 'ready'; bytes: Uint8Array | null; quality: PdfQuality; warnings: string[]; minBytes: number };

function apply(result: ReduceResult, limit: number, sourceSize: number, reason: UnreachableReason, allowOverLimit: boolean): Applied {
  if (result.kind === 'unsafe') {
    if (!allowOverLimit) return { kind: 'blocked', prepared: unreachable(sourceSize, 'notReducible') };
    return { kind: 'ready', bytes: null, quality: 'original', warnings: [atMinimum(sourceSize, limit)], minBytes: sourceSize };
  }
  if (result.kind === 'unreachable') {
    return { kind: 'blocked', prepared: unreachable(result.minBytes, result.nothingToSave && reason === 'text' ? 'nothingToSave' : reason) };
  }
  const warnings = [
    ...(result.fits ? [] : [atMinimum(result.size, limit)]),
    ...(result.scanPpi !== null ? [t('sendCompression.scanPpi', { ppi: Math.round(result.scanPpi) })] : []),
  ];
  return { kind: 'ready', bytes: result.bytes, quality: result.quality, warnings, minBytes: result.minBytes };
}

async function reduce(source: Uint8Array, key: string, limit: number, options: SendOptions, reason: UnreachableReason): Promise<Applied> {
  let result: ReduceResult;
  try {
    result = await reducePdf(source, key, limit, {
      signal: options.signal,
      onProgress: options.onProgress,
      allowOverLimit: Boolean(options.allowOverLimit),
    });
  } catch (error) {
    if (error instanceof ReduceCancelled) throw error;
    // Protected or damaged: only the source exists
    console.warn(`[send] PDF not made lighter: ${String(error)}`);
    result = { kind: 'unsafe' };
  }
  return apply(result, limit, source.length, reason, Boolean(options.allowOverLimit));
}

// ---- Scans and photos: one PDF at full quality, then the engine ----

type Doc = { faces: Face[]; format: PrintFormat };

// The pages: only the front and back of an ID or a card share a page (when chosen); any other
// scan keeps one page per photo. The stored JPEGs go in as they are.
async function photoPages(docs: Doc[], together: boolean): Promise<PhotoPage[]> {
  const pages: PhotoPage[] = [];
  for (const doc of docs) {
    const shared = together && isFrontBack(doc.format, doc.faces);
    const faces: PhotoFace[] = [];
    for (const face of doc.faces) {
      const loaded = await loadJpeg(face.uri);
      const printed = printedSizeMm(doc.format, loaded.width / loaded.height, shared);
      faces.push({ jpeg: loaded.jpeg, widthMm: printed.width, heightMm: printed.height });
    }
    if (shared) pages.push({ faces });
    else faces.forEach((face) => pages.push({ faces: [face] }));
  }
  return pages;
}

// ---- Entry point ----

export async function prepareSend(
  docs: SendDocument[],
  options: SendOptions,
  baseName: string,
  composer: Composer | null,
): Promise<PreparedSend> {
  const importedPdf = docs.length === 1 ? docs[0].files.find((f) => f.kind === 'pdf') : undefined;
  const out = outputOf(options.signal);
  if (importedPdf) return prepareImportedPdf(importedPdf, options, baseName, out);

  const prepared = await Promise.all(
    docs.map(async (doc) => {
      const faces = await facesOf(doc);
      // Card or page: the document's choice, else the automatic rule (one decision per document)
      return { faces, format: effectivePrintFormat(doc.category, faces.map((face) => face.aspect), doc.printFormat ?? null) };
    }),
  );
  const withFaces = prepared.filter((d) => d.faces.length > 0);
  if (withFaces.length === 0) throw new Error(t('sendPrepare.noPhotos'));

  // Several documents always become one PDF, each document on its own page
  const format: SendFormat = docs.length > 1 ? 'pdf' : options.format;
  const together = docs.length > 1 ? true : options.together;
  const limit = options.limitBytes;
  const key = `photos:${format}:${together}:${withFaces.flatMap((d) => d.faces.map((f) => f.uri)).join('|')}`;

  if (format === 'pdf') {
    const pages = await photoPages(withFaces, together);
    const source = await buildPhotoPdf(pages);
    const name = `${baseName}.pdf`;
    if (limit === null) return single(await out.pdf(source, name, pages.length), pages.length, 'original', []);
    const applied = await reduce(source, key, limit, options, 'photos');
    if (applied.kind === 'blocked') return applied.prepared;
    let file: PreparedFile;
    try {
      file = await out.pdf(applied.bytes ?? source, name, pages.length);
    } catch (error) {
      if (!(error instanceof UnsafeOutput)) throw error;
      console.warn(`[send] ${error.message}`);
      return unreachable(source.length, 'notReducible');
    }
    return { ...single(file, pages.length, applied.quality, applied.warnings), minBytes: applied.minBytes };
  }

  // "Foto": the photos as JPEG files. The front and back of an ID or a card can be one image.
  const { faces, format: printFormat } = withFaces[0];
  const combine = together && isFrontBack(printFormat, faces);
  if (combine && !composer) throw new Error(t('sendPrepare.cannotCombine'));
  const combined = combine ? await composer!({ width: undefined, quality: 0.92 }) : null;
  const uris = combined ? [combined.uri] : faces.map((f) => f.uri);

  // One file: just the name. An ID or a card: -fronte / -retro. Anything else: -pagina-1, -pagina-2…
  const names =
    uris.length === 1
      ? [`${baseName}.jpg`]
      : isFrontBack(printFormat, faces)
        ? [`${baseName}-${t('sendPrepare.fileFront')}.jpg`, `${baseName}-${t('sendPrepare.fileBack')}.jpg`]
        : uris.map((_, index) => `${baseName}-${t('sendPrepare.filePage', { number: index + 1 })}.jpg`);

  if (limit === null) {
    const files: PreparedFile[] = [];
    for (const [index, uri] of uris.entries()) files.push(await out.copy(uri, names[index])); // as they are
    return { files, pages: null, bytes: files.reduce((sum, f) => sum + f.bytes, 0), quality: 'original', warnings: [] };
  }

  // The same engine: each photo on its own page at its printed size, then the JPEGs taken back
  const pages: PhotoPage[] = [];
  for (const uri of uris) {
    const loaded = await loadJpeg(uri);
    const aspect = loaded.width / loaded.height;
    // Front and back in one image: as wide as ONE card (its ppi is the ppi of a face), not fitted
    // as a whole into a card box
    const width = combined ? printedSizeMm(printFormat, faces[0].aspect, false).width : printedSizeMm(printFormat, aspect, false).width;
    pages.push({ faces: [{ jpeg: loaded.jpeg, widthMm: width, heightMm: width / aspect }] });
  }
  const source = await buildPhotoPdf(pages);
  const applied = await reduce(source, `${key}:${combine}`, limit, options, 'photos');
  if (applied.kind === 'blocked') return applied.prepared;
  const jpegs = await jpegsOfPages(applied.bytes ?? source);
  const files: PreparedFile[] = [];
  try {
    for (const [index, jpeg] of jpegs.entries()) files.push(await out.write(jpeg, names[index]));
  } catch (error) {
    if (!(error instanceof UnsafeOutput)) throw error;
    console.warn(`[send] ${error.message}`);
    return unreachable(source.length, 'notReducible');
  }
  return {
    files,
    pages: null,
    bytes: files.reduce((sum, f) => sum + f.bytes, 0),
    quality: applied.quality,
    warnings: applied.warnings,
    minBytes: applied.minBytes,
  };
}

// ---- Imported PDF ----

async function prepareImportedPdf(file: DocumentFile, options: SendOptions, baseName: string, out: Output): Promise<PreparedSend> {
  const source = resolveDocumentFile(file.path).uri;
  const name = `${baseName}.pdf`;
  const originalBytes = fileBytes(source);
  const original = async (outcome: PdfOutcome, extra: Partial<PreparedSend> = {}): Promise<PreparedSend> => {
    const output = await out.copy(source, name);
    return { files: [output], pages: file.pageCount, bytes: output.bytes, quality: 'original', warnings: [], pdf: { outcome, originalBytes }, ...extra };
  };

  const limit = options.limitBytes;
  if (limit === null) return original('original');
  // Already under the limit: the original, never recompressed
  if (originalBytes <= limit) return original('underLimit');

  options.onProgress?.({ phase: 'analyze' });
  const bytes = await new File(source).bytes();
  const applied = await reduce(bytes, `pdf:${source}`, limit, options, 'text');
  if (applied.kind === 'blocked') return applied.prepared;
  const extra = { minBytes: applied.minBytes, warnings: applied.warnings };
  if (!applied.bytes) return original('original', extra);
  // The reduced file, read back from disk, must open with the pages of the original; otherwise
  // the original stays and the sheet says it could not be reduced safely
  let output: PreparedFile;
  try {
    const pages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
    output = await out.pdf(applied.bytes, name, pages);
  } catch (error) {
    if (!(error instanceof UnsafeOutput)) throw error;
    console.warn(`[send] ${error.message}`);
    if (!options.allowOverLimit) return unreachable(originalBytes, 'notReducible');
    return original('original', { minBytes: originalBytes, warnings: [atMinimum(originalBytes, limit)] });
  }
  return { files: [output], pages: file.pageCount, bytes: output.bytes, quality: applied.quality, pdf: { outcome: 'reduced', originalBytes }, ...extra };
}

function single(file: PreparedFile, pages: number, quality: PdfQuality, warnings: string[]): PreparedSend {
  return { files: [file], pages, bytes: file.bytes, quality, warnings };
}
