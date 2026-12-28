// Camera and crop for photo lab entry. The camera frame lives only in a canvas
// in this page's memory: it is never put in an <img>, a URL, the gallery,
// storage or a request, and discard() wipes it as soon as the labs are read.

let stream = null;
const video = document.createElement('video');
video.setAttribute('playsinline', ''); video.muted = true; video.className = 'cam';
const canvas = document.createElement('canvas'); canvas.className = 'crop';
// Square guide over the live camera view. Lab results on a screen usually fit a square,
// so the crop box starts on the same square and the empty space around it is cut off.
const guide = document.createElement('div'); guide.className = 'guide'; guide.setAttribute('aria-hidden', 'true');
const GUIDE = 1;        // the square spans the photo's short side, so only the long side is trimmed
let fromCamera = false;
let frame = null;       // ImageData of the captured photo
let sel = null;         // crop rectangle in frame pixels {x0,y0,x1,y1}
let drag = null;

export const cameraSupported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
export const videoEl = () => video;
export const canvasEl = () => canvas;
export const hasFrame = () => !!frame;
export const guideEl = () => guide;
/** True when the crop box started on the camera's square guide. */
export const startedOnSquare = () => fromCamera;

/** Places the square guide over the picture part of the video element (it may be letterboxed). */
export function positionGuide() {
  const vw = video.videoWidth, vh = video.videoHeight, r = video.getBoundingClientRect();
  if (!vw || !vh || !r.width) { guide.style.display = 'none'; return; }
  const k = Math.min(r.width / vw, r.height / vh), cw = vw * k, ch = vh * k;
  const side = GUIDE * Math.min(cw, ch);
  Object.assign(guide.style, { display: 'block', width: side + 'px', height: side + 'px',
    left: (r.width - side) / 2 + 'px', top: (r.height - side) / 2 + 'px' });
}
video.addEventListener('loadedmetadata', positionGuide);
video.addEventListener('resize', positionGuide);
window.addEventListener('resize', positionGuide);

export async function openCamera() {
  stopCamera();
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
  });
  video.srcObject = stream;
  await video.play();
  positionGuide();
}

export function stopCamera() {
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null;
  video.srcObject = null;
}

/** Grabs the current camera frame into memory and turns the camera off. */
export function capture() {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) throw new Error('The camera is not ready yet');
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, w, h);
  frame = ctx.getImageData(0, 0, w, h);
  c.width = c.height = 0;
  stopCamera();
  startCrop(true);
}

/** Loads a picked image file (for trying the feature on a computer). The file is only read, not kept. */
export async function fromFile(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0); bmp.close();
  frame = ctx.getImageData(0, 0, c.width, c.height);
  c.width = c.height = 0;
  startCrop(false);
}

function startCrop(square) {
  fromCamera = square;
  sel = square ? squareBox(frame.width, frame.height) : { x0: 0, y0: 0, x1: frame.width, y1: frame.height };
  canvas.width = frame.width; canvas.height = frame.height;
  draw();
}

function draw() {
  if (!frame) return;
  const ctx = canvas.getContext('2d');
  ctx.putImageData(frame, 0, 0);
  const { x0, y0, x1, y1 } = norm(sel);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(0, 0, canvas.width, y0);
  ctx.fillRect(0, y1, canvas.width, canvas.height - y1);
  ctx.fillRect(0, y0, x0, y1 - y0);
  ctx.fillRect(x1, y0, canvas.width - x1, y1 - y0);
  ctx.strokeStyle = '#4fd1c5'; ctx.lineWidth = Math.max(3, canvas.width / 300);
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
}

const norm = r => ({ x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1) });
function toFrame(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(canvas.width, (e.clientX - r.left) * canvas.width / r.width)),
    y: Math.max(0, Math.min(canvas.height, (e.clientY - r.top) * canvas.height / r.height)),
  };
}
// Drag across the photo to box the lab values (and leave the patient banner out).
canvas.addEventListener('pointerdown', e => {
  if (!frame) return;
  canvas.setPointerCapture(e.pointerId);
  const p = toFrame(e); drag = p;
  sel = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }; draw();
  e.preventDefault();
});
canvas.addEventListener('pointermove', e => {
  if (!drag) return;
  const p = toFrame(e); sel = { x0: drag.x, y0: drag.y, x1: p.x, y1: p.y }; draw();
});
const endDrag = () => {
  if (!drag) return;
  drag = null;
  const r = norm(sel);
  // A tap, or a box too small to hold text, means "use the whole photo".
  if (r.x1 - r.x0 < 40 || r.y1 - r.y0 < 20) sel = { x0: 0, y0: 0, x1: frame.width, y1: frame.height };
  draw();
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

export function resetCrop() { if (frame) { sel = { x0: 0, y0: 0, x1: frame.width, y1: frame.height }; draw(); } }

/** The boxed part of the photo as { data, width, height, photoSide } (photoSide: the whole photo's long side). */
export function croppedImage() {
  const { x0, y0, x1, y1 } = norm(sel);
  const x = Math.round(x0), y = Math.round(y0), w = Math.round(x1 - x0), h = Math.round(y1 - y0);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let r = 0; r < h; r++) out.set(frame.data.subarray(((y + r) * frame.width + x) * 4, ((y + r) * frame.width + x + w) * 4), r * w * 4);
  return { data: out, width: w, height: h, photoSide: Math.max(frame.width, frame.height) };
}

/** Wipes the photo from memory and turns the camera off. */
export function discard() {
  stopCamera();
  if (frame) frame.data.fill(0);
  frame = null; sel = null; drag = null; fromCamera = false;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
}

/** The centred square that the camera guide shows, in frame pixels. */
export function squareBox(w, h) {
  const side = Math.round(GUIDE * Math.min(w, h)), x0 = Math.round((w - side) / 2), y0 = Math.round((h - side) / 2);
  return { x0, y0, x1: x0 + side, y1: y0 + side };
}
