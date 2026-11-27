import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

import { listDocumentFiles, listDocumentsByCategory } from '@/db/documents';
import type { DocumentFile, DocumentListItem } from '@/db/types';
import { t } from '@/i18n';
import { formatBytes } from '@/send/bytes';
import { fileBaseName } from '@/send/file-name';
import { loadJpeg } from '@/send/photo-source';
import { A4_MM, effectivePrintFormat, MM_PER_INCH, printedSizeMm } from '@/send/physical-size';
import type { PreparedFile } from '@/send/prepare';
import { reducePdf, ReduceCancelled, type PdfQuality, type ReduceProgress, type ReduceResult } from '@/send/reduce-pdf';
import { resolveDocumentFile } from '@/storage/document-files';
import { intlLocale } from '@/i18n/format';
import { formatDate, parseISODate, toISODate } from '@/utils/dates';
import { formatEuro } from '@/utils/money';

// "Prepara per il commercialista" (Spese 730): ONE PDF with an index page (title, date, person,
// page) and every document of the year, in date order: photos and imported PDFs together
// (pdf-lib, pure JavaScript). A PDF that cannot be opened (password-protected or damaged) is
// listed as "inviato a parte" and shared next to the main file, untouched.
// The package is built at full quality, then a size limit is reached with the same engine as
// "Invia" (pdf/pdf-optimize.ts): photos and the images inside imported PDFs get lighter, text
// stays the same. Over the limit even at the smallest, nothing is sent: the screen asks first.

// The built-in key of "Spese 730" (its original icon): it survives a rename
// A turn of the event loop: the screen can update between two heavy steps
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const TAX_CATEGORY_KEY = 'cross.case';

const PT_PER_MM = 72 / MM_PER_INCH;
const PAGE = { width: A4_MM.width * PT_PER_MM, height: A4_MM.height * PT_PER_MM };
const MARGIN = 40;
const ROW_HEIGHT = 18;
const HEADER_HEIGHT = 110; // title, subtitle and column names on the first index page
const ROWS_FIRST_PAGE = Math.floor((PAGE.height - 2 * MARGIN - HEADER_HEIGHT) / ROW_HEIGHT);
const ROWS_OTHER_PAGES = Math.floor((PAGE.height - 2 * MARGIN - 30) / ROW_HEIGHT);
const OUTPUT_FOLDER = 'invio';

// The date that places a document in a year: its deadline or payment day, else the day it was added
export function documentDate(document: DocumentListItem): string {
  return document.expiresAt ?? document.paidAt ?? toISODate(new Date(document.createdAt));
}

export const yearOf = (document: DocumentListItem) => Number(documentDate(document).slice(0, 4));

export type TaxItem = { document: DocumentListItem; date: string; files: DocumentFile[] };

// The documents of that year (null = every year), in date order (then title)
export async function loadTaxItems(db: SQLiteDatabase, categoryId: number, year: number | null): Promise<TaxItem[]> {
  const documents = await listDocumentsByCategory(db, categoryId);
  const items: TaxItem[] = [];
  for (const document of documents) {
    const date = documentDate(document);
    if (year !== null && Number(date.slice(0, 4)) !== year) continue;
    items.push({ document, date, files: await listDocumentFiles(db, document.id) });
  }
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.document.title.localeCompare(b.document.title, 'it'));
}

// Years that have documents, the most recent first
export async function taxYears(db: SQLiteDatabase, categoryId: number): Promise<number[]> {
  const documents = await listDocumentsByCategory(db, categoryId);
  return [...new Set(documents.map(yearOf))].sort((a, b) => b - a);
}

// "Spese 730 – 2026": the title of a year's PDF and its file name (kept readable)
export const yearTitle = (categoryName: string, year: number) => `${categoryName} – ${year}`;

export type YearPackages = {
  files: PreparedFile[];
  years: { year: number; pages: number; bytes: number }[];
  sentApart: string[];
  warnings: string[];
  // Years whose package can't get under the limit: nothing is sent, the screen asks first
  unreachable: { year: number; minBytes: number }[];
};

export type TaxBuildOptions = {
  limitBytes: number | null; // null = "Originale"
  allowOverLimit?: boolean; // the user chose "Invia a…" after the screen asked
  signal?: AbortSignal; // Interrompi
  onProgress?: (text: string) => void;
};

// "Tutti gli anni" (or one year): one PDF per year, each with its own index and total, then the
// PDFs that could not be merged; all the files together for one delivery
export async function buildYearPackages(items: TaxItem[], categoryName: string, options: TaxBuildOptions): Promise<YearPackages> {
  const byYear = new Map<number, TaxItem[]>();
  for (const item of items) {
    const year = Number(item.date.slice(0, 4));
    byYear.set(year, [...(byYear.get(year) ?? []), item]);
  }
  const result: YearPackages = { files: [], years: [], sentApart: [], warnings: [], unreachable: [] };
  for (const year of [...byYear.keys()].sort((a, b) => b - a)) {
    const built = await buildTaxPackage(byYear.get(year)!, yearTitle(categoryName, year), {
      ...options,
      onProgress: (text) => options.onProgress?.(byYear.size > 1 ? `${year}: ${text}` : text),
    });
    if (built.unreachable) {
      result.unreachable.push({ year, minBytes: built.unreachable.minBytes });
      continue;
    }
    result.files.push(...built.files);
    result.years.push({ year, pages: built.pages, bytes: built.bytes });
    result.sentApart.push(...built.sentApart);
    result.warnings.push(...built.warnings.map((w) => (byYear.size > 1 ? `${year}: ${w}` : w)));
  }
  return result;
}

export type TaxPackage = {
  files: PreparedFile[]; // the main PDF first, then the PDFs sent apart (none when unreachable)
  pages: number;
  bytes: number; // the main PDF
  quality: PdfQuality;
  sentApart: string[]; // titles of the documents whose PDF could not be merged
  warnings: string[];
  unreachable: { minBytes: number } | null;
};

// The text of a step of the reduction, for the progress card
function progressText(progress: ReduceProgress): string {
  if (progress.phase === 'analyze') return t('send.pdfReduce.analyzing');
  return t(progress.phase === 'minimum' ? 'send.pdfReduce.minimumProgress' : 'send.pdfReduce.imageProgress', {
    index: progress.index,
    count: progress.count,
  });
}

// Builds the package at full quality, then (with a limit) the same engine as "Invia": imported
// PDFs inside the package are made lighter too, their text stays the same
export async function buildTaxPackage(items: TaxItem[], title: string, options: TaxBuildOptions): Promise<TaxPackage> {
  const { limitBytes } = options;
  options.onProgress?.(t('taxPackageBuilder.progressFirst'));
  const built = await buildPdf(items, title, options.signal);
  let main = built.bytes;
  let quality: PdfQuality = 'original';
  const warnings: string[] = [];
  const atMinimum = (bytes: number, limit: number) => t('sendCompression.atMinimum', { size: formatBytes(bytes), limit: formatBytes(limit) });

  if (limitBytes !== null && main.length > limitBytes) {
    let result: ReduceResult;
    try {
      result = await reducePdf(main, `tax:${title}`, limitBytes, {
        allowOverLimit: Boolean(options.allowOverLimit),
        signal: options.signal,
        onProgress: (progress) => options.onProgress?.(progressText(progress)),
      });
    } catch (error) {
      if (error instanceof ReduceCancelled) throw error;
      console.warn(`[tax] package not made lighter: ${String(error)}`);
      result = { kind: 'unsafe' };
    }
    if (result.kind === 'unreachable' || (result.kind === 'unsafe' && !options.allowOverLimit)) {
      const minBytes = result.kind === 'unreachable' ? result.minBytes : main.length;
      return { files: [], pages: built.pages, bytes: 0, quality, sentApart: [], warnings: [], unreachable: { minBytes } };
    }
    if (result.kind === 'unsafe') warnings.push(atMinimum(main.length, limitBytes));
    else {
      if (result.bytes) main = result.bytes;
      quality = result.quality;
      if (!result.fits) warnings.push(atMinimum(result.size, limitBytes));
      if (result.scanPpi !== null) warnings.push(t('sendCompression.scanPpi', { ppi: Math.round(result.scanPpi) }));
    }
  }

  // The main PDF, then each PDF that could not be merged, with readable names
  const output = new Directory(Paths.cache, OUTPUT_FOLDER);
  if (!output.exists) output.create({ intermediates: true, idempotent: true });
  // "Spese 730 – 2026.pdf": readable, as the accountant sees it (no characters iOS refuses)
  const mainName = `${title.replace(/[\\/:*?"<>|]/g, '-')}.pdf`;
  const target = new File(output, mainName);
  if (target.exists) target.delete();
  await target.write(main); // asynchronous: the size is read once it has finished
  const written = new File(target.uri);
  if (!written.exists || written.size !== main.length) throw new Error(t('taxPackage.alerts.notWritten'));
  const files: PreparedFile[] = [{ uri: target.uri, name: mainName, bytes: main.length }];

  const sentApart: string[] = [];
  for (const item of items) {
    if (!built.sentApart.has(item.document.id)) continue;
    sentApart.push(item.document.title);
    for (const [index, pdf] of item.files.filter((f) => f.kind === 'pdf').entries()) {
      const name = `${fileBaseName([item.document.title, index > 0 ? String(index + 1) : null])}.pdf`;
      const apart = new File(output, name);
      if (apart.exists) apart.delete();
      await resolveDocumentFile(pdf.path).copy(apart);
      files.push({ uri: apart.uri, name, bytes: apart.size ?? 0 });
    }
  }
  return { files, pages: built.pages, bytes: files[0].bytes, quality, sentApart, warnings, unreachable: null };
}

// The whole package at full quality: photos as they are stored (re-encoded only when not an
// upright JPEG), imported PDFs with their pages copied as they are
async function buildPdf(items: TaxItem[], title: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; pages: number; sentApart: Set<number> }> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator('Sottomano');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const startPage = new Map<number, number>(); // document id → first page (1-based, index included)
  const sentApart = new Set<number>();
  const indexPages = countIndexPages(items.length);

  for (const item of items) {
    await breathe(); // pdf-lib works on the JS thread: let the interface update between documents
    if (signal?.aborted) throw new ReduceCancelled(); // Interrompi
    const first = indexPages + pdf.getPageCount() + 1;
    // Photos: one A4 page each, centered at their printed size. Card or page is decided once for
    // the document: its "Formato" choice, else the automatic rule (an A4 sheet in Documenti stays
    // a full page)
    const photos = [];
    for (const file of item.files.filter((f) => f.kind === 'image')) photos.push(await loadJpeg(resolveDocumentFile(file.path).uri));
    const format = effectivePrintFormat(item.document.category, photos.map((photo) => photo.width / photo.height), item.document.printFormat);
    for (const loaded of photos) {
      const printed = printedSizeMm(format, loaded.width / loaded.height, false);
      const jpeg = await pdf.embedJpg(loaded.jpeg);
      const width = printed.width * PT_PER_MM;
      const height = printed.height * PT_PER_MM;
      pdf.addPage([PAGE.width, PAGE.height]).drawImage(jpeg, {
        x: (PAGE.width - width) / 2,
        y: (PAGE.height - height) / 2,
        width,
        height,
      });
    }

    // Imported PDFs: their pages copied as they are; one that can't be opened goes apart
    for (const file of item.files.filter((f) => f.kind === 'pdf')) {
      try {
        const source = await PDFDocument.load(await resolveDocumentFile(file.path).bytes());
        const pages = await pdf.copyPages(source, source.getPageIndices());
        pages.forEach((page) => pdf.addPage(page));
      } catch {
        sentApart.add(item.document.id);
      }
    }
    if (indexPages + pdf.getPageCount() + 1 > first) startPage.set(item.document.id, first);
  }

  // The index, inserted in front now that every page number is known
  drawIndex(pdf, indexPages, items, title, startPage, sentApart, font, bold);
  return { bytes: await pdf.save({ useObjectStreams: true }), pages: pdf.getPageCount(), sentApart };
}

// Index rows per page are fixed, so the number of index pages is known before drawing them
function countIndexPages(rows: number): number {
  return rows <= ROWS_FIRST_PAGE ? 1 : 1 + Math.ceil((rows - ROWS_FIRST_PAGE) / ROWS_OTHER_PAGES);
}

function drawIndex(
  pdf: PDFDocument,
  indexPages: number,
  items: TaxItem[],
  title: string,
  startPage: Map<number, number>,
  sentApart: Set<number>,
  font: PDFFont,
  bold: PDFFont,
) {
  const black = rgb(0.1, 0.1, 0.12);
  const grey = rgb(0.42, 0.42, 0.46);
  // Importo is right-aligned on its column end, Pagina on the right margin
  const columns = { number: MARGIN, title: MARGIN + 28, date: 250, person: 320, amount: 480, page: PAGE.width - MARGIN };
  const total = items.reduce((sum, item) => sum + (item.document.amountCents ?? 0), 0);

  // A new index page (inserted in front, in order) with the column names; returns where rows start
  const newPage = (pageIndex: number): { page: PDFPage; y: number } => {
    const page = pdf.insertPage(pageIndex, [PAGE.width, PAGE.height]);
    let y = PAGE.height - MARGIN;
    if (pageIndex === 0) {
      page.drawText(safe(title), { x: MARGIN, y: y - 20, size: 20, font: bold, color: black });
      const values = {
        date: formatDate(toISODate(new Date())),
        documents: t('common.documents', { count: items.length }),
        total: formatEuro(total),
      };
      const subtitle = total > 0 ? t('taxPackageBuilder.subtitleWithTotal', values) : t('taxPackageBuilder.subtitle', values);
      page.drawText(safe(subtitle), {
        x: MARGIN,
        y: y - 42,
        size: 10,
        font,
        color: grey,
      });
      y -= HEADER_HEIGHT - 28;
    }
    const head = {
      number: safe(t('taxPackageBuilder.columns.number')),
      title: safe(t('taxPackageBuilder.columns.document')),
      date: safe(t('taxPackageBuilder.columns.date')),
      person: safe(t('taxPackageBuilder.columns.person')),
      amount: safe(t('taxPackageBuilder.columns.amount')),
      page: safe(t('taxPackageBuilder.columns.page')),
    };
    page.drawText(head.number, { x: columns.number, y, size: 9, font: bold, color: grey });
    page.drawText(head.title, { x: columns.title, y, size: 9, font: bold, color: grey });
    page.drawText(head.date, { x: columns.date, y, size: 9, font: bold, color: grey });
    page.drawText(head.person, { x: columns.person, y, size: 9, font: bold, color: grey });
    page.drawText(head.amount, { x: columns.amount - bold.widthOfTextAtSize(head.amount, 9), y, size: 9, font: bold, color: grey });
    page.drawText(head.page, { x: columns.page - bold.widthOfTextAtSize(head.page, 9), y, size: 9, font: bold, color: grey });
    y -= 8;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE.width - MARGIN, y }, thickness: 0.5, color: grey });
    return { page, y: y - (ROW_HEIGHT - 4) };
  };

  const sentApartText = safe(t('taxPackageBuilder.sentApart'));
  const noPagesText = safe(t('taxPackageBuilder.noPages'));
  const paidText = t('taxPackageBuilder.paid');
  const dueText = t('taxPackageBuilder.due');

  let pageIndex = 0;
  let { page, y } = newPage(pageIndex);
  let rowsLeft = ROWS_FIRST_PAGE;
  items.forEach((item, index) => {
    if (rowsLeft === 0) {
      pageIndex++;
      ({ page, y } = newPage(pageIndex));
      rowsLeft = ROWS_OTHER_PAGES;
    }
    const { document } = item;
    const where = sentApart.has(document.id)
      ? sentApartText
      : startPage.has(document.id)
        ? String(startPage.get(document.id))
        : noPagesText;
    page.drawText(String(index + 1), { x: columns.number, y, size: 10, font, color: grey });
    // "Visita (Dentista) · pagata": the title with its Tipo and its payment status
    const status = document.paymentStatus === 'paid' ? ` · ${paidText}` : document.paymentStatus === 'due' ? ` · ${dueText}` : '';
    const name = `${document.title}${document.docType ? ` (${document.docType})` : ''}${status}`;
    page.drawText(fit(name, font, 10, columns.date - columns.title - 8), { x: columns.title, y, size: 10, font, color: black });
    page.drawText(indexDate(item.date), { x: columns.date, y, size: 10, font, color: black });
    if (document.amountCents !== null) {
      const amount = safe(formatEuro(document.amountCents));
      page.drawText(amount, { x: columns.amount - font.widthOfTextAtSize(amount, 10), y, size: 10, font, color: black });
    }
    page.drawText(fit(document.personName ?? '—', font, 10, columns.amount - columns.person - 60), {
      x: columns.person,
      y,
      size: 10,
      font,
      color: black,
    });
    page.drawText(where, { x: columns.page - font.widthOfTextAtSize(where, 10), y, size: 10, font, color: black });
    y -= ROW_HEIGHT;
    rowsLeft--;
  });
  // The content page numbers were computed with this many index pages
  if (pageIndex + 1 !== indexPages) throw new Error(t('taxPackageBuilder.invalidIndex'));
}

// The date of a row: as in the app; when the standard font can't write its month name (Cyrillic,
// Greek, "paź", "Şub"…: pdf-lib would stop the whole package with an error) in digits, 14.10.2025
function indexDate(iso: string): string {
  const text = formatDate(iso);
  if (safe(text) === text) return text;
  return safe(parseISODate(iso).toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric' }));
}

// Characters the standard PDF fonts can write (WinAnsi); anything else becomes "?"
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
function safe(text: string): string {
  return [...text]
    .map((char) => {
      const code = char.charCodeAt(0);
      return (code >= 32 && code < 127) || (code >= 160 && code <= 255) || WIN_ANSI_EXTRA.includes(char) ? char : '?';
    })
    .join('');
}

// Cuts a text with "…" so it fits the column
function fit(text: string, font: PDFFont, size: number, maxWidth: number): string {
  let value = safe(text);
  if (font.widthOfTextAtSize(value, size) <= maxWidth) return value;
  while (value.length > 1 && font.widthOfTextAtSize(`${value}…`, size) > maxWidth) value = value.slice(0, -1);
  return `${value.trimEnd()}…`;
}
