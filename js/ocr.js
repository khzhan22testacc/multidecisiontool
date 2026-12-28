// Photo lab entry: runs one of two on-device OCR engines on a photo held in
// memory, then keeps only the lab values. Nothing here writes to storage or
// contacts another site; the engines and models come from this app's origin.
import { prepare, binarize, isCameraPhoto } from './ocr-prep.js';
import { boxesToLines, parseLabLines } from './labtext.js';

export const ENGINES = {
  paddle: { label: 'PaddleOCR', size: 'about 30 MB' },
  tesseract: { label: 'Tesseract', size: 'about 7 MB' },
};
const ENGINE_KEY = 'imcalc.ocrEngine'; // engine name only; no patient data
export function getEngine() {
  // Tesseract is the default: it reads plain comma-separated lab text best. PaddleOCR is better on tables.
  try { const e = localStorage.getItem(ENGINE_KEY); return e === 'paddle' || e === 'both' ? e : 'tesseract'; } catch { return 'tesseract'; }
}
export function setEngine(e) { try { localStorage.setItem(ENGINE_KEY, e); } catch { /* private mode */ } }

const MAX_SIDE = 1600; // larger photos are softened and scaled down first; text stays readable

// ---------- PaddleOCR (in its own worker)
let paddleWorker = null, nextId = 1;
const pending = new Map();
function paddle() {
  if (!paddleWorker) {
    paddleWorker = new Worker(new URL('./ocr-paddle-worker.js', import.meta.url), { type: 'module' });
    paddleWorker.onmessage = ({ data }) => {
      const p = pending.get(data.id); if (!p) return;
      pending.delete(data.id);
      data.ok ? p.resolve(data) : p.reject(new Error(data.error));
    };
    paddleWorker.onerror = e => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'OCR worker failed to start'));
      pending.clear(); paddleWorker = null;
    };
  }
  return paddleWorker;
}
function callPaddle(msg, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    paddle().postMessage({ ...msg, id }, transfer);
  });
}
async function readPaddle(img) {
  const copy = new Uint8ClampedArray(img.data);   // transferred to the worker, then gone from here
  const r = await callPaddle({ type: 'read', buffer: copy.buffer, width: img.width, height: img.height }, [copy.buffer]);
  return r.boxes;
}

// ---------- Tesseract (tesseract.js runs its own worker)
let tessWorker = null;
async function tesseract() {
  if (tessWorker) return tessWorker;
  const base = new URL('../vendor/tesseract/', import.meta.url).href;
  const { default: T } = await import('../vendor/tesseract/tesseract.esm.min.js');
  const w = await T.createWorker('eng', 1, {
    workerPath: new URL('./tess-worker.js', import.meta.url).href, corePath: base, langPath: base,
    workerBlobURL: false, gzip: true, cacheMethod: 'none',   // no IndexedDB copy; the service worker caches the files
  });
  await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
  tessWorker = w;
  return w;
}
async function readTesseract(img, camera) {
  const w = await tesseract();
  // A camera photo of a screen has uneven light and stripes: flatten the background to white.
  const bin = binarize(img, camera ? { flat: true } : { gray: true });
  const canvas = new OffscreenCanvas(bin.width, bin.height);
  canvas.getContext('2d').putImageData(new ImageData(bin.data, bin.width, bin.height), 0, 0);
  const { data } = await w.recognize(canvas, {}, { blocks: true, text: false });
  bin.data.fill(0); canvas.width = canvas.height = 0;
  const out = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) {
    const o = bin.border || 0;
    out.push({ text: l.text.replace(/\n/g, ' '), x0: (l.bbox.x0 - o) / bin.scale, y0: (l.bbox.y0 - o) / bin.scale,
      x1: (l.bbox.x1 - o) / bin.scale, y1: (l.bbox.y1 - o) / bin.scale });
  }
  return out;
}

/**
 * Reads lab values from an RGBA image. The caller should drop the image afterwards.
 * @param {'paddle'|'tesseract'} engine
 * @returns {Promise<{values: ReturnType<typeof parseLabLines>, ms: number, rows: number}>}
 */
export async function readLabs(engine, image) {
  const t0 = performance.now();
  const photoSide = image.photoSide || Math.max(image.width, image.height);
  const img = prepare(image, MAX_SIDE, photoSide);
  const boxes = engine === 'tesseract' ? await readTesseract(img, isCameraPhoto(photoSide)) : await readPaddle(img);
  img.data.fill(0);
  const lines = boxesToLines(boxes);
  const values = parseLabLines(lines);
  // The OCR text itself (which may include a name or MRN) is not returned.
  return { values, ms: Math.round(performance.now() - t0), rows: lines.length };
}

/** Both engines on the same photo: agreeing values are kept as found, disagreements are flagged. */
export async function readLabsBoth(image) {
  const p = await readLabs('paddle', image);
  const t = await readLabs('tesseract', image);
  const byId = new Map();
  for (const v of p.values) byId.set(v.id, { ...v, by: 'both', other: null });
  for (const v of t.values) {
    const e = byId.get(v.id);
    if (!e) { byId.set(v.id, { ...v, by: 'tesseract', ok: false, note: ['Only Tesseract found this', v.note].filter(Boolean).join('. ') }); continue; }
    if (e.value !== v.value) {
      e.ok = false; e.other = v.value;
      e.note = [`PaddleOCR read ${e.value}, Tesseract read ${v.value}`, e.note].filter(Boolean).join('. ');
    } else if ((e.ok || e.softOnly) && (v.ok || v.softOnly)) {
      // Both readers got the same number and neither saw a real problem (only a misread
      // name or a missing space), so the agreement is enough to tick it.
      e.ok = true; e.note = '';
    } else if (!v.ok && e.ok) { e.ok = false; e.note = v.note; }
  }
  for (const e of byId.values()) {
    if (e.by === 'both' && !t.values.some(v => v.id === e.id)) {
      e.by = 'paddle';
      e.note = ['Only PaddleOCR found this', e.note].filter(Boolean).join('. ');
    }
  }
  return { values: [...byId.values()], ms: p.ms + t.ms, msPaddle: p.ms, msTesseract: t.ms,
    countPaddle: p.values.length, countTesseract: t.values.length };
}

/** Releases the engines (frees their memory). */
export async function unload() {
  if (paddleWorker) { paddleWorker.terminate(); paddleWorker = null; }
  if (tessWorker) { const w = tessWorker; tessWorker = null; try { await w.terminate(); } catch { /* gone */ } }
}
