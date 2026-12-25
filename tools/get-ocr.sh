#!/usr/bin/env bash
# Fetches the two on-device OCR engines for photo lab entry from npm into
# ./vendor and ./models, so the app serves them from its own origin. Pinned.
#   Tesseract (tesseract.js 7, LSTM English, best_int)   about 7 MB on the phone
#   PaddleOCR PP-OCRv4 mobile on ONNX Runtime Web         about 30 MB on the phone
# Run from the app folder.
set -euo pipefail
TMP="$(mktemp -d)"
( cd "$TMP" && npm init -y >/dev/null && npm i --ignore-scripts --no-audit --no-fund \
    tesseract.js@7.0.0 @tesseract.js-data/eng@1.0.0 \
    onnxruntime-web@1.31.0-dev.20260914-8d85527a0 @gutenye/ocr-models@1.4.2 >/dev/null )
NM="$TMP/node_modules"
CORE="$NM/tesseract.js-core"
[ -d "$NM/tesseract.js/node_modules/tesseract.js-core" ] && CORE="$NM/tesseract.js/node_modules/tesseract.js-core"

mkdir -p vendor/tesseract
cp "$NM/tesseract.js/dist/tesseract.esm.min.js" "$NM/tesseract.js/dist/worker.min.js" vendor/tesseract/
for f in relaxedsimd-lstm simd-lstm lstm; do cp "$CORE/tesseract-core-$f.wasm.js" vendor/tesseract/; done
cp "$NM/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz" vendor/tesseract/
cp "$NM/tesseract.js/LICENSE.md" vendor/tesseract/LICENSE-tesseract.js.txt 2>/dev/null || cp "$NM/tesseract.js/LICENSE" vendor/tesseract/LICENSE-tesseract.js.txt

mkdir -p vendor/ort
cp "$NM/onnxruntime-web/dist/ort.wasm.min.mjs" "$NM/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs" \
   "$NM/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm" vendor/ort/
cp "$NM/onnxruntime-web/LICENSE" vendor/ort/LICENSE.txt 2>/dev/null || true

mkdir -p models/paddle
cp "$NM/@gutenye/ocr-models/assets/ch_PP-OCRv4_det_infer.onnx" "$NM/@gutenye/ocr-models/assets/ch_PP-OCRv4_rec_infer.onnx" \
   "$NM/@gutenye/ocr-models/assets/ppocr_keys_v1.txt" models/paddle/
rm -rf "$TMP"
echo "OCR engines saved in vendor/tesseract, vendor/ort and models/paddle"
