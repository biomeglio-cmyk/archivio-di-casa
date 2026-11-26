import { Directory, File, Paths } from 'expo-file-system';

import type { ComposeOptions } from '@/components/front-back-composer';
import type { Category, DocumentFile } from '@/db/types';
import { t } from '@/i18n';
import { resolveDocumentFile } from '@/storage/document-files';
import { compressToLimit, limitWarnings, type LadderStep, type QualityLabel, type Rendered } from '@/send/compression';
import { formatBytes } from '@/send/bytes';
import { reduceImportedPdf, ReduceCancelled, removeReduced, type PdfQuality, type ReduceProgress } from '@/send/imported-pdf';
import { imageSize, renderImage } from '@/send/images';
import { buildPdf, type PdfFace, type PdfPage } from '@/send/pdf';
import { effectivePpi, printFormatFor, printedSizeMm, type PrintFormat } from '@/send/physical-size';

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
  // An imported PDF made lighter: image by image, and it can be stopped
  signal?: AbortSignal;
  onProgress?: (progress: ReduceProgress) => void;
};

// What happened to an imported PDF: sent as it is ("Originale" or the smallest is the original),
// already under the limit (the original, untouched), or with lighter images (text unchanged)
export type PdfOutcome = 'original' | 'underLimit' | 'reduced';

// Why a limit can't be reached: an imported PDF with the text intact, a PDF with nothing to make
// lighter, a PDF that can't be opened (protected or damaged), photos and scans kept legible
export type UnreachableReason = 'text' | 'nothingToSave' | 'notReducible' | 'legible';

export type SendDocument = {
  title: string;
  category: Pick<Category, 'builtinKey'>;
  files: DocumentFile[];
};

export type PreparedFile = { uri: string; name: string; bytes: number };

export type PreparedSend = {
  files: PreparedFile[];
  pages: number | null; // PDF pages (null for JPEG or an imported PDF we don't open)
  bytes: number; // total, of the files that will actually be sent
  quality: QualityLabel | PdfQuality; // photos: buona / media / bassa; imported PDFs: alta / buona / ridotta
  warnings: string[];
  pdf?: { outcome: PdfOutcome; originalBytes: number };
  minBytes?: number; // the smallest this document can get (imported PDFs, with a limit)
  // Over the limit even at the smallest: no files, the sheet asks before anything goes
  unreachable?: { minBytes: number; reason: UnreachableReason };
};

function unreachable(minBytes: number, reason: UnreachableReason): PreparedSend {
  return { files: [], pages: null, bytes: 0, quality: 'original', warnings: [], minBytes, unreachable: { minBytes, reason } };
}

// A limit for photos and scans: the ladder, never under the legibility floor, never heavier than
// the photos as they are (`asIs` is a cheap guess of that size: only above it is the original
// version built to compare). Over the limit even so: unreachable, unless the user allowed it.
async function toLimit<T>(
  render: (step: LadderStep | null) => Promise<Rendered<T>>,
  limitBytes: number,
  asIs: number,
  allowOverLimit: boolean,
): Promise<{ output: Rendered<T>; quality: QualityLabel | 'original'; warnings: string[] } | { minBytes: number }> {
  const result = await compressToLimit(render, limitBytes);
  let output = result.output;
  let quality: QualityLabel | 'original' = result.qualityLabel;
  let warnings = result.warnings;
  if (!result.fits || output.bytes > asIs) {
    const original = await render(null);
    if (original.bytes <= output.bytes) {
      output = original;
      quality = 'original';
      warnings = [];
    }
  }
  if (output.bytes > limitBytes) {
    if (!allowOverLimit) return { minBytes: output.bytes };
    warnings = limitWarnings(output, false, limitBytes);
  }
  return { output, quality, warnings };
}

const sizeOf = (uris: string[]) => uris.reduce((sum, uri) => sum + fileBytes(uri), 0);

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

// Same rule as usesFrontBack (utils/page-labels): an ID or a card with exactly two photos
function isFrontBack(format: PrintFormat, faces: Face[]): boolean {
  return format === 'card' && faces.length === 2;
}

// Copies a result into Paths.cache/invio/ with its readable name (replacing an older copy)
async function toOutput(uri: string, name: string): Promise<PreparedFile> {
  const directory = new Directory(Paths.cache, OUTPUT_FOLDER);
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  const target = new File(directory, name);
  if (target.exists) target.delete();
  await new File(uri).copy(target);
  return { uri: target.uri, name, bytes: target.size ?? 0 };
}

function fileBytes(uri: string): number {
  return new File(uri).size ?? 0;
}

// ---- PDF from photos ----

type PdfResult = { uri: string; pages: number };

async function renderPdf(
  docs: { faces: Face[]; format: PrintFormat }[],
  together: boolean,
  step: LadderStep | null, // null = original images, untouched
): Promise<Rendered<PdfResult>> {
  const pages: PdfPage[] = [];
  let ppi = Infinity;
  for (const doc of docs) {
    // Only the front and back of an ID or a card share a page; any other scan keeps one page per page
    const shared = together && isFrontBack(doc.format, doc.faces);
    const rendered: PdfFace[] = [];
    for (const face of doc.faces) {
      const printed = printedSizeMm(doc.format, face.aspect, shared);
      if (step) {
        const image = await renderImage(face.uri, printed.width, step);
        ppi = Math.min(ppi, image.ppi);
        rendered.push({ uri: image.uri, widthMm: printed.width, heightMm: printed.height });
      } else {
        const size = await imageSize(face.uri);
        ppi = Math.min(ppi, effectivePpi(size.width, printed.width));
        rendered.push({ uri: face.uri, widthMm: printed.width, heightMm: printed.height });
      }
    }
    if (shared) pages.push({ faces: rendered });
    else rendered.forEach((face) => pages.push({ faces: [face] }));
  }
  const pdf = await buildPdf(pages);
  return { ...pdf, bytes: fileBytes(pdf.uri), ppi };
}

// ---- JPEG ----

type JpegResult = { uris: string[] };

async function renderJpeg(
  faces: Face[],
  format: PrintFormat,
  together: boolean,
  step: LadderStep | null,
  composer: Composer | null,
): Promise<Rendered<JpegResult>> {
  if (together && isFrontBack(format, faces)) {
    if (!composer) throw new Error(t('sendPrepare.cannotCombine'));
    // The combined image is as wide as one face printed at its size
    const printedWidth = printedSizeMm(format, faces[0].aspect, false).width;
    const width = step ? Math.round((step.maxPpi * printedWidth) / 25.4 * step.scale) : undefined;
    const result = await composer({ width, quality: (step?.quality ?? 90) / 100 });
    return { uris: [result.uri], bytes: fileBytes(result.uri), ppi: effectivePpi(result.width, printedWidth) };
  }

  const uris: string[] = [];
  let bytes = 0;
  let ppi = Infinity;
  for (const face of faces) {
    const printed = printedSizeMm(format, face.aspect, false);
    if (step) {
      const image = await renderImage(face.uri, printed.width, step);
      uris.push(image.uri);
      bytes += fileBytes(image.uri);
      ppi = Math.min(ppi, image.ppi);
    } else {
      uris.push(face.uri); // original file, copied as is
      bytes += fileBytes(face.uri);
      ppi = Math.min(ppi, effectivePpi((await imageSize(face.uri)).width, printed.width));
    }
  }
  return { uris, bytes, ppi };
}

// ---- Entry point ----

export async function prepareSend(
  docs: SendDocument[],
  options: SendOptions,
  baseName: string,
  composer: Composer | null,
): Promise<PreparedSend> {
  const importedPdf = docs.length === 1 ? docs[0].files.find((f) => f.kind === 'pdf') : undefined;
  if (importedPdf) return prepareImportedPdf(importedPdf, options, baseName);

  const prepared = await Promise.all(
    docs.map(async (doc) => ({ faces: await facesOf(doc), format: printFormatFor(doc.category) })),
  );
  const withFaces = prepared.filter((d) => d.faces.length > 0);
  if (withFaces.length === 0) throw new Error(t('sendPrepare.noPhotos'));

  // Several documents always become one PDF, each document on its own page
  const format: SendFormat = docs.length > 1 ? 'pdf' : options.format;
  const together = docs.length > 1 ? true : options.together;

  if (format === 'pdf') {
    if (options.limitBytes === null) {
      const pdf = await renderPdf(withFaces, together, null);
      return single(await toOutput(pdf.uri, `${baseName}.pdf`), pdf.pages, 'original', []);
    }
    const asIs = sizeOf(withFaces.flatMap((d) => d.faces.map((f) => f.uri))) + 20_000;
    const result = await toLimit((step) => renderPdf(withFaces, together, step), options.limitBytes, asIs, Boolean(options.allowOverLimit));
    if ('minBytes' in result) return unreachable(result.minBytes, 'legible');
    const file = await toOutput(result.output.uri, `${baseName}.pdf`);
    return single(file, result.output.pages, result.quality, result.warnings);
  }

  const { faces, format: printFormat } = withFaces[0];
  const render = (step: LadderStep | null) => renderJpeg(faces, printFormat, together, step, composer);
  let output: Rendered<JpegResult>;
  let quality: QualityLabel | 'original' = 'original';
  let warnings: string[] = [];
  if (options.limitBytes === null) {
    output = await render(null);
  } else {
    const result = await toLimit(render, options.limitBytes, sizeOf(faces.map((f) => f.uri)), Boolean(options.allowOverLimit));
    if ('minBytes' in result) return unreachable(result.minBytes, 'legible');
    output = result.output;
    quality = result.quality;
    warnings = result.warnings;
  }

  // One file: just the name. An ID or a card: -fronte / -retro. Anything else: -pagina-1, -pagina-2…
  const names =
    output.uris.length === 1
      ? [`${baseName}.jpg`]
      : isFrontBack(printFormat, faces)
        ? [`${baseName}-${t('sendPrepare.fileFront')}.jpg`, `${baseName}-${t('sendPrepare.fileBack')}.jpg`]
        : output.uris.map((_, index) => `${baseName}-${t('sendPrepare.filePage', { number: index + 1 })}.jpg`);
  const files: PreparedFile[] = [];
  for (const [index, uri] of output.uris.entries()) {
    files.push(await toOutput(uri, names[index]));
  }
  return { files, pages: null, bytes: files.reduce((sum, f) => sum + f.bytes, 0), quality, warnings };
}

// ---- Imported PDF ----

async function prepareImportedPdf(file: DocumentFile, options: SendOptions, baseName: string): Promise<PreparedSend> {
  const source = resolveDocumentFile(file.path).uri;
  const name = `${baseName}.pdf`;
  const originalBytes = fileBytes(source);
  const original = async (outcome: PdfOutcome, extra: Partial<PreparedSend> = {}): Promise<PreparedSend> => {
    const output = await toOutput(source, name);
    return { files: [output], pages: file.pageCount, bytes: output.bytes, quality: 'original', warnings: [], pdf: { outcome, originalBytes }, ...extra };
  };

  const limit = options.limitBytes;
  if (limit === null) return original('original');
  // Already under the limit: the original, never recompressed
  if (originalBytes <= limit) return original('underLimit');
  const overLimit = (bytes: number) => [t('sendCompression.tooBigText', { size: formatBytes(bytes), limit: formatBytes(limit) })];

  let result;
  try {
    result = await reduceImportedPdf(source, limit, {
      signal: options.signal ?? new AbortController().signal,
      onProgress: options.onProgress ?? (() => undefined),
      allowOverLimit: Boolean(options.allowOverLimit),
    });
  } catch (error) {
    if (error instanceof ReduceCancelled) throw error;
    // Protected or damaged: only the original exists
    console.warn(`[send] imported PDF not made lighter: ${String(error)}`);
    result = { kind: 'unsafe' as const };
  }
  // Could not be reduced safely (or a result didn't open again with its pages): the original
  if (result.kind === 'unsafe') {
    if (!options.allowOverLimit) return unreachable(originalBytes, 'notReducible');
    return original('original', { minBytes: originalBytes, warnings: overLimit(originalBytes) });
  }

  if (result.kind === 'unreachable') return unreachable(result.minBytes, result.nothingToSave ? 'nothingToSave' : 'text');
  const warnings = [
    ...(result.fits ? [] : overLimit(result.bytes)),
    ...(result.scanPpi !== null ? [t('sendCompression.scanPpi', { ppi: Math.round(result.scanPpi) })] : []),
  ];
  if (result.uri === null) return original('original', { minBytes: result.minBytes, warnings });
  const output = await toOutput(result.uri, name);
  removeReduced(result.uri);
  return {
    files: [output],
    pages: file.pageCount,
    bytes: output.bytes,
    quality: result.quality,
    warnings,
    pdf: { outcome: 'reduced', originalBytes },
    minBytes: result.minBytes,
  };
}

function single(file: PreparedFile, pages: number, quality: QualityLabel | 'original', warnings: string[]): PreparedSend {
  return { files: [file], pages, bytes: file.bytes, quality, warnings };
}
