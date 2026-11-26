import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';

import type { DocumentFile } from '@/db/types';
import { openPdf, PdfError, type OpenPdf, type PdfFailure } from '@/pdf/pdf-renderer';
import { resolveDocumentFile } from '@/storage/document-files';

// The pages of an imported PDF as images for "Visualizza", drawn with pdf.js only when they come
// near the screen (`want(page)`), one at a time, into the cache (deleted when the screen closes).
//   status 'loading' → 'ready' (pages known) or 'failed' (protected, damaged, too slow: the caller
//   falls back to the iOS PDF view, or on Android to a message with "Apri con un'altra app")
//   failedPages: pages that could not be drawn (tried twice): the caller shows a message there
//   instead of a spinner that would never end
export type PdfPageImage = { uri: string; ratio: number }; // ratio = width / height

export type PdfPages = {
  status: 'loading' | 'ready' | 'failed';
  failure: PdfFailure | null;
  pageCount: number;
  images: Record<number, PdfPageImage>;
  failedPages: Record<number, true>;
  want: (pages: number[]) => void;
};

let session = 0;
const OPEN_LIMIT_MS = 90_000; // pdf.js start + open, whatever is queued before it (cover images)
const ATTEMPTS = 2; // a page that fails twice shows the message
const RESTART_ATTEMPTS = 4; // …or four times when the WebView was restarted (memory)

export function usePdfPages(file: DocumentFile | null, width: number): PdfPages {
  const [status, setStatus] = useState<PdfPages['status']>('loading');
  const [failure, setFailure] = useState<PdfFailure | null>(null);
  const [pageCount, setPageCount] = useState(file?.pageCount ?? 0);
  const [images, setImages] = useState<Record<number, PdfPageImage>>({});
  const [failedPages, setFailedPages] = useState<Record<number, true>>({});
  const wanted = useRef<number[]>([]);
  const pump = useRef<() => void>(() => undefined);

  const fileId = file?.id ?? null;
  const path = file?.path ?? null;
  const pixels = Math.round(width);

  useEffect(() => {
    if (fileId === null || path === null || pixels <= 0) return;
    let active = true;
    let pdf: OpenPdf | null = null;
    let busy = false;
    const done = new Set<number>();
    const attempts = new Map<number, number>();
    const folder = new Directory(Paths.cache, `pdf-view-${++session}`);

    // Draws the wanted pages that are missing, closest first, one at a time
    const next = async () => {
      if (busy || !pdf || !active) return;
      const page = wanted.current.find((p) => !done.has(p) && p >= 1 && p <= pdf!.pages);
      if (page === undefined) return;
      busy = true;
      done.add(page);
      try {
        const result = await pdf.render(page, pixels, 0.85);
        if (!active) return;
        if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
        const target = new File(folder, `${page}.jpg`);
        await target.write(result.base64, { encoding: 'base64' });
        if (!active) return;
        setImages((current) => ({ ...current, [page]: { uri: target.uri, ratio: result.width / result.height } }));
      } catch (error) {
        const tries = (attempts.get(page) ?? 0) + 1;
        attempts.set(page, tries);
        const restarted = error instanceof PdfError && error.reason === 'unavailable';
        console.warn(`[pdf] page ${page} not drawn (attempt ${tries}): ${String(error)}`);
        if (tries < (restarted ? RESTART_ATTEMPTS : ATTEMPTS)) {
          done.delete(page); // once more, now or when it is wanted again
        } else if (active) {
          setFailedPages((current) => ({ ...current, [page]: true }));
        }
      } finally {
        busy = false;
        if (active) void next();
      }
    };
    pump.current = () => void next();

    // Never an endless spinner: if pdf.js hasn't opened the file by then, it failed
    let opening = true;
    const limit = setTimeout(() => {
      if (!active || !opening) return;
      opening = false;
      console.warn('[pdf] the PDF did not open in time');
      setFailure('timeout');
      setStatus('failed');
    }, OPEN_LIMIT_MS);

    openPdf(resolveDocumentFile(path).uri).then(
      (opened) => {
        clearTimeout(limit);
        if (!active || !opening) {
          opened.close();
          return;
        }
        opening = false;
        pdf = opened;
        setPageCount(opened.pages);
        setStatus('ready');
        if (wanted.current.length === 0) wanted.current = [1, 2];
        void next();
      },
      (error: unknown) => {
        clearTimeout(limit);
        if (!active || !opening) return;
        opening = false;
        console.warn(`[pdf] the PDF did not open: ${String(error)}`);
        setFailure(error instanceof PdfError ? error.reason : 'invalid');
        setStatus('failed');
      },
    );

    return () => {
      active = false;
      clearTimeout(limit);
      pump.current = () => undefined;
      pdf?.close();
      try {
        if (folder.exists) folder.delete();
      } catch {
        // the cache is cleared by iOS anyway
      }
    };
  }, [fileId, path, pixels]);

  return {
    status,
    failure,
    pageCount,
    images,
    failedPages,
    want: (pages) => {
      const key = pages.join(',');
      if (wanted.current.join(',') === key) return;
      wanted.current = pages;
      pump.current();
    },
  };
}
