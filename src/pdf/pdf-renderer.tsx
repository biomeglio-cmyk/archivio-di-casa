import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useEffect, useRef, useState, type ComponentType, type Ref } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { WebView as NativeWebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';

import { PDFJS_FONTS, PDFJS_LIBRARY, PDFJS_WASM, PDFJS_WORKER } from '@/pdf/pdfjs-assets';
import { RENDERER_HTML } from '@/pdf/renderer-page';

// Draws pages of PDFs as JPEG images with pdf.js, in a hidden WebView mounted once at the root
// (<PdfRendererHost />). Fully offline: pdf.js, its worker and its fonts are assets of the app.
// One step at a time (open, draw a page), each with a time limit, so a heavy or damaged PDF can
// never hang the app: the caller gets a PdfError and shows the generic PDF icon instead.
//
//   const pdf = await openPdf(uri)          // { pages, render(page, width, quality), close() }
//   const image = await pdf.render(1, 1000) // { base64, width, height }
//   pdf.close()

export type PdfFailure = 'password' | 'invalid' | 'timeout' | 'unavailable';

export class PdfError extends Error {
  constructor(
    readonly reason: PdfFailure,
    detail?: string,
  ) {
    super(detail ? `PDF ${reason}: ${detail}` : `PDF ${reason}`);
  }
}

export type RenderedPage = { base64: string; width: number; height: number };

export type OpenPdf = {
  pages: number;
  render: (page: number, width: number, quality?: number) => Promise<RenderedPage>;
  close: () => void;
};

// The package's class type (generic, defaulting to never-props) doesn't fit JSX with a ref: the
// same component, typed with the one method used here
type WebViewHandle = { injectJavaScript: (code: string) => void };
const WebView = NativeWebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebViewHandle> }>;

const BOOT_MS = 30_000;
const OPEN_MS = 25_000;
const RENDER_MS = 25_000;
const CHUNK = 512 * 1024; // the PDF reaches the WebView in parts of 512 KB (as base64)
const ASSET_MS = 20_000; // reading one of pdf.js's files from the app

// Android's WebView (Chromium), as robust as it can be made without a device to try it on:
// - pdf.js runs on the page itself, with no Worker: a module Worker started from a blob: URL is
//   the part most likely to fail silently there (the document would never open)
// - images decoded by pdf.js itself and drawn on a plain canvas (no ImageDecoder, no
//   OffscreenCanvas, which depend on the GPU of each phone)
// - pages never larger than 5 MP or 4096 px a side: a canvas over the limit of the phone stays
//   blank without an error
// - the scripts and the drawn pages cross the bridge in parts of 256 KB, never in one huge string
// - the page has a real (never contacted) https origin instead of the opaque one of
//   loadDataWithBaseURL(""), so its blob: URLs are same-origin
// iOS keeps exactly what it had (a module Worker, no limits, one message per page).
const ANDROID = Platform.OS === 'android';
const BOOT_OPTIONS = ANDROID
  ? { mainThread: true, safeImages: true, maxPixels: 5_000_000, maxSide: 4096, partSize: 256 * 1024 }
  : {};
const SOURCE_PART = 256 * 1024;
const ANDROID_BASE_URL = 'https://sottomano.invalid/';
// Android: the page reads nothing from the phone or the network, everything arrives through
// injectJavaScript (on iOS these stay the defaults)
const ANDROID_WEBVIEW = {
  allowFileAccess: false,
  allowFileAccessFromFileURLs: false,
  allowUniversalAccessFromFileURLs: false,
  mixedContentMode: 'never',
  cacheEnabled: false,
  domStorageEnabled: false,
} as const;

type Message =
  | { type: 'ready' }
  | { type: 'bootError'; message: string }
  | { type: 'opened'; id: string; pages: number }
  | { type: 'openError'; id: string; reason: 'password' | 'invalid' }
  | { type: 'pagePart'; id: string; job: number; data: string }
  | { type: 'page'; id: string; job: number; data: string; width: number; height: number }
  | { type: 'renderError'; id: string; job: number; message?: string }
  | { type: 'log'; level: 'error' | 'warn'; message: string };

type Waiter = {
  resolve: (message: Message) => void;
  reject: (error: PdfError) => void;
  timer: ReturnType<typeof setTimeout>;
};

// ---- The link with the mounted WebView ----

let inject: ((code: string) => void) | null = null;
let booted: Promise<void> | null = null;
let onHostReady: (() => void) | null = null;
const waiters = new Map<string, Waiter>();
const pageParts = new Map<string, string[]>(); // render key → the parts of its JPEG received so far
let lane: Promise<unknown> = Promise.resolve(); // one step at a time in the WebView
let nextId = 0;
let nextJob = 0;
// Every document opened gets an id never used before, by this run of the JavaScript or by an
// earlier one (a reload keeps nothing, but a page that outlived it must not mistake an id): each
// request and each answer carries the document id (and the job of a page), and an answer that
// matches no request still waiting is dropped
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

function call(name: string, ...args: (string | number | object)[]): void {
  inject?.(`window.${name}(${args.map((a) => JSON.stringify(a)).join(',')}); true;`);
}

function waitFor(key: string, ms: number): Promise<Message> {
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      resolve,
      reject,
      timer: setTimeout(() => {
        // Only its own entry: a newer request with the same key (a second boot) keeps waiting
        if (waiters.get(key) === waiter) {
          waiters.delete(key);
          pageParts.delete(key);
        }
        console.warn(`[pdf] ${key}: no answer within ${ms / 1000} s`);
        reject(new PdfError('timeout', key));
      }, ms),
    };
    waiters.set(key, waiter);
  });
}

function settle(key: string, message: Message): void {
  const waiter = waiters.get(key);
  pageParts.delete(key);
  if (!waiter) return; // too late: the caller already gave up
  waiters.delete(key);
  clearTimeout(waiter.timer);
  waiter.resolve(message);
}

// The WebView went away (its process was ended by iOS, or the host unmounted): every pending
// step fails and the next request starts pdf.js again
function reset(): void {
  booted = null;
  pageParts.clear();
  for (const [key, waiter] of waiters) {
    clearTimeout(waiter.timer);
    waiter.reject(new PdfError('unavailable'));
    waiters.delete(key);
  }
}

function onMessage(event: WebViewMessageEvent): void {
  let message: Message;
  try {
    message = JSON.parse(event.nativeEvent.data) as Message;
  } catch {
    return;
  }
  switch (message.type) {
    case 'ready':
    case 'bootError':
      return settle('boot', message);
    case 'opened':
    case 'openError':
      return settle(`open:${message.id}`, message);
    case 'pagePart': {
      const key = `render:${message.id}:${message.job}`;
      if (!waiters.has(key)) return;
      const parts = pageParts.get(key) ?? [];
      parts.push(message.data);
      pageParts.set(key, parts);
      return;
    }
    case 'page': {
      const key = `render:${message.id}:${message.job}`;
      const parts = pageParts.get(key);
      return settle(key, parts ? { ...message, data: message.data + parts.join('') } : message);
    }
    case 'renderError':
      return settle(`render:${message.id}:${message.job}`, message);
    case 'log':
      // In the system log of release builds too (adb logcat -s ReactNativeJS); a plain log, not a
      // warning: pdf.js reports many harmless things (and "fake worker" is expected on Android)
      console.log(`[pdf.js ${message.level}] ${message.message}`);
      return;
  }
}

// A file of pdf.js inside the app, as a local file: in release builds Android keeps it in the APK
// (res/raw), and downloadAsync copies it into the cache first. A limit, so it can never hang.
async function assetFile(module: number): Promise<File> {
  const local = (async () => {
    const asset = await Asset.fromModule(module).downloadAsync();
    const uri = asset.localUri;
    if (!uri || !uri.startsWith('file:')) throw new PdfError('unavailable', `asset not local: ${uri ?? asset.uri}`);
    const file = new File(uri);
    if (!file.exists || file.size === 0) throw new PdfError('unavailable', `asset missing: ${uri}`);
    return file;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PdfError('timeout', 'asset')), ASSET_MS);
  });
  try {
    return await Promise.race([local, limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function assetText(module: number): Promise<string> {
  return (await assetFile(module)).text();
}

async function assetBase64(module: number): Promise<string> {
  return (await assetFile(module)).base64();
}

// Starts pdf.js the first time it is needed (fonts and decoders first, then the library)
function boot(): Promise<void> {
  if (booted) return booted;
  const run = (async () => {
    if (!inject) {
      // The host mounts with the app: wait for it a moment
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new PdfError('unavailable')), BOOT_MS);
        onHostReady = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    for (const [name, module] of [...Object.entries(PDFJS_FONTS), ...Object.entries(PDFJS_WASM)]) {
      call('__file', name, await assetBase64(module));
    }
    const [library, worker] = await Promise.all([assetText(PDFJS_LIBRARY), assetText(PDFJS_WORKER)]);
    const answer = waitFor('boot', BOOT_MS);
    if (ANDROID) {
      for (const [name, text] of [['library', library], ['worker', worker]] as const) {
        for (let start = 0; start < text.length; start += SOURCE_PART) {
          call('__source', name, text.slice(start, start + SOURCE_PART));
        }
      }
      call('__boot', '', '', BOOT_OPTIONS);
    } else {
      call('__boot', library, worker, BOOT_OPTIONS);
    }
    const message = await answer;
    if (message.type !== 'ready') {
      throw new PdfError('unavailable', message.type === 'bootError' ? message.message : message.type);
    }
  })();
  booted = run;
  run.catch((error: unknown) => {
    console.warn(`[pdf] pdf.js did not start: ${String(error)}`);
    if (booted === run) booted = null; // tries again on the next request (not a newer start)
  });
  return run;
}

// Runs `step` after the previous one finished (whatever its outcome)
function inLane<T>(step: () => Promise<T>): Promise<T> {
  const run = lane.then(step, step);
  lane = run.catch(() => undefined);
  return run;
}

// Opens a PDF file (file:// URI). Rejects with PdfError: 'password', 'invalid', 'timeout', 'unavailable'.
export async function openPdf(uri: string): Promise<OpenPdf> {
  await boot();
  const id = `${RUN}-${++nextId}`;
  const base64 = await new File(uri).base64();
  const message = await inLane(async () => {
    // A clean slot, the parts in order, then the open with the length they must add up to: the
    // page opens exactly the bytes of this file, or answers 'invalid'
    call('__begin', id);
    for (let start = 0; start < base64.length; start += CHUNK) {
      call('__chunk', id, base64.slice(start, start + CHUNK));
    }
    const answer = waitFor(`open:${id}`, OPEN_MS);
    call('__open', id, base64.length);
    return answer;
  });
  if (message.type === 'openError') throw new PdfError(message.reason);
  if (message.type !== 'opened' || message.id !== id) throw new PdfError('invalid');

  let closed = false;
  return {
    pages: message.pages,
    render: (page, width, quality = 0.85) =>
      inLane(async () => {
        if (closed) throw new PdfError('unavailable');
        const job = ++nextJob;
        const answer = waitFor(`render:${id}:${job}`, RENDER_MS);
        call('__render', id, job, page, Math.round(width), quality);
        const result = await answer;
        if (result.type !== 'page') {
          throw new PdfError('invalid', result.type === 'renderError' ? result.message : result.type);
        }
        if (result.id !== id || result.job !== job) throw new PdfError('invalid', 'answer of another request');
        if (!result.data) throw new PdfError('invalid', 'empty page');
        return { base64: result.data, width: result.width, height: result.height };
      }),
    close: () => {
      if (closed) return;
      closed = true;
      call('__close', id);
    },
  };
}

// One image of a PDF made lighter in the same WebView (Invia, "Peso massimo"): the JPEG of the
// image as it is in the PDF ('jpeg', decoded there) or its RGB pixels at the output size ('rgb'),
// drawn at outWidth × outHeight and returned (base64) as a JPEG, or as grey pixels for a soft
// mask (mode). One at a time in the lane; its own id and job, so an answer of another request
// is refused.
export type ImageToEncode = {
  kind: 'jpeg' | 'rgb';
  base64: string;
  width: number; // size of what is sent
  height: number;
  outWidth: number;
  outHeight: number;
  quality: number; // 0–1
  mode: 'jpeg' | 'grayjpeg' | 'mask'; // a JPEG, a JPEG without colour, raw grey pixels (soft masks)
};

export async function encodeImage(input: ImageToEncode): Promise<string> {
  await boot();
  const id = `${RUN}-image-${++nextId}`;
  return inLane(async () => {
    const job = ++nextJob;
    call('__begin', id);
    for (let start = 0; start < input.base64.length; start += CHUNK) {
      call('__chunk', id, input.base64.slice(start, start + CHUNK));
    }
    const answer = waitFor(`render:${id}:${job}`, RENDER_MS);
    call(
      '__image',
      id,
      job,
      input.kind,
      input.width,
      input.height,
      input.outWidth,
      input.outHeight,
      input.quality,
      input.base64.length,
      input.mode,
    );
    const result = await answer;
    if (result.type !== 'page') {
      throw new PdfError('invalid', result.type === 'renderError' ? result.message : result.type);
    }
    if (result.id !== id || result.job !== job) throw new PdfError('invalid', 'answer of another request');
    if (!result.data || result.width !== input.outWidth || result.height !== input.outHeight) {
      throw new PdfError('invalid', 'image not encoded');
    }
    return result.data;
  });
}

// The hidden WebView, mounted once at the root of the app. Never visible, never touchable,
// hidden from VoiceOver.
export function PdfRendererHost() {
  const ref = useRef<WebViewHandle>(null);
  const [generation, setGeneration] = useState(0);

  // The page is loaded only after onLoadEnd: calls before that would be lost
  useEffect(() => {
    return () => {
      inject = null;
      reset();
    };
  }, [generation]);

  return (
    <View
      style={[styles.hidden, ANDROID && styles.hiddenAndroid]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <WebView
        key={generation}
        ref={ref}
        source={ANDROID ? { html: RENDERER_HTML, baseUrl: ANDROID_BASE_URL } : { html: RENDERER_HTML }}
        originWhitelist={['*']}
        {...(ANDROID && ANDROID_WEBVIEW)}
        onMessage={onMessage}
        onLoadEnd={() => {
          inject = (code) => ref.current?.injectJavaScript(code);
          const ready = onHostReady;
          onHostReady = null;
          ready?.();
        }}
        // iOS ended the WebView (memory): start again with a new one
        onContentProcessDidTerminate={() => {
          reset();
          setGeneration((g) => g + 1);
        }}
        // Android: the renderer process crashed or was killed (memory). Handling it keeps the app
        // alive; then the same restart as on iOS, so the next PDF doesn't time out.
        onRenderProcessGone={(event) => {
          console.warn(`[pdf] WebView renderer gone (crash: ${String(event.nativeEvent.didCrash)})`);
          reset();
          setGeneration((g) => g + 1);
        }}
        onError={(event) => console.warn(`[pdf] WebView error: ${event.nativeEvent.description}`)}
        javaScriptEnabled
        scrollEnabled={false}
        style={styles.web}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    left: -10,
    top: -10,
    opacity: 0,
    overflow: 'hidden',
  },
  // Android: inside the screen and not fully transparent, so the WebView is never treated as
  // off-screen (paused); 1 px at 1 % is still invisible
  hiddenAndroid: {
    left: 0,
    top: 0,
    opacity: 0.01,
  },
  web: {
    width: 1,
    height: 1,
    backgroundColor: 'transparent',
  },
});
