// PaddleOCR worker. Receives one image (RGBA pixels) at a time, returns text
// boxes, keeps nothing. Models load from this app's own origin only.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { createPaddle } from './ocr-paddle.js';

// Same rule as the speech worker: refuse any request to another origin.
const realFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url, self.location.href);
  if (url.origin !== self.location.origin) return Promise.reject(new Error('Blocked request to another origin'));
  return realFetch(input, init);
};

if (self.navigator && self.navigator.sendBeacon) self.navigator.sendBeacon = () => false;
self.WebSocket = undefined;

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;

let ready = null;
async function load() {
  const get = async (p, kind) => {
    const r = await fetch(new URL(p, import.meta.url));
    if (!r.ok) throw new Error(`HTTP error ${r.status} for ${p}`);
    return kind === 'text' ? r.text() : new Uint8Array(await r.arrayBuffer());
  };
  const [det, rec, keys] = await Promise.all([
    get('../models/paddle/ch_PP-OCRv4_det_infer.onnx'),
    get('../models/paddle/ch_PP-OCRv4_rec_infer.onnx'),
    get('../models/paddle/ppocr_keys_v1.txt', 'text'),
  ]);
  return createPaddle(ort, { det, rec, keys }, { pad: 0.1 });
}

self.onmessage = async ({ data: msg }) => {
  try {
    if (msg.type === 'load') { ready = ready || load(); await ready; self.postMessage({ id: msg.id, ok: true }); return; }
    if (msg.type === 'read') {
      ready = ready || load();
      const engine = await ready;
      const img = { data: new Uint8ClampedArray(msg.buffer), width: msg.width, height: msg.height };
      const boxes = await engine.read(img);
      img.data.fill(0);
      self.postMessage({ id: msg.id, ok: true, boxes });
    }
  } catch (e) {
    ready = null;
    self.postMessage({ id: msg.id, ok: false, error: String(e && e.message || e) });
  }
};
