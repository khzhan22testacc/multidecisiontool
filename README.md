# IMcalc

Clinical decision tools for internal medicine, built to run as a standalone app on an Android phone.

Pick several tools, enter each shared value once (by voice, by typing a phrase, or field by field), and read every score on one screen.

## What is in it

39 tools, grouped by system. Tap ☆ on any tool to pin it to a Favourites section at the top, with a one-tap "Select all".

- Cardiology: Framingham (with CCS family-history adjustment), HEART, CHA2DS2-VASc with CHADS-65, HAS-BLED, MAP
- Thrombosis: Wells PE, PERC, Wells DVT
- Respirology and sepsis: CURB-65, qSOFA, PaO2/FiO2
- GI and hepatology: Glasgow-Blatchford, MELD-Na and MELD 3.0, Child-Pugh, FIB-4, R factor
- Kidney: CKD-EPI 2021 eGFR, Cockcroft-Gault, KDIGO CKD staging, KFRE 4- and 8-variable (North American calibration), FENa, FEurea, urea:creatinine (BUN:Cr), Mehran
- Acid–base: anion gap, delta gap and delta ratio, Winters, acid–base compensation, urine anion gap, serum osmolality
- Electrolytes and fluids: corrected calcium, glucose-corrected sodium, free water deficit, sodium deficit with Adrogué-Madias (both from glucose-corrected sodium), maintenance fluids
- Body weight: ideal body weight (Devine), adjusted body weight
- Rheumatology: GCA Probability Score (GCAPS)

Units are SI (µmol/L, mmol/L, g/L; urine creatinine in mmol/L; ACR in mg/mmol).

### Notes on specific tools
- Sodium deficit needs glucose and works from glucose-corrected sodium (Hillier, 2.4 mmol/L per 5.6 mmol/L of glucose above 5.6), the same factor as the corrected sodium tool. Free water deficit uses it too when glucose is entered.
- GCA uses the Southend GCA Probability Score (Laskou 2019). The Ing logistic model was not used because its published coefficients do not reproduce the paper's own examples.
- KFRE, CKD staging and Mehran compute eGFR from creatinine with CKD-EPI 2021 (Mehran's original used MDRD).

## Put it on a phone

The app is a Progressive Web App. It must be served over HTTPS once, after which it installs to the home screen and runs with no connection.

1. Create a GitHub repository and push this folder to the `main` branch.
2. In the repository, open Settings, then Pages, and set Source to "GitHub Actions". The included workflow runs the tests, downloads the speech and photo-reading engines and models and publishes the site. Changing the Source does not publish by itself: push a commit or run "Deploy to GitHub Pages" from the Actions tab afterwards. If the site serves only the plain repository files, voice entry and photo entry fail to load because `vendor/` and `models/` are missing.
3. On the phone, open the Pages address in Chrome, then menu, then "Add to Home screen" (or "Install app").
4. Open the app once while online and tap Start voice entry once, so the voice engine and model (about 43 MB) are stored. From then on it works in airplane mode.

To host it elsewhere, run `./tools/get-vendor.sh`, `./tools/get-model.sh` and `./tools/get-ocr.sh` once in this folder and upload everything to any static HTTPS host.

To try it on a computer: `./tools/get-vendor.sh`, `./tools/get-model.sh`, `./tools/get-ocr.sh`, then `python3 -m http.server 8000`, then open http://localhost:8000.

## Privacy design

- Patient values exist only in the memory of the open screen. They are not written to localStorage, IndexedDB, cookies, the URL or the service-worker cache. "New patient" or closing the app erases them.
- The only things saved between sessions are the lists of ticked and starred (favourite) tools.
- Speech recognition (Vosk for guided entry, Whisper for sentence dictation) runs in WebAssembly on the phone. The browser's built-in speech recognition is deliberately not used, because on Android it sends audio to Google.
- The page carries a Content-Security-Policy that allows connections to its own origin only. The speech worker additionally refuses any request to another origin, and remote model loading is switched off.
- No analytics, no fonts or scripts from other sites, no accounts.
- Audio is held in memory for one dictation and then dropped.

One thing outside the app's control: the phone's keyboard may learn typed text, as it does in any app.

## How voice entry works

### Guided entry (main mode)
Tap **Start voice entry**. The app highlights each blank field your selected tools need, one at a time, and you say the value.

- Numbers the way you'd say them: "one twenty five", "one hundred and twenty five", "one oh five", "seven point four", "point nine", "twelve hundred".
- Commands: "skip" or "next", "back", "clear", "stop" or "done". The Back, Skip and Stop buttons do the same.
- Yes/No fields: say "yes" or "no". Multiple-choice fields: say the option number shown. Sex: "male" or "female".
- A value outside the plausible range is kept but flagged, and the app stays on that field so you can say it again or "next" to keep it.
- Every field stays editable by hand, including while voice entry is running. Fields you fill by hand are skipped.
- The mic button beside any field records just that one value.

Speech recognition is Vosk (Kaldi) with the small English model, running in WebAssembly on the phone. It is restricted to number words and the commands above, so it cannot output anything else, and it shows the words live as you speak. A short pause ends a value; phrases split by a brief pause ("one ... twenty five") are joined.

### Sentence dictation (secondary)
"Or dictate a full sentence instead" opens free dictation ("sodium 125, ALP 130, BP 110 over 70") using Whisper tiny on the phone, read by a rule-based parser (`js/parser.js`). It only loads if you use it. For better accuracy, switch to Whisper base (about 77 MB): `./tools/get-model.sh Xenova/whisper-base.en` and change `MODEL_ID` in `js/stt-worker.js`. In the GitHub workflow, add `Xenova/whisper-base.en` after `get-model.sh`.

## Photo of lab values

On the Values screen, **Take a photo of lab values** opens the camera. Point it at the lab results on a computer screen, capture, then drag a box around the values (leave the patient banner out). The app reads the box on the phone and lists every lab it recognised with a tick box and an editable value. Nothing fills in until you tap **Fill**.

- **Reader:** Tesseract (default, best for plain lab text such as "k 4.3, na 136, vbg ph 7.5"), PaddleOCR (best for lab tables and dark screens) or Both. Both runs the two engines and unticks any value they disagree on, which is handy for comparing them.
- **Plain text:** comma- or space-separated items work, including names wrapped onto the next line. Gas values after "VBG" or "venous" on the same line (pH, pCO2) are offered unticked, because the app's gas fields are arterial; a venous pO2 is ignored, and an ABG on the same screen wins.
- **Unticked rows need a look:** values outside the plausible range, a decimal point the app had to put back (photos often turn 1.6 into 16), names it read with a typo, a name and number that ran together, "<" or ">" results, US units, a lab read twice with different numbers, and labs your selected tools don't use.
- **What it reads:** only the labs in `js/variables.js`, matched by the names in `SCREEN_NAMES` in `js/labtext.js` (Na, Hgb, Creat, T.Bili, Alk Phos and so on). It takes the first result after the name and skips reference ranges and flags. Ionized calcium, HbA1c, CA 19-9 and similar are skipped on purpose. Potassium has no field in the app yet, so it is ignored.
- **Or use an image file** lets you try it on a computer with a screenshot.

Privacy, in addition to the list above:
- The photo is a camera frame drawn into a canvas in page memory. It is never written to the gallery, storage, an `<img>`, a URL or a request. Only the boxed part is passed to the reader, the full frame is wiped before reading starts, and the boxed part is wiped right after.
- The OCR text itself (which could include a name or MRN if it was in the box) is not shown or kept. Only matched lab values come out of `js/labtext.js`.
- Both engines and their models are served from the app's own origin. The page's Content-Security-Policy blocks requests to other sites, and because that policy does not reach inside workers, both reader workers also refuse any request to another origin (`js/ocr-paddle-worker.js`, `js/tess-worker.js`). Nothing in the photo path sends data anywhere; the only requests are downloads of the engine files the first time.
- Many hospitals restrict photographing EMR screens with personal phones even when nothing leaves the device, so check your hospital's policy before using this with real patients.

Engines (`tools/get-ocr.sh`, run by the GitHub workflow):
- PaddleOCR PP-OCRv4 mobile detection and recognition (ONNX, from `@gutenye/ocr-models`) on ONNX Runtime Web, in `js/ocr-paddle.js` and `js/ocr-paddle-worker.js`. About 30 MB on first use.
- Tesseract 5 LSTM through tesseract.js 7, English `best_int`. About 7 MB on first use.
- Shared clean-up in `js/ocr-prep.js`: tilt correction, and for Tesseract grey contrast stretching and enlargement.

### Downloads on first use
- Guided entry: about 43 MB (engine plus model), stored on the phone after the first use.
- Sentence dictation: about 68 MB, only if used.
- Photo of lab values: about 30 MB for PaddleOCR or 7 MB for Tesseract, only if used.

## Code layout

- `js/variables.js`: canonical variables (label, unit, plausible range, spoken names). Owned globally.
- `js/scores.js`: scoring rules. Each score lists the variable ids it needs and a `compute` function.
- `js/engine.js`: works out the de-duplicated input list for the selected scores and evaluates them.
- `js/parser.js`: dictation text to values.
- `js/voice.js`, `js/vosk-worker.js`, `js/mic-worklet.js`, `js/spoken.js`: guided voice entry (Vosk, number words, commands).
- `js/speech.js`, `js/stt-worker.js`: sentence dictation with on-device Whisper.
- `js/photo.js`, `js/ocr.js`, `js/ocr-prep.js`, `js/ocr-paddle.js`, `js/ocr-paddle-worker.js`, `js/labtext.js`: photo lab entry.
- `js/app.js`: interface.
- `sw.js`: offline cache. Change `CACHE` to a new name whenever you publish an update.
- `tests/run.mjs`: `node tests/run.mjs` checks every formula and the parser.

To add a score, add any new variables to `variables.js`, add one entry to `scores.js`, and add a test.

## Limits

- Decision support for trained clinicians. Not a medical device. Confirm inputs and apply clinical judgment.
- Yes/No items default to No. Each result lists every component so you can see what was counted.
- HAS-BLED's stroke item reuses the "prior stroke, TIA or systemic embolism" answer from CHA2DS2-VASc.
