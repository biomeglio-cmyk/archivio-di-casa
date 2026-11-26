// The page that runs pdf.js inside a hidden WebView, fully offline: pdf.js, its worker, the
// standard fonts and the image decoders arrive from the app (local assets, never a CDN) and are
// started from blob: URLs. The app calls the functions below with injected JavaScript; the page
// answers with postMessage (JSON):
//   __file(name, base64)                      a font or decoder pdf.js may ask for
//   __source(name, part)                      Android: pdf.js ('library', 'worker') in parts
//   __boot(librarySource, workerSource, options) → { type: 'ready' } | { type: 'bootError', message }
//   __begin(id)                               a new, empty slot for a PDF
//   __chunk(id, base64Part)                   the PDF arrives in parts (big files)
//   __open(id, length)                        → { type: 'opened', id, pages } | { type: 'openError', id, reason }
//   __render(id, job, page, width, quality)   → { type: 'page', id, job, data, width, height } | { type: 'renderError', id, job, message }
//   __close(id)
// With options.partSize the JPEG arrives first as { type: 'pagePart', id, job, data } messages and
// 'page' carries no data. Errors and pdf.js warnings arrive as { type: 'log', level, message }.
// options (Android; iOS passes {} and keeps the defaults):
//   mainThread   pdf.js runs without a separate worker (its "fake worker", on this page)
//   safeImages   no ImageDecoder / OffscreenCanvas: images decoded by pdf.js itself, plain canvas
//   maxPixels, maxSide  a page is drawn smaller than asked rather than on a canvas too big to draw
//   partSize     the JPEG is sent in parts of this many characters
// reason: 'password' (protected) or 'invalid' (damaged, not a PDF). Nothing is ever shown on
// screen and nothing leaves the phone.

// Small stand-ins for what older iOS versions lack (pdf.js 6 needs them; iOS 17.4+ has them).
// In a string: the worker gets them too.
const POLYFILLS = `
if (!Promise.withResolvers) {
  Promise.withResolvers = function () {
    var resolve, reject;
    var promise = new Promise(function (a, b) { resolve = a; reject = b; });
    return { promise: promise, resolve: resolve, reject: reject };
  };
}
if (!ArrayBuffer.prototype.transferToFixedLength) {
  ArrayBuffer.prototype.transferToFixedLength = ArrayBuffer.prototype.transfer = function (length) {
    length = length === undefined ? this.byteLength : length;
    var copy = new ArrayBuffer(length);
    new Uint8Array(copy).set(new Uint8Array(this, 0, Math.min(length, this.byteLength)));
    return copy;
  };
}
`;

export const RENDERER_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body>
<script>
${POLYFILLS}
// A hidden WebView may never get animation frames: pdf.js continues its drawing with timers instead
window.requestAnimationFrame = function (callback) { return setTimeout(function () { callback(Date.now()); }, 0); };
window.cancelAnimationFrame = function (id) { clearTimeout(id); };
(function () {
  var WORKER_PRELUDE = ${JSON.stringify(POLYFILLS)};
  var lib = null;
  var files = {};
  var parts = {};
  var docs = {};
  var sources = {};
  var options = {};
  var logs = 0;
  function send(message) {
    window.ReactNativeWebView.postMessage(JSON.stringify(message));
  }
  // Errors and warnings reach the app's log (adb logcat on Android): a failure is never silent
  function log(level, parts) {
    if (logs >= 200) return;
    logs++;
    var text = Array.prototype.map.call(parts, function (part) {
      if (part && part.stack) return String(part.stack);
      if (part && part.message) return String(part.message);
      try { return typeof part === 'string' ? part : JSON.stringify(part); } catch (e) { return String(part); }
    }).join(' ');
    try { send({ type: 'log', level: level, message: text.slice(0, 600) }); } catch (e) {}
  }
  ['error', 'warn'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      log(level, arguments);
      if (original) original.apply(console, arguments);
    };
  });
  var originalLog = console.log;
  console.log = function () {
    // pdf.js prints its warnings with console.log ("Warning: …")
    if (typeof arguments[0] === 'string' && arguments[0].indexOf('Warning') === 0) log('warn', arguments);
    if (originalLog) originalLog.apply(console, arguments);
  };
  window.addEventListener('error', function (event) {
    log('error', [event.message || 'error', (event.filename || '') + ':' + (event.lineno || 0), event.error || '']);
  });
  window.addEventListener('unhandledrejection', function (event) {
    log('error', ['unhandled rejection', event.reason]);
  });
  function reasonOf(error) {
    return String((error && (error.message || error.name)) || error || 'unknown');
  }
  function blobUrl(source) {
    return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  }
  function bytes(base64) {
    var binary = atob(base64);
    var out = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  // Fonts and decoders come from the app, never from the network
  function LocalData() {
    this.fetch = function (request) {
      var data = files[request.filename];
      return data ? Promise.resolve(bytes(data)) : Promise.reject(new Error('missing ' + request.filename));
    };
  }
  window.__file = function (name, base64) { files[name] = base64; };
  window.__source = function (name, part) { (sources[name] = sources[name] || []).push(part); };
  function source(given, name) {
    var text = given || (sources[name] || []).join('');
    delete sources[name];
    return text;
  }
  window.__boot = function (librarySource, workerSource, bootOptions) {
    options = bootOptions || {};
    var library = source(librarySource, 'library');
    var worker = WORKER_PRELUDE + source(workerSource, 'worker');
    import(blobUrl(library)).then(function (module) {
      lib = module;
      if (options.mainThread) {
        // No Worker at all: pdf.js finds its worker code here and runs it on this page
        return import(blobUrl(worker)).then(function (workerModule) {
          globalThis.pdfjsWorker = workerModule;
        });
      }
      lib.GlobalWorkerOptions.workerPort = new Worker(blobUrl(worker), { type: 'module' });
    }).then(function () {
      send({ type: 'ready' });
    }, function (error) {
      log('error', ['boot failed', error]);
      send({ type: 'bootError', message: reasonOf(error) });
    });
  };
  window.__begin = function (id) {
    parts[id] = [];
    if (docs[id]) docs[id].destroy();
    delete docs[id];
  };
  // Parts only for a slot that was begun: nothing left over is ever added to another PDF
  window.__chunk = function (id, part) { if (parts[id]) parts[id].push(part); };
  window.__open = function (id, length) {
    var data;
    try {
      var base64 = (parts[id] || []).join('');
      if (typeof length === 'number' && base64.length !== length) throw new Error('received ' + base64.length + ' of ' + length);
      data = bytes(base64);
    } catch (error) {
      log('error', ['open: the PDF did not arrive whole', error]);
      data = null;
    }
    delete parts[id];
    if (!lib || !data) return send({ type: 'openError', id: id, reason: 'invalid' });
    var task;
    try {
      task = lib.getDocument({
        data: data,
        isEvalSupported: false,
        useSystemFonts: false,
        useWorkerFetch: false,
        BinaryDataFactory: LocalData,
        standardFontDataUrl: 'local:fonts/',
        wasmUrl: 'local:wasm/',
        disableWorkerRendering: true,
        stopAtErrors: false,
        isImageDecoderSupported: options.safeImages ? false : undefined,
        isOffscreenCanvasSupported: options.safeImages ? false : undefined,
      });
    } catch (error) {
      log('error', ['open failed', error]);
      return send({ type: 'openError', id: id, reason: 'invalid' });
    }
    // A protected PDF: no prompt, only the answer "password"
    task.onPassword = function () {
      send({ type: 'openError', id: id, reason: 'password' });
      task.destroy();
    };
    task.promise.then(function (doc) {
      docs[id] = doc;
      send({ type: 'opened', id: id, pages: doc.numPages });
    }, function (error) {
      var name = error && error.name;
      if (name !== 'PasswordException') log('error', ['open failed', error]);
      send({ type: 'openError', id: id, reason: name === 'PasswordException' ? 'password' : 'invalid' });
    });
  };
  // The scale of a page: "width" px wide, but never a canvas over the limits (too big a canvas
  // is drawn blank without any error)
  function scaleFor(base, width) {
    var scale = width / base.width;
    var w = base.width * scale;
    var h = base.height * scale;
    if (options.maxPixels && w * h > options.maxPixels) scale *= Math.sqrt(options.maxPixels / (w * h));
    var side = Math.max(base.width, base.height) * scale;
    if (options.maxSide && side > options.maxSide) scale *= options.maxSide / side;
    return scale;
  }
  function renderFailed(id, job, error) {
    log('error', ['render failed', error]);
    send({ type: 'renderError', id: id, job: job, message: reasonOf(error) });
  }
  window.__render = function (id, job, pageNumber, width, quality) {
    var doc = docs[id];
    if (!doc) return renderFailed(id, job, 'document not open');
    doc.getPage(pageNumber).then(function (page) {
      var base = page.getViewport({ scale: 1 });
      var viewport = page.getViewport({ scale: scaleFor(base, width) });
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      var context = canvas.getContext('2d');
      if (!context) throw new Error('no canvas context ' + canvas.width + 'x' + canvas.height);
      // White paper under the page: a JPEG has no transparency
      context.fillStyle = '#FFFFFF';
      context.fillRect(0, 0, canvas.width, canvas.height);
      return page.render({ canvasContext: context, canvas: canvas, viewport: viewport }).promise.then(function () {
        var url = canvas.toDataURL('image/jpeg', quality);
        var size = { width: canvas.width, height: canvas.height };
        page.cleanup();
        // Frees the canvas memory at once (iOS limits the total of canvases)
        canvas.width = 0;
        canvas.height = 0;
        // A canvas the system could not allocate gives "data:," instead of an image
        if (url.indexOf('data:image/') !== 0 || url.length < 100) throw new Error('empty canvas ' + size.width + 'x' + size.height);
        var data = url.slice(url.indexOf(',') + 1);
        if (options.partSize) {
          for (var start = 0; start < data.length; start += options.partSize) {
            send({ type: 'pagePart', id: id, job: job, data: data.slice(start, start + options.partSize) });
          }
          data = '';
        }
        send({ type: 'page', id: id, job: job, data: data, width: size.width, height: size.height });
      });
    }).catch(function (error) {
      renderFailed(id, job, error);
    });
  };
  // One image of a PDF made lighter (the size limit of the send sheet), sent in parts
  // like a PDF (__begin, __chunk): kind 'jpeg' = the JPEG of the image as it is in the PDF,
  // decoded here; kind 'rgb' = its pixels, 3 bytes each, already at the output size. Drawn at
  // outWidth × outHeight and answered, bound to id and job like a page: mode 'jpeg' a JPEG of that
  // quality, 'grayjpeg' the same without colour, 'mask' the raw grey pixels (1 byte each, base64)
  // of a soft mask.
  function sendJpeg(id, job, canvas, quality, mode) {
    if (mode === 'mask') return sendMask(id, job, canvas);
    if (mode === 'grayjpeg') {
      var gc = canvas.getContext('2d');
      // Keeps the light of every pixel and drops its colour
      gc.globalCompositeOperation = 'saturation';
      gc.fillStyle = '#808080';
      gc.fillRect(0, 0, canvas.width, canvas.height);
      gc.globalCompositeOperation = 'source-over';
    }
    var url = canvas.toDataURL('image/jpeg', quality);
    var size = { width: canvas.width, height: canvas.height };
    canvas.width = 0;
    canvas.height = 0;
    if (url.indexOf('data:image/') !== 0 || url.length < 100) throw new Error('empty canvas ' + size.width + 'x' + size.height);
    var data = url.slice(url.indexOf(',') + 1);
    if (options.partSize) {
      for (var start = 0; start < data.length; start += options.partSize) {
        send({ type: 'pagePart', id: id, job: job, data: data.slice(start, start + options.partSize) });
      }
      data = '';
    }
    send({ type: 'page', id: id, job: job, data: data, width: size.width, height: size.height });
  }
  function sendMask(id, job, canvas) {
    var w = canvas.width;
    var h = canvas.height;
    var rgba = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    canvas.width = 0;
    canvas.height = 0;
    var binary = '';
    var chunk = [];
    for (var i = 0; i < rgba.length; i += 4) {
      chunk.push(rgba[i]);
      if (chunk.length === 8192) {
        binary += String.fromCharCode.apply(null, chunk);
        chunk = [];
      }
    }
    if (chunk.length) binary += String.fromCharCode.apply(null, chunk);
    var data = btoa(binary);
    if (options.partSize) {
      for (var start = 0; start < data.length; start += options.partSize) {
        send({ type: 'pagePart', id: id, job: job, data: data.slice(start, start + options.partSize) });
      }
      data = '';
    }
    send({ type: 'page', id: id, job: job, data: data, width: w, height: h });
  }
  // Large reductions in halves first: one big step loses detail on some WebViews
  function drawScaled(source, width, height, outWidth, outHeight) {
    var current = source;
    var w = width;
    var h = height;
    while (w > outWidth * 2 && h > outHeight * 2) {
      var half = document.createElement('canvas');
      var hw = Math.max(outWidth, Math.round(w / 2));
      var hh = Math.max(outHeight, Math.round(h / 2));
      // Never a canvas over the limits of the phone (Android): smaller, not blank
      var fit = 1;
      if (options.maxPixels && hw * hh > options.maxPixels) fit = Math.sqrt(options.maxPixels / (hw * hh));
      if (options.maxSide && Math.max(hw, hh) * fit > options.maxSide) fit = options.maxSide / Math.max(hw, hh);
      half.width = Math.max(outWidth, Math.floor(hw * fit));
      half.height = Math.max(outHeight, Math.floor(hh * fit));
      var hc = half.getContext('2d');
      if (!hc) break;
      hc.imageSmoothingEnabled = true;
      hc.imageSmoothingQuality = 'high';
      hc.drawImage(current, 0, 0, w, h, 0, 0, half.width, half.height);
      if (current !== source) current.width = 0;
      current = half;
      w = half.width;
      h = half.height;
    }
    var canvas = document.createElement('canvas');
    canvas.width = outWidth;
    canvas.height = outHeight;
    var context = canvas.getContext('2d');
    if (!context) throw new Error('no canvas context ' + outWidth + 'x' + outHeight);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(current, 0, 0, w, h, 0, 0, outWidth, outHeight);
    if (current !== source) current.width = 0;
    return canvas;
  }
  window.__image = function (id, job, kind, width, height, outWidth, outHeight, quality, length, mode) {
    var base64 = (parts[id] || []).join('');
    delete parts[id];
    try {
      if (base64.length !== length) throw new Error('image received ' + base64.length + ' of ' + length);
      // A canvas over the limits of the phone stays blank without an error (Android): refused, the
      // app tries again at half the size
      if ((options.maxPixels && outWidth * outHeight > options.maxPixels) || (options.maxSide && Math.max(outWidth, outHeight) > options.maxSide)) {
        throw new Error('image too large for this phone: ' + outWidth + 'x' + outHeight);
      }
      if (kind === 'jpeg') {
        var image = new Image();
        image.onload = function () {
          try {
            if (image.naturalWidth !== width || image.naturalHeight !== height) {
              throw new Error('image is ' + image.naturalWidth + 'x' + image.naturalHeight + ', not ' + width + 'x' + height);
            }
            sendJpeg(id, job, drawScaled(image, width, height, outWidth, outHeight), quality, mode);
          } catch (error) {
            renderFailed(id, job, error);
          }
          image.src = '';
        };
        image.onerror = function () { renderFailed(id, job, 'image not decoded'); };
        image.src = 'data:image/jpeg;base64,' + base64;
        return;
      }
      var rgb = bytes(base64);
      base64 = '';
      if (rgb.length !== outWidth * outHeight * 3) throw new Error('pixels ' + rgb.length + ' for ' + outWidth + 'x' + outHeight);
      var canvas = document.createElement('canvas');
      canvas.width = outWidth;
      canvas.height = outHeight;
      var context = canvas.getContext('2d');
      if (!context) throw new Error('no canvas context ' + outWidth + 'x' + outHeight);
      var pixels = context.createImageData(outWidth, outHeight);
      var out = pixels.data;
      for (var i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
        out[j] = rgb[i];
        out[j + 1] = rgb[i + 1];
        out[j + 2] = rgb[i + 2];
        out[j + 3] = 255;
      }
      context.putImageData(pixels, 0, 0);
      sendJpeg(id, job, canvas, quality, mode);
    } catch (error) {
      renderFailed(id, job, error);
    }
  };
  window.__close = function (id) {
    var doc = docs[id];
    delete docs[id];
    delete parts[id];
    if (doc) doc.destroy();
  };
})();
</script>
</body></html>`;
