import { Directory, File, Paths } from 'expo-file-system';
import { decodeFromBase64, encodeToBase64 } from 'pdf-lib';

import { optimizeToLimit, type Encode, type Reached, type Smallest } from '@/pdf/pdf-optimize';
import { encodeImage } from '@/pdf/pdf-renderer';
import { qualityLabel, type QualityLabel } from '@/send/compression';

// "Peso massimo" for an imported PDF, with the TEXT INTACT: pdf/pdf-optimize.ts makes only the
// images inside it lighter; here they are decoded and encoded one at a time by the hidden WebView
// (the Android-safe path; each request bound to its own id and job), and the result is written.
// The smallest size of the last file is remembered, so another limit doesn't compute it again.
// The original in documents/ is only read.

export type ReduceProgress = { phase: 'analyze' } | { phase: 'minimum' | 'fit'; index: number; count: number };

export class ReduceCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'ReduceCancelled';
  }
}

export type ReduceResult =
  // A file to send: `uri` null = the original itself
  | { kind: 'file'; uri: string | null; bytes: number; fits: boolean; minBytes: number; quality: QualityLabel | 'original' }
  // Over the limit even at the smallest: nothing is made, the user decides
  | { kind: 'unreachable'; minBytes: number; nothingToSave: boolean };

const WORK_FOLDER = 'invio-riduzione';
let run = 0;
let remembered: { key: string; smallest: Smallest } | null = null;

function remove(uri: string | null): void {
  if (!uri) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // the cache is cleared by the system anyway
  }
}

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

const labelOf = (reached: Reached | null): QualityLabel | 'original' =>
  reached ? qualityLabel(reached.dpi, reached.quality * 100) : 'original';

export async function reduceImportedPdf(
  uri: string,
  limitBytes: number,
  options: { signal: AbortSignal; onProgress: (progress: ReduceProgress) => void; allowOverLimit: boolean },
): Promise<ReduceResult> {
  const { signal, onProgress } = options;
  const check = () => {
    if (signal.aborted) throw new ReduceCancelled();
  };
  const encode: Encode = async (input) => {
    check();
    const base64 = await encodeImage({
      kind: input.kind,
      base64: toBase64(input.data),
      width: input.width,
      height: input.height,
      outWidth: input.outWidth,
      outHeight: input.outHeight,
      quality: input.quality,
    });
    check();
    return fromBase64(base64);
  };

  onProgress({ phase: 'analyze' });
  const source = await new File(uri).bytes();
  check();
  const key = `${uri}:${source.length}`;
  const { result, smallest } = await optimizeToLimit(source, limitBytes, encode, {
    allowOverLimit: options.allowOverLimit,
    smallest: remembered?.key === key ? remembered.smallest : null,
    check,
    onProgress: (phase, index, count) => onProgress({ phase, index, count }),
  });
  remembered = { key, smallest };

  if (result.kind === 'unreachable') return result;
  let written: string | null = null;
  if (result.bytes) {
    const folder = new Directory(Paths.cache, WORK_FOLDER);
    if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
    const target = new File(folder, `${++run}.pdf`);
    if (target.exists) target.delete();
    target.write(result.bytes);
    written = target.uri;
  }
  return { kind: 'file', uri: written, bytes: result.size, fits: result.fits, minBytes: result.minBytes, quality: labelOf(result.reached) };
}

// A reduced file, once copied where it goes: no longer needed
export function removeReduced(uri: string | null): void {
  remove(uri);
}
