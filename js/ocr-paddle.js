// PaddleOCR (PP-OCRv4 mobile) text detection + recognition on ONNX Runtime.
// Pure functions: no DOM, no network. The caller passes in the ONNX Runtime
// module and the model bytes, so the same code runs in the browser worker and
// in the Node tests.
//
// Image format everywhere: { data: Uint8ClampedArray (RGBA), width, height }.

const DET_MAX_SIDE = 1280;   // longest side fed to the detector (multiple of 32)
const DET_THRESH = 0.3;      // pixel probability threshold (PaddleOCR default)
const BOX_THRESH = 0.5;      // mean probability a box needs to be kept
const UNCLIP_RATIO = 1.6;    // how far to grow each shrunk text region
const REC_HEIGHT = 48;
const REC_MAX_WIDTH = 1600;

/** Character table: index 0 is the CTC blank, the last index is a space. */
export function parseKeys(text) {
  const keys = text.split(/\r?\n/);
  if (keys.length && keys[keys.length - 1] === '') keys.pop();
  return ['', ...keys, ' '];
}

// The model reads Chinese too. Restricting the decoder to the characters a lab
// screen uses stops look-alike Chinese characters from replacing digits.
const ALLOWED = /^[\x20-\x7e\u00b5\u03bc\u00d7\u00b0\u2070-\u2079\u00b9\u00b2\u00b3]$/;
export function allowedMask(chars) {
  const m = new Uint8Array(chars.length);
  for (let i = 1; i < chars.length; i++) m[i] = ALLOWED.test(chars[i]) ? 1 : 0;
  m[0] = 1;
  return m;
}

export async function createPaddle(ort, { det, rec, keys }, tune = {}) {
  const cfg = { detMaxSide: DET_MAX_SIDE, unclip: UNCLIP_RATIO, pad: 0.15, ...tune };
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const detS = await ort.InferenceSession.create(det, opts);
  const recS = await ort.InferenceSession.create(rec, opts);
  const chars = parseKeys(keys);
  const mask = allowedMask(chars);
  return {
    /** @returns {Promise<{text:string, conf:number, x0:number, y0:number, x1:number, y1:number}[]>} */
    async read(img) {
      const boxes = await detect(ort, detS, img, cfg);
      const out = [];
      for (const b of boxes) {
        const r = await recognize(ort, recS, img, b, chars, mask, cfg);
        if (r.text.trim()) out.push({ ...b, text: r.text, conf: r.conf });
      }
      return out;
    },
    release() { detS.release?.(); recS.release?.(); },
  };
}

// ---------- detection (DB)
export async function detect(ort, session, img, cfg = {}) {
  const { width: W, height: H } = img;
  const s = Math.min(1, (cfg.detMaxSide || DET_MAX_SIDE) / Math.max(W, H));
  const w = Math.max(32, Math.round(W * s / 32) * 32);
  const h = Math.max(32, Math.round(H * s / 32) * 32);
  const src = resizeRGBA(img, w, h);
  // PaddleOCR feeds BGR with ImageNet mean/std applied in that channel order.
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const t = new Float32Array(3 * w * h), n = w * h;
  for (let i = 0; i < n; i++) {
    const r = src.data[i * 4], g = src.data[i * 4 + 1], b = src.data[i * 4 + 2];
    t[i] = (b / 255 - mean[0]) / std[0];
    t[n + i] = (g / 255 - mean[1]) / std[1];
    t[2 * n + i] = (r / 255 - mean[2]) / std[2];
  }
  const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, h, w]) };
  const res = await session.run(feeds);
  const prob = res[session.outputNames[0]].data; // [1,1,h,w]
  return dbBoxes(prob, w, h, cfg.unclip || UNCLIP_RATIO).map(b => ({
    x0: Math.max(0, Math.floor(b.x0 * W / w)), y0: Math.max(0, Math.floor(b.y0 * H / h)),
    x1: Math.min(W, Math.ceil(b.x1 * W / w)), y1: Math.min(H, Math.ceil(b.y1 * H / h)),
  })).filter(b => b.x1 - b.x0 >= 4 && b.y1 - b.y0 >= 4);
}

/** Connected regions of the probability map, as grown axis-aligned boxes. */
export function dbBoxes(prob, w, h, unclip = UNCLIP_RATIO) {
  const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), boxes = [];
  for (let start = 0; start < w * h; start++) {
    if (seen[start] || prob[start] < DET_THRESH) continue;
    let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, sum = 0, cnt = 0;
    stack[sp++] = start; seen[start] = 1;
    while (sp) {
      const p = stack[--sp], x = p % w, y = (p - x) / w;
      sum += prob[p]; cnt++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of nb) if (q >= 0 && !seen[q] && prob[q] >= DET_THRESH) { seen[q] = 1; stack[sp++] = q; }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (Math.min(bw, bh) < 3 || sum / cnt < BOX_THRESH) continue;
    // DB shrinks text regions when training; grow back by area * ratio / perimeter.
    const d = (bw * bh * unclip) / (2 * (bw + bh));
    boxes.push({ x0: x0 - d, y0: y0 - d, x1: x1 + 1 + d, y1: y1 + 1 + d });
  }
  return boxes;
}

// ---------- recognition (CTC)
export async function recognize(ort, session, img, box0, chars, mask, cfg = {}) {
  // A little extra margin above and below keeps small marks such as decimal points.
  const p = (box0.y1 - box0.y0) * (cfg.pad ?? 0.15);
  const box = { x0: Math.max(0, box0.x0 - p / 2), x1: Math.min(img.width, box0.x1 + p / 2),
    y0: Math.max(0, box0.y0 - p), y1: Math.min(img.height, box0.y1 + p) };
  const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
  const w = Math.min(REC_MAX_WIDTH, Math.max(16, Math.ceil(REC_HEIGHT * bw / bh)));
  const crop = resizeRGBA(img, w, REC_HEIGHT, box);
  const t = new Float32Array(3 * w * REC_HEIGHT), n = w * REC_HEIGHT;
  for (let i = 0; i < n; i++) {
    const c0 = cfg.rgb ? 0 : 2, c2 = cfg.rgb ? 2 : 0;
    t[i] = crop.data[i * 4 + c0] / 127.5 - 1;
    t[n + i] = crop.data[i * 4 + 1] / 127.5 - 1;
    t[2 * n + i] = crop.data[i * 4 + c2] / 127.5 - 1;
  }
  const res = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, REC_HEIGHT, w]) });
  const out = res[session.outputNames[0]];
  const [, T, C] = out.dims;
  return ctcDecode(out.data, T, C, chars, mask);
}

export function ctcDecode(data, T, C, chars, mask) {
  let text = '', prev = -1, confSum = 0, confN = 0;
  for (let t = 0; t < T; t++) {
    let best = 0, bv = -Infinity, total = 0, max = -Infinity;
    const o = t * C;
    for (let c = 0; c < C; c++) if (data[o + c] > max) max = data[o + c];
    for (let c = 0; c < C; c++) {
      const v = data[o + c];
      total += Math.exp(v - max);
      if (mask[c] && v > bv) { bv = v; best = c; }
    }
    if (best !== 0 && best !== prev) {
      text += chars[best] || '';
      confSum += Math.exp(bv - max) / total; confN++;
    }
    prev = best;
  }
  return { text, conf: confN ? confSum / confN : 0 };
}

// ---------- image helpers
/** Bilinear resize of an RGBA image (or of the region `box` of it). */
export function resizeRGBA(img, w, h, box = null) {
  const { data, width: W, height: H } = img;
  const sx0 = box ? box.x0 : 0, sy0 = box ? box.y0 : 0;
  const sw = box ? box.x1 - box.x0 : W, sh = box ? box.y1 - box.y0 : H;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(H - 1, Math.max(0, sy0 + (y + 0.5) * sh / h - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(H - 1, y0 + 1), ay = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(W - 1, Math.max(0, sx0 + (x + 0.5) * sw / w - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(W - 1, x0 + 1), ax = fx - x0;
      const a = (y0 * W + x0) * 4, b = (y0 * W + x1) * 4, c = (y1 * W + x0) * 4, d = (y1 * W + x1) * 4;
      const o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        out[o + k] = (data[a + k] * (1 - ax) + data[b + k] * ax) * (1 - ay) + (data[c + k] * (1 - ax) + data[d + k] * ax) * ay;
      }
      out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}
