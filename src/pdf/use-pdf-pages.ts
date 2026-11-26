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
// Everything belongs to one opening of one file: a new file (or width) starts from an empty
// state, and a result of an earlier opening is never shown. Each opening draws into a folder of
// its own, never used before (not even by an earlier launch or reload), so an image cache can
// never answer with the page of another document stored under the same name.
export type PdfPageImage = { uri: string; ratio: number }; // ratio = width / height

export type PdfPages = {
  status: 'loading' | 'ready' | 'failed';
  failure: PdfFailure | null;
  pageCount: number;
  images: Record<number, PdfPageImage>;
  failedPages: Record<number, true>;
  want: (pages: number[]) => void;
};

type State = Omit<PdfPages, 'want'> & { key: string };

const OPEN_LIMIT_MS = 90_000; // pdf.js start + open, whatever is queued before it (cover images)
const ATTEMPTS = 2; // a page that fails twice shows the message
const RESTART_ATTEMPTS = 4; // …or four times when the WebView was restarted (memory)
const FOLDER_PREFIX = 'pdf-view-';
// Unique to this run of the JavaScript (launch or reload): with the counter, a folder name is
// never used twice
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
let opening = 0;
let swept = false;

// Folders left by an earlier run (the app was closed on Visualizza): removed once
function sweepOldFolders(): void {
  if (swept) return;
  swept = true;
  try {
    for (const entry of new Directory(Paths.cache).list()) {
      if (entry instanceof Directory && entry.name.startsWith(FOLDER_PREFIX) && !entry.name.includes(RUN)) entry.delete();
    }
  } catch {
    // the system clears the cache anyway
  }
}

function emptyState(key: string, file: DocumentFile | null): State {
  return { key, status: 'loading', failure: null, pageCount: file?.pageCount ?? 0, images: {}, failedPages: {} };
}

export function usePdfPages(file: DocumentFile | null, width: number): PdfPages {
  const fileId = file?.id ?? null;
  const path = file?.path ?? null;
  const pixels = Math.round(width);
  const key = `${fileId}:${path}:${pixels}`;

  const [state, setState] = useState<State>(() => emptyState(key, file));
  const wanted = useRef<{ key: string; pages: number[] }>({ key, pages: [] });
  const pump = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (fileId === null || path === null || pixels <= 0) return;
    let active = true;
    let pdf: OpenPdf | null = null;
    let busy = false;
    const done = new Set<number>();
    const attempts = new Map<number, number>();
    sweepOldFolders();
    const folder = new Directory(Paths.cache, `${FOLDER_PREFIX}${RUN}-${++opening}`);
    if (wanted.current.key !== key) wanted.current = { key, pages: [] };

    // Only this opening writes its state; a state of another file is replaced, never merged
    const update = (change: (current: State) => Partial<State>) => {
      if (!active) return;
      setState((current) => {
        const base = current.key === key ? current : emptyState(key, file);
        return { ...base, ...change(base) };
      });
    };

    // Draws the wanted pages that are missing, closest first, one at a time
    const next = async () => {
      if (busy || !pdf || !active) return;
      const pages = wanted.current.key === key ? wanted.current.pages : [];
      const page = pages.find((p) => !done.has(p) && p >= 1 && p <= pdf!.pages);
      if (page === undefined) return;
      busy = true;
      done.add(page);
      try {
        const result = await pdf.render(page, pixels, 0.85);
        if (!active) return;
        if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
        const target = new File(folder, `${page}.jpg`);
        await target.write(result.base64, { encoding: 'base64' });
        update((current) => ({ images: { ...current.images, [page]: { uri: target.uri, ratio: result.width / result.height } } }));
      } catch (error) {
        const tries = (attempts.get(page) ?? 0) + 1;
        attempts.set(page, tries);
        const restarted = error instanceof PdfError && error.reason === 'unavailable';
        console.warn(`[pdf] page ${page} not drawn (attempt ${tries}): ${String(error)}`);
        if (tries < (restarted ? RESTART_ATTEMPTS : ATTEMPTS)) {
          done.delete(page); // once more, now or when it is wanted again
        } else {
          update((current) => ({ failedPages: { ...current.failedPages, [page]: true } }));
        }
      } finally {
        busy = false;
        if (active) void next();
      }
    };
    pump.current = () => void next();

    // Never an endless spinner: if pdf.js hasn't opened the file by then, it failed
    let waiting = true;
    const limit = setTimeout(() => {
      if (!active || !waiting) return;
      waiting = false;
      console.warn('[pdf] the PDF did not open in time');
      update(() => ({ failure: 'timeout', status: 'failed' }));
    }, OPEN_LIMIT_MS);

    openPdf(resolveDocumentFile(path).uri).then(
      (opened) => {
        clearTimeout(limit);
        if (!active || !waiting) {
          opened.close();
          return;
        }
        waiting = false;
        pdf = opened;
        if (file?.pageCount && file.pageCount !== opened.pages) {
          console.warn(`[pdf] page count of file ${fileId}: ${opened.pages} (pdf.js), ${file.pageCount} at import`);
        }
        update(() => ({ pageCount: opened.pages, status: 'ready' }));
        if (wanted.current.pages.length === 0) wanted.current = { key, pages: [1, 2] };
        void next();
      },
      (error: unknown) => {
        clearTimeout(limit);
        if (!active || !waiting) return;
        waiting = false;
        console.warn(`[pdf] the PDF did not open: ${String(error)}`);
        update(() => ({ failure: error instanceof PdfError ? error.reason : 'invalid', status: 'failed' }));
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
        // the cache is cleared by the system anyway
      }
    };
    // `file` is read for its page count only, which belongs to the same id and path
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A state of another file (or width) is never shown, even for the one render before the effect
  const current = state.key === key ? state : emptyState(key, file);
  return {
    status: current.status,
    failure: current.failure,
    pageCount: current.pageCount,
    images: current.images,
    failedPages: current.failedPages,
    want: (pages) => {
      if (wanted.current.key === key && wanted.current.pages.join(',') === pages.join(',')) return;
      wanted.current = { key, pages };
      pump.current();
    },
  };
}
