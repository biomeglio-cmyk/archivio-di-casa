// Compression engine ported from PDFLeggero; its ladder now stops at a legibility floor.
import { t } from '@/i18n';
import { formatBytes, MB } from '@/send/bytes';

// It does not know how to draw images or PDFs: the caller passes a `render` function that
// produces the file for one ladder step and reports its size. The engine only decides which
// step to use, so the same logic serves PDFs, single JPEGs and front+back images.

export type LadderStep = {
  maxPpi: number; // maximum effective pixels per inch, on the printed size of the document
  quality: number; // JPEG quality, 0–100
  scale: number; // extra downscale on top of the ppi limit
};

// From the gentlest to the most aggressive. JPEG quality goes down a little before the
// resolution does (more sharpness for each byte), and the last step is the legibility floor:
// 110 ppi and quality 50. Tried on a full A4 page of 10 pt text: still easy to read there (8 pt
// is the edge), while at 90 ppi 8 pt is no longer readable. No step goes below it, for photos,
// scans and the tax package: a document that would need less is NOT sent on its own; the sheet
// asks first ("Invia a 750 KB" / Annulla). Imported PDFs keep their text and use their own levels
// for images (pdf/pdf-optimize.ts).
export const LADDER: readonly LadderStep[] = [
  { maxPpi: 300, quality: 85, scale: 1.0 },
  { maxPpi: 300, quality: 72, scale: 1.0 },
  { maxPpi: 220, quality: 75, scale: 1.0 },
  { maxPpi: 220, quality: 65, scale: 1.0 },
  { maxPpi: 180, quality: 68, scale: 1.0 },
  { maxPpi: 180, quality: 60, scale: 1.0 },
  { maxPpi: 150, quality: 62, scale: 1.0 },
  { maxPpi: 150, quality: 55, scale: 1.0 },
  { maxPpi: 130, quality: 58, scale: 1.0 },
  { maxPpi: 130, quality: 52, scale: 1.0 },
  { maxPpi: 110, quality: 55, scale: 1.0 },
  { maxPpi: 110, quality: 50, scale: 1.0 }, // the floor
];
export const FLOOR_LEVEL = LADDER.length - 1;

export { MB };

const REFINE_THRESHOLD = 0.97; // below 97% of the limit there is room for a better quality
const REFINE_BOOST = 20;
const REFINE_MAX_QUALITY = 90;
const REFINE_STEP = 4;
const LOW_PPI = 100; // a photo that was small from the start

// Ids, translated when shown (send.quality.*): Qualità buona, media, bassa
export type QualityLabel = 'good' | 'medium' | 'low';

// From what was actually reached: the effective ppi (the lowest of the pages or photos) and the
// JPEG quality used
export function qualityLabel(ppi: number, quality: number): QualityLabel {
  if (ppi >= 180 && quality >= 65) return 'good';
  if (ppi >= 130 && quality >= 52) return 'medium';
  return 'low';
}

// What a render must report back; T carries whatever the caller needs (file URIs, pages…)
export type Rendered<T> = T & {
  bytes: number;
  ppi: number; // lowest effective ppi among the images
};

export type CompressionResult<T> = {
  output: Rendered<T>;
  level: number; // ladder index used
  quality: number; // JPEG quality actually used (may be higher than the ladder's after refinement)
  fits: boolean; // false = even the last level is over the limit
  qualityLabel: QualityLabel;
  warnings: string[];
};

export async function compressToLimit<T>(
  render: (step: LadderStep) => Promise<Rendered<T>>,
  limitBytes: number,
): Promise<CompressionResult<T>> {
  // Each ladder level is rendered at most once
  const cache = new Map<number, Rendered<T>>();
  const renderLevel = async (level: number) => {
    let result = cache.get(level);
    if (!result) {
      result = await render(LADDER[level]);
      cache.set(level, result);
    }
    return result;
  };

  // Binary search for the gentlest level under the limit (sizes shrink as the level grows)
  let low = 0;
  let high = LADDER.length - 1;
  let best: { level: number; output: Rendered<T> } | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const output = await renderLevel(mid);
    if (output.bytes <= limitBytes) {
      best = { level: mid, output };
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  // Not even the last level fits: deliver the smallest and say so
  if (!best) {
    const level = LADDER.length - 1;
    const output = await renderLevel(level);
    return finish(output, level, LADDER[level].quality, false, limitBytes);
  }

  // Refinement: with room left, try a higher JPEG quality at the same size settings,
  // from min(q + 20, 90) down by 4, and keep the first one that still fits
  let quality = LADDER[best.level].quality;
  let output = best.output;
  if (output.bytes < limitBytes * REFINE_THRESHOLD) {
    const step = LADDER[best.level];
    for (let q = Math.min(step.quality + REFINE_BOOST, REFINE_MAX_QUALITY); q > step.quality; q -= REFINE_STEP) {
      const candidate = await render({ ...step, quality: q });
      if (candidate.bytes <= limitBytes) {
        output = candidate;
        quality = q;
        break;
      }
    }
  }
  return finish(output, best.level, quality, true, limitBytes);
}

export function finish<T>(output: Rendered<T>, level: number, quality: number, fits: boolean, limitBytes: number): CompressionResult<T> {
  return { output, level, quality, fits, qualityLabel: qualityLabel(output.ppi, quality), warnings: limitWarnings(output, fits, limitBytes) };
}

// The amber notices: over the limit (with the real size), and photos that were small to begin with
export function limitWarnings(output: { bytes: number; ppi: number }, fits: boolean, limitBytes: number): string[] {
  const warnings: string[] = [];
  const sizes = { size: formatBytes(output.bytes), limit: formatBytes(limitBytes) };
  if (!fits) warnings.push(t('sendCompression.tooBig', sizes));
  if (output.ppi < LOW_PPI) warnings.push(t('sendCompression.lowPpi'));
  return warnings;
}
