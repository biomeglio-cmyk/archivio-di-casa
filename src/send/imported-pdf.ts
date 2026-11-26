import { Directory, File, Paths } from 'expo-file-system';
import { PDFDocument } from 'pdf-lib';

import { openPdf, type OpenPdf } from '@/pdf/pdf-renderer';
import { FLOOR_LEVEL, LADDER, limitWarnings, qualityLabel, type QualityLabel } from '@/send/compression';

// "Peso massimo" for an imported PDF: every page drawn by pdf.js (the hidden WebView, the same
// Android-safe path as Visualizza) as a JPEG, one page at a time, and a new PDF rebuilt with
// pdf-lib, each page at the size and orientation of the original. Pages with no real colour are
// saved in grey. The text of the reduced PDF is an image.
//
// Fast on long PDFs: the ladder step is chosen from a sample (first, middle and last page), the
// whole document is drawn once at that step, and at most once more to correct the estimate.
// Never below the legibility floor (the last step of the ladder): a limit that needs less gets the
// floor, heavier than the limit, and a notice with the real size.
//
// The original is only read. One opening of pdf.js per reduction (its own document id, every page
// its own request: answers of another document are refused by openPdf). Cancel with `signal`.

export type ReduceProgress =
  | { phase: 'estimate' }
  | { phase: 'pages' | 'correction'; page: number; pages: number };

export class ReduceCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

export type ReducedPdf = {
  uri: string;
  pages: number;
  bytes: number;
  fits: boolean;
  qualityLabel: QualityLabel;
  warnings: string[];
};

type Pass = { uri: string; bytes: number; ppi: number; level: number; complete: boolean; pagesDone: number };

const WORK_FOLDER = 'invio-riduzione';
const POINTS_PER_INCH = 72;
const TARGET = 0.92; // an estimate must leave this much room under the limit
const ROOM_FOR_BETTER = 0.7; // a result under 70 % of the limit: one try at a gentler step
const OVERHEAD = (pages: number) => 2_000 + pages * 600; // pdf-lib's own bytes, roughly
let run = 0;

// A turn of the event loop between two pages: the interface keeps responding
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function remove(uri: string): void {
  if (!uri) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // the cache is cleared by the system anyway
  }
}

const jpegBytes = (base64: string) => Math.floor((base64.length * 3) / 4);

export async function reduceImportedPdf(
  uri: string,
  limitBytes: number,
  options: { signal: AbortSignal; onProgress: (progress: ReduceProgress) => void },
): Promise<ReducedPdf> {
  const { signal, onProgress } = options;
  const check = () => {
    if (signal.aborted) throw new ReduceCancelled();
  };

  const pdf: OpenPdf = await openPdf(uri);
  const folder = new Directory(Paths.cache, WORK_FOLDER);
  const made: string[] = [];
  const id = ++run;
  const total = pdf.pages;
  try {
    check();
    if (!folder.exists) folder.create({ intermediates: true, idempotent: true });

    const draw = (page: number, level: number) => {
      const step = LADDER[level];
      return pdf.renderScaled(page, (step.maxPpi / POINTS_PER_INCH) * step.scale, step.quality / 100);
    };

    // ---- The estimate: three pages, each step drawn only when needed ----
    const samplePages = [...new Set([1, Math.ceil(total / 2), total])];
    const sampled = new Map<number, number>(); // level → average JPEG bytes of a page
    const average = async (level: number) => {
      let known = sampled.get(level);
      if (known === undefined) {
        let sum = 0;
        for (const page of samplePages) {
          check();
          await breathe();
          sum += jpegBytes((await draw(page, level)).base64);
        }
        known = sum / samplePages.length;
        sampled.set(level, known);
      }
      return known;
    };
    const estimate = async (level: number, factor = 1) => (await average(level)) * total * factor + OVERHEAD(total);
    // The gentlest step in [from, to] whose estimate fits (sizes shrink as the level grows)
    const gentlestFitting = async (from: number, to: number, factor = 1) => {
      let low = from;
      let high = to;
      let found = to;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if ((await estimate(mid, factor)) <= limitBytes * TARGET) {
          found = mid;
          high = mid - 1;
        } else {
          low = mid + 1;
        }
      }
      return found;
    };

    // ---- One pass on the whole document ----
    const pass = async (level: number, phase: 'pages' | 'correction', stopOver: boolean): Promise<Pass> => {
      const out = await PDFDocument.create();
      out.setCreator('Sottomano');
      let imageBytes = 0;
      let ppi = Infinity;
      for (let page = 1; page <= total; page++) {
        check();
        onProgress({ phase, page, pages: total });
        await breathe();
        const image = await draw(page, level);
        check();
        imageBytes += jpegBytes(image.base64);
        // Already over the limit: the rest is not drawn (sizes only add up)
        if (stopOver && imageBytes > limitBytes) {
          return { uri: '', bytes: imageBytes, ppi: 0, level, complete: false, pagesDone: page };
        }
        ppi = Math.min(ppi, (image.width / image.points.width) * POINTS_PER_INCH);
        const jpeg = await out.embedJpg(image.base64);
        const { width, height } = image.points;
        out.addPage([width, height]).drawImage(jpeg, { x: 0, y: 0, width, height });
      }
      check();
      const bytes = await out.save({ useObjectStreams: true });
      check();
      const target = new File(folder, `${id}-${made.length + 1}.pdf`);
      if (target.exists) target.delete();
      target.write(bytes);
      made.push(target.uri);
      return { uri: target.uri, bytes: target.size ?? bytes.length, ppi, level, complete: true, pagesDone: total };
    };

    onProgress({ phase: 'estimate' });
    const first = await gentlestFitting(0, FLOOR_LEVEL);
    let chosen = await pass(first, 'pages', first < FLOOR_LEVEL);

    // At most one correction, from how far the real size was from the estimate
    const factor = async (result: Pass) => (result.bytes / result.pagesDone) / (await average(result.level));
    if (!chosen.complete || chosen.bytes > limitBytes) {
      if (chosen.level < FLOOR_LEVEL) {
        const level = await gentlestFitting(chosen.level + 1, FLOOR_LEVEL, await factor(chosen));
        chosen = await pass(level, 'correction', false);
      }
    } else if (chosen.bytes < limitBytes * ROOM_FOR_BETTER && chosen.level > 0) {
      const level = await gentlestFitting(0, chosen.level, await factor(chosen));
      if (level < chosen.level) {
        const better = await pass(level, 'correction', true);
        if (better.complete && better.bytes <= limitBytes) {
          remove(chosen.uri);
          chosen = better;
        }
      }
    }

    made.filter((u) => u !== chosen.uri).forEach(remove);
    const fits = chosen.bytes <= limitBytes;
    const quality = LADDER[chosen.level].quality;
    return {
      uri: chosen.uri,
      pages: total,
      bytes: chosen.bytes,
      fits,
      qualityLabel: qualityLabel(chosen.ppi, quality),
      warnings: limitWarnings(chosen, fits, chosen.level, limitBytes),
    };
  } catch (error) {
    made.forEach(remove);
    throw error;
  } finally {
    pdf.close();
  }
}

// The reduced file, once copied where it goes: no longer needed
export function removeReduced(uri: string): void {
  remove(uri);
}
