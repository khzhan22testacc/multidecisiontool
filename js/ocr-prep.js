// Image clean-up shared by both OCR engines. Pure functions on RGBA images
// ({ data, width, height }); nothing here touches the DOM, storage or network.

/** Grey levels (0–255) as a Float32Array. */
export function toGray({ data, width, height }) {
  const g = new Float32Array(width * height);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  return g;
}

/**
 * Estimates how far the text lines are tilted, in degrees (positive means the
 * lines rise to the right). A phone held a little crooked tilts every row, and
 * a tilted row can be paired with the next row's value.
 */
export function estimateSkew(img, maxDeg = 8) {
  // Work on a copy about 700 px wide.
  const s = Math.min(1, 700 / img.width);
  const w = Math.max(1, Math.round(img.width * s)), h = Math.max(1, Math.round(img.height * s));
  const g = toGray(scaleNearest(img, w, h));
  // "Ink" = pixels far from their local average, so it works for dark and light screens.
  const ii = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += g[y * w + x]; ii[(y + 1) * (w + 1) + x + 1] = ii[y * (w + 1) + x + 1] + row; }
  }
  const R = 12, ink = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - R), xb = Math.min(w, x + R + 1), ya = Math.max(0, y - R), yb = Math.min(h, y + R + 1);
      const sum = ii[yb * (w + 1) + xb] - ii[ya * (w + 1) + xb] - ii[yb * (w + 1) + xa] + ii[ya * (w + 1) + xa];
      const mean = sum / ((xb - xa) * (yb - ya));
      if (Math.abs(g[y * w + x] - mean) > 30) ink.push(x, y);
    }
  }
  if (ink.length < 200) return 0;
  const score = deg => {
    const a = deg * Math.PI / 180, sin = Math.sin(a), cos = Math.cos(a);
    const off = w + h, hist = new Float64Array(2 * off + 1);
    for (let i = 0; i < ink.length; i += 2) hist[Math.round(ink[i + 1] * cos + ink[i] * sin) + off]++;
    let s2 = 0; for (const v of hist) s2 += v * v;
    return s2;
  };
  let best = 0, bs = -1;
  for (let d = -maxDeg; d <= maxDeg + 1e-9; d += 0.5) { const v = score(d); if (v > bs) { bs = v; best = d; } }
  const c = best;
  for (let d = c - 0.5; d <= c + 0.5 + 1e-9; d += 0.1) { const v = score(d); if (v > bs) { bs = v; best = d; } }
  return Math.round(best * 10) / 10;
}

/** Rotates by `deg` degrees (positive = counter-clockwise on screen), growing the canvas; new corners are white. */
export function rotate(img, deg) {
  if (Math.abs(deg) < 0.15) return img;
  const a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const { data, width: W, height: H } = img;
  const w = Math.ceil(Math.abs(W * cos) + Math.abs(H * sin)), h = Math.ceil(Math.abs(W * sin) + Math.abs(H * cos));
  const out = new Uint8ClampedArray(w * h * 4).fill(255);
  const cx = W / 2, cy = H / 2, ox = w / 2, oy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Inverse map: destination pixel -> source position.
      const dx = x + 0.5 - ox, dy = y + 0.5 - oy;
      const sx = dx * cos - dy * sin + cx - 0.5, sy = dx * sin + dy * cos + cy - 0.5;
      if (sx < 0 || sy < 0 || sx > W - 1 || sy > H - 1) continue;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
      const ax = sx - x0, ay = sy - y0, o = (y * w + x) * 4;
      const p = (y0 * W + x0) * 4, q = (y0 * W + x1) * 4, r = (y1 * W + x0) * 4, t = (y1 * W + x1) * 4;
      for (let k = 0; k < 3; k++) {
        out[o + k] = (data[p + k] * (1 - ax) + data[q + k] * ax) * (1 - ay) + (data[r + k] * (1 - ax) + data[t + k] * ax) * ay;
      }
    }
  }
  return { data: out, width: w, height: h };
}

/** Straightens the image if its text is tilted. */
export function deskew(img) {
  const angle = estimateSkew(img);
  return { img: rotate(img, -angle), angle };
}

export function scaleNearest({ data, width: W, height: H }, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(H - 1, Math.floor((y + 0.5) * H / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(W - 1, Math.floor((x + 0.5) * W / w)), s = (sy * W + sx) * 4, o = (y * w + x) * 4;
      out[o] = data[s]; out[o + 1] = data[s + 1]; out[o + 2] = data[s + 2]; out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * Black text on white for Tesseract: enlarges small photos, flips light-on-dark
 * screens, and thresholds each pixel against its neighbourhood (Sauvola), which
 * copes with glare and the stripes a camera picks up from a monitor.
 */
export function binarize(img, { targetWidth = 2000, window = 31, k = 0.25, gray = false, flat = false } = {}) {
  const s = Math.max(1, Math.min(3, targetWidth / img.width));
  const w = Math.round(img.width * s), h = Math.round(img.height * s);
  const src = s > 1 ? scaleBilinear(img, w, h) : img;
  const g = toGray(src);
  // Light text on a dark screen: invert so text is dark.
  const sorted = Float32Array.from(g.filter((_, i) => i % 7 === 0)).sort();
  if (sorted[sorted.length >> 1] < 110) for (let i = 0; i < g.length; i++) g[i] = 255 - g[i];
  if (flat) {
    // Flatten the background: soften the camera's stripes, then divide each pixel by
    // its neighbourhood's brightness so the screen reads as white and text as dark.
    boxBlur(g, w, h, 1); boxBlur(g, w, h, 1);
    const bg = Float32Array.from(g);
    const R = Math.max(15, Math.round(Math.max(w, h) / 12));
    boxBlur(bg, w, h, R); boxBlur(bg, w, h, R);
    const out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < g.length; i++) {
      const v = Math.max(0, Math.min(255, 255 * (g[i] / Math.max(1, bg[i] * 1.08))));
      const c = v > 235 ? 255 : v < 20 ? 0 : (v - 20) * 255 / 215;
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = c; out[i * 4 + 3] = 255;
    }
    return pad({ data: out, width: w, height: h }, Math.round(h * 0.04) + 16, s);
  }
  if (gray) {
    // Grey only: stretch contrast (1st–99th percentile) and stop there.
    const lo = sorted[Math.floor(sorted.length * 0.01)], hi = sorted[Math.floor(sorted.length * 0.99)];
    const inv = sorted[sorted.length >> 1] < 110;
    const a = inv ? 255 - hi : lo, b = inv ? 255 - lo : hi, out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < g.length; i++) {
      const v = Math.max(0, Math.min(255, (g[i] - a) * 255 / Math.max(1, b - a)));
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255;
    }
    return pad({ data: out, width: w, height: h }, Math.round(h * 0.04) + 16, s);
  }
  const W1 = w + 1, ii = new Float64Array(W1 * (h + 1)), i2 = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let r = 0, r2 = 0;
    for (let x = 0; x < w; x++) {
      const v = g[y * w + x]; r += v; r2 += v * v;
      ii[(y + 1) * W1 + x + 1] = ii[y * W1 + x + 1] + r; i2[(y + 1) * W1 + x + 1] = i2[y * W1 + x + 1] + r2;
    }
  }
  const R = window >> 1, out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - R), yb = Math.min(h, y + R + 1);
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - R), xb = Math.min(w, x + R + 1), n = (xb - xa) * (yb - ya);
      const sum = ii[yb * W1 + xb] - ii[ya * W1 + xb] - ii[yb * W1 + xa] + ii[ya * W1 + xa];
      const sq = i2[yb * W1 + xb] - i2[ya * W1 + xb] - i2[yb * W1 + xa] + i2[ya * W1 + xa];
      const m = sum / n, sd = Math.sqrt(Math.max(0, sq / n - m * m));
      const v = g[y * w + x] < m * (1 + k * (sd / 128 - 1)) ? 0 : 255;
      const o = (y * w + x) * 4; out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h, scale: s };
}

export function scaleBilinear(img, w, h) {
  const { data, width: W, height: H } = img, out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(H - 1, Math.max(0, (y + 0.5) * H / h - 0.5)), y0 = Math.floor(fy), y1 = Math.min(H - 1, y0 + 1), ay = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(W - 1, Math.max(0, (x + 0.5) * W / w - 0.5)), x0 = Math.floor(fx), x1 = Math.min(W - 1, x0 + 1), ax = fx - x0;
      const a = (y0 * W + x0) * 4, b = (y0 * W + x1) * 4, c = (y1 * W + x0) * 4, d = (y1 * W + x1) * 4, o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) out[o + k] = (data[a + k] * (1 - ax) + data[b + k] * ax) * (1 - ay) + (data[c + k] * (1 - ax) + data[d + k] * ax) * ay;
      out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/** White border around a grey image: Tesseract misreads text that touches the edge. Boxes come back offset by `border`. */
function pad(img, border, scale) {
  const w = img.width + 2 * border, h = img.height + 2 * border, out = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < img.height; y++) out.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), ((y + border) * w + border) * 4);
  return { data: out, width: w, height: h, scale, border };
}

/** In-place box blur of a grey Float32Array (radius r), separable, edges clamped. */
function boxBlur(g, w, h, r) {
  const tmp = new Float32Array(Math.max(w, h)), n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let sum = 0; const o = y * w;
    for (let x = -r; x <= r; x++) sum += g[o + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[x] = sum / n;
      sum += g[o + Math.min(w - 1, x + r + 1)] - g[o + Math.max(0, x - r)];
    }
    for (let x = 0; x < w; x++) g[o + x] = tmp[x];
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -r; y <= r; y++) sum += g[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      tmp[y] = sum / n;
      sum += g[Math.min(h - 1, y + r + 1) * w + x] - g[Math.max(0, y - r) * w + x];
    }
    for (let y = 0; y < h; y++) g[y * w + x] = tmp[y];
  }
}

/** Area-average downscale (each output pixel is the mean of the source pixels it covers). */
export function scaleArea(img, w, h) {
  const { data, width: W, height: H } = img;
  if (w >= W && h >= H) return img;
  const out = new Uint8ClampedArray(w * h * 4), acc = new Float64Array(w * 3), cnt = new Float64Array(w);
  const xmap = new Int32Array(W); for (let x = 0; x < W; x++) xmap[x] = Math.min(w - 1, Math.floor(x * w / W));
  let oy = 0;
  for (let y = 0; y < H; y++) {
    const ty = Math.min(h - 1, Math.floor(y * h / H));
    if (ty !== oy) { flush(oy); oy = ty; }
    for (let x = 0; x < W; x++) {
      const t = xmap[x], s = (y * W + x) * 4;
      acc[t * 3] += data[s]; acc[t * 3 + 1] += data[s + 1]; acc[t * 3 + 2] += data[s + 2]; cnt[t]++;
    }
  }
  flush(oy);
  return { data: out, width: w, height: h };
  function flush(row) {
    for (let x = 0; x < w; x++) {
      const o = (row * w + x) * 4, c = cnt[x] || 1;
      out[o] = acc[x * 3] / c; out[o + 1] = acc[x * 3 + 1] / c; out[o + 2] = acc[x * 3 + 2] / c; out[o + 3] = 255;
      acc[x * 3] = acc[x * 3 + 1] = acc[x * 3 + 2] = 0; cnt[x] = 0;
    }
  }
}

/** Softens the fine stripes (moire) a camera picks up from a monitor: a light blur of radius r. */
export function smooth(img, r) {
  if (r < 1) return img;
  const { width: w, height: h } = img, out = new Uint8ClampedArray(img.data), ch = new Float32Array(w * h);
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < w * h; i++) ch[i] = img.data[i * 4 + k];
    boxBlur(ch, w, h, r); boxBlur(ch, w, h, r);
    for (let i = 0; i < w * h; i++) out[i * 4 + k] = ch[i];
  }
  return { data: out, width: w, height: h };
}

/**
 * Clean-up applied before either reader: soften stripes, shrink to at most `maxSide`, straighten.
 * `photoSide` is the long side of the whole camera photo the image was cut from; a big
 * camera photo of a monitor has stripes to soften, a screenshot or small image does not.
 */
export function prepare(img, maxSide = 1600, photoSide = Math.max(img.width, img.height)) {
  let out = smooth(img, isCameraPhoto(photoSide) ? Math.round(photoSide / 1600) : 0);
  const s = Math.min(1, maxSide / Math.max(out.width, out.height));
  if (s < 1) out = scaleArea(out, Math.round(out.width * s), Math.round(out.height * s));
  return deskew(out).img;
}

/** True for a full-resolution camera photo (where a monitor shows stripes), false for small images. */
export function isCameraPhoto(photoSide) { return photoSide >= 1600; }
