import { decodeFromBase64, encodeToBase64 } from 'pdf-lib';

import { newMemo, optimizeToLimit, qualityOfLevel, READABLE_SCAN_PPI, type Encode, type Memo } from '@/pdf/pdf-optimize';
import { encodeImage } from '@/pdf/pdf-renderer';

// "Peso massimo", the same for every PDF that leaves the app: imported PDFs, the PDF built from
// scans and photos, the tax package. pdf/pdf-optimize.ts (the port of the PDFLeggero engine)
// makes only the images inside it lighter, the text stays exactly the same; here the images are
// decoded and encoded one at a time by the hidden WebView (the Android-safe path; each request
// bound to its own id and job). What is known of the last few PDFs (lossless version, sizes of the
// steps, smallest version) is remembered by `key`, so another limit is quicker.

export type ReduceProgress = { phase: 'analyze' } | { phase: 'minimum' | 'fit'; index: number; count: number };

export class ReduceCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'ReduceCancelled';
  }
}

// Engine quality: identical to the original (only lossless), alta, buona, ridotta
export type PdfQuality = 'original' | 'high' | 'good' | 'reduced';

export type ReduceResult =
  // A PDF to send: `bytes` null = the source itself
  | { kind: 'file'; bytes: Uint8Array | null; size: number; fits: boolean; minBytes: number; quality: PdfQuality; scanPpi: number | null; level: number; ppi: number | null }
  // Over the limit even at the smallest: nothing is made, the user decides
  | { kind: 'unreachable'; minBytes: number; nothingToSave: boolean }
  // A result did not open again with the same pages: only the source
  | { kind: 'unsafe' };

export type ReduceOptions = { signal?: AbortSignal; onProgress?: (progress: ReduceProgress) => void; allowOverLimit: boolean };

const REMEMBERED = 4;
const remembered = new Map<string, Memo>();

// Base64 in pieces (fast where the engine has btoa/atob), pdf-lib's own otherwise
function toBase64(bytes: Uint8Array): string {
  if (typeof btoa !== 'function') return encodeToBase64(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  if (typeof atob !== 'function') return decodeFromBase64(base64);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// What was remembered (whole PDFs: the lossless and the smallest versions) is let go when the
// screen that asked closes: Invia, Invia al commercialista
export function forgetReductions(): void {
  remembered.clear();
}

// FNV-1a on every byte (a fraction of a second even for tens of MB)
function contentHash(data: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    hash ^= data[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export async function reducePdf(source: Uint8Array, key: string, limitBytes: number, options: ReduceOptions): Promise<ReduceResult> {
  const check = () => {
    if (options.signal?.aborted) throw new ReduceCancelled();
  };
  const encode: Encode = async (input) => {
    check();
    const base64 = await encodeImage({
      kind: input.source.kind,
      base64: toBase64(input.source.data),
      width: input.source.width,
      height: input.source.height,
      outWidth: input.outWidth,
      outHeight: input.outHeight,
      quality: input.quality,
      mode: input.output === 'gray' ? 'mask' : input.gray ? 'grayjpeg' : 'jpeg',
    });
    check();
    return fromBase64(base64);
  };

  options.onProgress?.({ phase: 'analyze' });
  check();
  // By content, not only by name and size: a tax package with one amount changed often keeps
  // its size, and its old version must never be reused
  const memoKey = `${key}:${source.length}:${contentHash(source)}`;
  let memo = remembered.get(memoKey);
  if (!memo) {
    memo = newMemo();
    remembered.set(memoKey, memo);
    if (remembered.size > REMEMBERED) remembered.delete(remembered.keys().next().value!);
  }
  const result = await optimizeToLimit(source, limitBytes, encode, {
    allowOverLimit: options.allowOverLimit,
    memo,
    check,
    onProgress: (phase, index, count) => options.onProgress?.({ phase, index, count }),
  });
  if (result.kind !== 'file') return result;
  return {
    kind: 'file',
    bytes: result.bytes,
    size: result.size,
    fits: result.fits,
    minBytes: result.minBytes,
    quality: qualityOfLevel(result.level, result.degraded),
    // Only when image-only pages fall below the readable ppi
    scanPpi: result.scanPpi !== null && result.scanPpi < READABLE_SCAN_PPI ? result.scanPpi : null,
    level: result.level,
    ppi: result.ppi,
  };
}
