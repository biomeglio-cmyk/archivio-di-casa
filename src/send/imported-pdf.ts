import { Directory, File, Paths } from 'expo-file-system';
import { PDFDocument } from 'pdf-lib';

import { openPdf, type OpenPdf } from '@/pdf/pdf-renderer';
import { compressToLimit, LADDER, type CompressionResult, type LadderStep, type Rendered } from '@/send/compression';

// "Peso massimo" for an imported PDF: every page drawn by pdf.js (the hidden WebView, the same
// Android-safe path as Visualizza) as a JPEG, one page at a time, and a new PDF rebuilt with
// pdf-lib, each page at the size and orientation of the original. The ladder of photos and scans
// (compressToLimit) picks the gentlest step that fits. The text of the reduced PDF is an image.
//
// The original is only read. One opening of pdf.js per reduction (its own document id, every page
// its own request: answers of another document are refused by openPdf). Cancel with `signal`.

export type ReduceProgress = { page: number; pages: number };

export class ReduceCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

type Reduced = { uri: string; pages: number };

const WORK_FOLDER = 'invio-riduzione';
const POINTS_PER_INCH = 72;
const LAST = LADDER[LADDER.length - 1];
let run = 0;

// A turn of the event loop between two pages: the interface keeps responding
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function isLast(step: LadderStep): boolean {
  return step.maxPpi === LAST.maxPpi && step.scale === LAST.scale && step.quality === LAST.quality;
}

function remove(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // the cache is cleared by the system anyway
  }
}

export async function reduceImportedPdf(
  uri: string,
  limitBytes: number,
  options: { signal: AbortSignal; onProgress: (progress: ReduceProgress) => void },
): Promise<CompressionResult<Reduced>> {
  const { signal, onProgress } = options;
  const check = () => {
    if (signal.aborted) throw new ReduceCancelled();
  };

  const pdf: OpenPdf = await openPdf(uri);
  const folder = new Directory(Paths.cache, WORK_FOLDER);
  const made: string[] = [];
  const id = ++run;
  try {
    check();
    if (!folder.exists) folder.create({ intermediates: true, idempotent: true });

    // One build of the whole PDF at one step. Over the limit before the end: the rest is not
    // drawn (sizes only add up), except at the last step, whose result may be sent anyway.
    const render = async (step: LadderStep): Promise<Rendered<Reduced>> => {
      const out = await PDFDocument.create();
      out.setCreator('Sottomano');
      const stopAbove = isLast(step) ? Infinity : limitBytes;
      let imageBytes = 0;
      let ppi = Infinity;
      for (let page = 1; page <= pdf.pages; page++) {
        check();
        onProgress({ page, pages: pdf.pages });
        await breathe();
        const image = await pdf.renderScaled(page, (step.maxPpi / POINTS_PER_INCH) * step.scale, step.quality / 100);
        check();
        imageBytes += Math.floor((image.base64.length * 3) / 4);
        if (imageBytes > stopAbove) return { uri: '', pages: pdf.pages, bytes: imageBytes, ppi: 0 };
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
      return { uri: target.uri, pages: pdf.pages, bytes: target.size ?? bytes.length, ppi: ppi === Infinity ? 0 : ppi };
    };

    const result = await compressToLimit(render, limitBytes);
    made.filter((u) => u !== result.output.uri).forEach(remove);
    return result;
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
