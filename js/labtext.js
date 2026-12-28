// Turns OCR output from a photo of a lab screen into lab values.
// Rule-based on purpose, like the dictation parser: it only keeps numbers that
// sit next to a known lab name, so it cannot make up a value, and anything else
// in the photo (names, MRNs, dates) is dropped here and never leaves this module.
import { VAR } from './variables.js';

// Names as they appear on lab screens, per variable. Longest match wins, so
// "urine sodium" beats "sodium". Matching is case-insensitive.
export const SCREEN_NAMES = {
  na: ['sodium', 'na', 'na+'],
  // Misreads of l as 1 or I, and o as 0, are listed too: monospace screen fonts make them common.
  cl: ['chloride', 'cl', 'cl-', 'ci', 'c1', 'ch1oride'],
  hco3: ['bicarbonate', 'bicarb', 'bicarbonate (total co2)', 'hco3', 'hco3-', 'hc03', 'total co2', 'tco2', 'tc02', 'co2', 'c02', 'co2 total'],
  urea: ['urea', 'bun', 'urea nitrogen'],
  cr: ['creatinine', 'creat', 'crea', 'cr', 'cre', 'creatinine serum'],
  glucose: ['glucose', 'glucose random', 'glucose fasting', 'random glucose', 'fasting glucose', 'glu', 'gluc', 'bg', 'cbg', 'poc glucose', 'g1ucose', 'gluc0se', 'g1u'],
  albumin: ['albumin', 'alb', 'albu', 'a1b', 'a1bumin', 'aib'],
  calcium: ['calcium', 'calcium total', 'total calcium', 'ca', 'ca total', 'ca++', 'tca'],
  bili: ['bilirubin', 'bilirubin total', 'total bilirubin', 'bili', 't bili', 'tbili', 't.bili', 'bili total', 'bilirubin, total'],
  inr: ['inr', 'pt inr', 'pt/inr'],
  alt: ['alt', 'alt (sgpt)', 'sgpt', 'alanine aminotransferase'],
  ast: ['ast', 'ast (sgot)', 'sgot', 'aspartate aminotransferase'],
  alp: ['alp', 'alk phos', 'alkaline phosphatase', 'alkp', 'alk. phos.', 'alk phosphatase', 'alkphos', 'alk'],
  plt: ['platelets', 'platelet', 'platelet count', 'plt', 'plts', 'plat', 'plats'],
  hb: ['hemoglobin', 'haemoglobin', 'hgb', 'hb', 'hg', 'hemo'],
  tc: ['total cholesterol', 'cholesterol', 'cholesterol total', 'chol'],
  hdl: ['hdl', 'hdl cholesterol', 'hdl-c', 'hdl chol'],
  measOsm: ['osmolality', 'serum osmolality', 'osmolality serum', 'osmo', 'osm', 'measured osmolality', '0sm', '0smo', '0smolality'],
  phos: ['phosphate', 'phosphorus', 'phos', 'po4', 'p04'],
  ck: ['ck', 'creatine kinase', 'cpk', 'ck total', 'ckt'],
  crp: ['crp', 'c-reactive protein', 'c reactive protein'],
  ph: ['ph', 'ph arterial', 'arterial ph'],
  pco2: ['pco2', 'paco2', 'pc02', 'pac02', 'pco2 arterial'],
  pao2: ['po2', 'pao2', 'p02', 'pa02', 'po2 arterial'],
  una: ['urine sodium', 'sodium urine', 'urine na', 'na urine', 'sodium, urine', 'sodium random urine'],
  uk: ['urine potassium', 'potassium urine', 'urine k', 'k urine', 'potassium, urine'],
  ucl: ['urine chloride', 'chloride urine', 'urine cl', 'cl urine', 'chloride, urine'],
  ucr: ['urine creatinine', 'creatinine urine', 'urine creat', 'creatinine, urine', 'creatinine random urine'],
  uurea: ['urine urea', 'urea urine', 'urea, urine'],
  acr: ['albumin creatinine ratio', 'albumin/creatinine ratio', 'acr', 'uacr', 'urine acr', 'microalbumin/creatinine ratio', 'alb/creat ratio'],
  usg: ['specific gravity', 'sg', 'urine specific gravity'],
};
// Names kept only so their numbers are not read as part of the item before them.
// No tool uses these values, so they are never offered.
export const IGNORED = new Set(['ck', 'usg']);

// Lines that look like a lab name but are a different test. They are skipped.
const NOT_THESE = [
  /ioni[sz]ed/, /\ba1c\b/, /hba1c/, /\bca\s*(19|125|15|27)\b/,
  /\bc1\s*(est|inh|q)/, /\bfree\b/, /\bdirect\b/, /\bconjugated\b/, /\bindirect\b/, /\bnon[- ]?hdl\b/, /\bldl\b/,
  /\bratio\b(?!.*(albumin|acr|alb))/,
];

// US units: values in these are not SI and are left unticked.
const NON_SI = /\bmg\s*\/\s*d[li]\b|\bg\s*\/\s*dl\b|\bmeq\b/;

const esc = s => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const NAMES = [];
for (const [id, list] of Object.entries(SCREEN_NAMES)) for (const n of list) NAMES.push([n, id]);
NAMES.sort((a, b) => b[0].length - a[0].length);
const NAME_ID = new Map(NAMES);
// A digit may touch a name ("Cl104"), because photos often lose the spaces; a letter may not.
const NAME_RE = new RegExp(`(?<![a-z])(${NAMES.map(n => esc(n[0]).replace(/ /g, '[\\s.,]*')).join('|')})(?![a-z])`, 'g');

/** Groups word/line boxes into text rows, left to right. */
export function boxesToLines(boxes) {
  const items = boxes.filter(b => b.text && b.text.trim())
    .map(b => ({ ...b, cy: (b.y0 + b.y1) / 2, hh: b.y1 - b.y0 }))
    .sort((a, b) => a.cy - b.cy);
  const rows = [];
  for (const it of items) {
    // Join the row whose centre line is closest, if it lies within half a text height.
    let best = null, bd = Infinity;
    for (const r of rows) {
      const d = Math.abs(r.cy - it.cy);
      if (d < Math.min(r.hh, it.hh) * 0.55 && d < bd) { bd = d; best = r; }
    }
    if (best) {
      best.items.push(it);
      best.cy = best.items.reduce((s, x) => s + x.cy, 0) / best.items.length;
      best.hh = Math.max(best.hh, it.hh);
    } else rows.push({ cy: it.cy, hh: it.hh, items: [it] });
  }
  return rows.sort((a, b) => a.cy - b.cy).map(r => {
    r.items.sort((a, b) => a.x0 - b.x0);
    // A wide gap between boxes is a column break.
    let text = '';
    r.items.forEach((it, i) => {
      if (i) text += (it.x0 - r.items[i - 1].x1 > r.hh * 1.5) ? ' | ' : ' ';
      text += it.text.trim();
    });
    return text;
  });
}

// OCR mixes up letters and digits inside numbers.
function fixNumberToken(tok) {
  let t = tok.replace(/[Oo]/g, '0').replace(/[lI|!]/g, '1').replace(/,/g, '.').replace(/[Ss](?=\d)|(?<=\d)[Ss]/g, '5');
  t = t.replace(/^[^\d<>.]+|[^\d]+$/g, '');
  return t;
}

const NUM_TOKEN = /^[<>≤≥]?\s*[\dOolI|S]*\d[\dOolI|S]*(?:[.,][\dOolI|S]+)?$/;

/** First result value in a stretch of text, skipping reference ranges like "135 - 145" or "(50-110)". */
export function firstValue(seg) {
  // Repair letters read inside numbers ("l.18", "1O2"), then split letters from digits ("138k4.2").
  seg = seg.replace(/[\doOlI|sS.,]+/g, run => (/\d/.test(run) && /^[\doOlI|sS.,]*\d[\doOlI|sS.,]*$/.test(run) && !/^[|]+$/.test(run) ? fixNumberToken(run) || run : run))
    .replace(/(\d)([a-z])/gi, '$1 $2').replace(/([a-z])(\d)/gi, '$1 $2');
  // Drop bracketed parts and ranges.
  let s = seg.replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\d+(?:[.,]\d+)?\s*(?:-|–|to)\s*\d+(?:[.,]\d+)?/g, ' ');
  const toks = s.split(/[\s|:=]+/).filter(Boolean);
  for (const raw of toks) {
    const tok = raw.replace(/[*#]+$/, '');
    if (/^(h|l|hh|ll|a|c|n)$/i.test(tok)) continue;     // flags
    if (!NUM_TOKEN.test(tok)) {
      if (/^[a-z]{2,}/i.test(tok) && !/^(mmol|umol|µmol|μmol|g\/l|u\/l|mg|x?10|mmhg|mosm|ml|serum|plasma|blood|whole|arterial|art|venous|ven|result|value|level)/i.test(tok)) return null;
      continue;
    }
    const bound = /^[<>≤≥]/.test(tok);
    const fixed = fixNumberToken(tok.replace(/^[<>≤≥]\s*/, ''));
    if (!/^\d+(\.\d+)?$/.test(fixed)) continue;
    return { value: parseFloat(fixed), bound, raw: tok };
  }
  return null;
}

/**
 * @param {string[]} lines OCR text rows
 * @returns {{id:string, value:number, label:string, unit:string, text:string, note:string, ok:boolean, conflict:number[]}[]}
 */
export function parseLabLines(lines) {
  const found = new Map();
  let carry = '', seenPh = false;
  for (const line of lines) {
    // A name left at the end of a wrapped line ("..., na" / "128, cr 154") joins the next line.
    const low = ' ' + carry + ' ' + line.toLowerCase().replace(/[‘’`]/g, "'") + ' ';
    carry = '';
    // Compact rows hold several labs ("Na 138 K 4.2 Cl 101"), so read each name's
    // stretch up to the next name.
    const hits = [...low.matchAll(NAME_RE)];
    // A misread name at the start of a table row ("Sodum", "Chiorde") still counts.
    if (!hits.length || hits[0].index > 3) {
      const lead = low.match(/^\s*([a-z][a-z .,'-]{3,30}?)\s*(?=[\d|<>]|$)/);
      const fz = lead && fuzzyName(lead[1]);
      if (fz) hits.unshift(Object.assign([lead[0], fz], { index: 0, fuzzy: lead[1].trim() }));
    }
    const last = hits[hits.length - 1];
    if (last && !/\d/.test(low.slice(last.index + last[0].length))) carry = low.slice(last.index).trim();
    hits.forEach((m, i) => {
      const name = m[1].replace(/[\s.,]+/g, ' ').trim();
      let id = NAME_ID.get(name) || NAME_ID.get(m[1]) || matchLoose(name);
      // A bare "CO2" after a pH is the gas pCO2 ("pH 7.1, co2 35"); on its own it is the chemistry total CO2.
      if (id === 'hco3' && /^c[o0]2$/.test(name) && (found.has('ph') || seenPh)) id = 'pco2';
      if (id === 'ph') seenPh = true;
      const shownName = m.fuzzy || m[1].trim();
      if (!id || IGNORED.has(id) || !VAR[id]) return;
      const end = m.index + m[0].length;
      const stop = i + 1 < hits.length ? hits[i + 1].index : low.length;
      const seg = low.slice(end, stop);
      // Only the words since the previous item ("a1c 6.2, na 136" -> "") count as this name's prefix.
      const near = low.slice(Math.max(0, m.index - 15), m.index);
      const before = near.slice(near.search(/[^,;|\d]*$/));
      if (NOT_THESE.some(re => re.test(before + m[0] + seg.slice(0, 8)))) return;
      // "urine" somewhere earlier on the line or in the stretch moves serum names to urine ones.
      if (/urine|\bur\b|\bu-/.test(before + seg) && URINE_OF[id]) id = URINE_OF[id];
      // Blood gas values after "VBG" or "venous" on the same line are venous; the app's gas fields are arterial.
      const venous = GAS_IDS.has(id) && (lastIndex(low.slice(0, m.index), VENOUS) > lastIndex(low.slice(0, m.index), ARTERIAL) ||
        /^\s*(venous|ven|vbg)\b/.test(seg));
      if (venous && id === 'pao2') return;   // a venous pO2 says nothing about oxygenation
      const v = firstValue(seg);
      if (!v) return;
      const shown = `${shownName} ${v.raw}`.replace(/\s+/g, ' ');
      const entry = found.get(id);
      // An arterial gas beats a venous one on the same screen; a venous one never overrides arterial.
      if (entry && entry.venous && !venous) found.delete(id);
      else if (entry && !entry.venous && venous) return;
      else if (entry) {
        if (entry.value !== v.value && entry.raw !== v.value && !entry.conflict.includes(v.value)) entry.conflict.push(v.value);
        return;
      }
      const notes = [];
      let ok = true, hard = false;   // hard = a problem that a second reader agreeing can't clear
      if (v.bound) { notes.push('Reported as a limit (< or >)'); ok = false; hard = true; }
      if (NON_SI.test(seg)) { notes.push('Units look non-SI'); ok = false; hard = true; }
      const varDef = VAR[id];
      let value = v.value;
      if (venous) { notes.push('From a venous gas; this field is for an arterial value'); ok = false; hard = true; }
      if (m.fuzzy) { notes.push(`Name read as "${m.fuzzy}"`); ok = false; }
      if (!m.fuzzy && /^\d/.test(seg)) { notes.push('Name and number ran together'); ok = false; }
      if (value < varDef.min || value > varDef.max) {
        // Photos often lose the decimal point (1.6 read as 16). Suggest the value with
        // the point put back when exactly one place fits, but never tick it.
        const fixed = decimalRepair(value, varDef, refRange(seg));
        if (fixed !== null) { notes.push(`Read as ${value}; decimal point assumed`); value = fixed; }
        else notes.push(`Outside ${varDef.min}–${varDef.max}${varDef.unit ? ' ' + varDef.unit : ''}: check the value`);
        ok = false; hard = true;
      }
      found.set(id, { id, value, label: varDef.label, unit: varDef.unit, text: shown, note: notes.join('. '), ok, conflict: [], raw: v.value, venous, softOnly: !ok && !hard });
    });
  }
  for (const e of found.values()) {
    if (e.conflict.length) {
      e.ok = false; e.softOnly = false;
      e.note = [e.note, `Also read as ${e.conflict.join(', ')}`].filter(Boolean).join('. ');
    }
  }
  return [...found.values()];
}

const GAS_IDS = new Set(['ph', 'pco2', 'pao2']);
const VENOUS = /\b(vbg|venous|vgas|v ?gas)\b/g, ARTERIAL = /\b(abg|arterial|agas|a ?gas)\b/g;
function lastIndex(text, re) { let i = -1; for (const m of text.matchAll(re)) i = m.index; return i; }

const URINE_OF = { na: 'una', cl: 'ucl', cr: 'ucr', urea: 'uurea' };

function matchLoose(name) {
  const n = name.replace(/[\s.,]+/g, ' ');
  for (const [k, id] of NAMES) if (k.replace(/[\s.,]+/g, ' ') === n) return id;
  return null;
}

function refRange(seg) {
  const m = seg.replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/);
  return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
}

export function decimalRepair(x, v, range) {
  if (!Number.isInteger(x)) return null;
  const fits = [10, 100, 1000].map(d => x / d).filter(y => y >= v.min && y <= v.max);
  if (fits.length <= 1) return fits.length ? fits[0] : null;
  // Several places fit: use the row's reference range, then the smallest shift.
  const near = range ? fits.filter(y => y >= range[0] / 4 && y <= range[1] * 4) : [];
  return (near.length ? near : fits)[0];
}

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

/** Closest long lab name within one or two typing errors, or null. */
export function fuzzyName(text) {
  const t = text.replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length < 5) return null;
  let best = null, bd = Infinity, tie = false;
  for (const [n] of NAMES) {
    const k = n.replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
    if (k.length < 5 || Math.abs(k.length - t.length) > 2) continue;
    const d = lev(t, k);
    if (d < bd) { bd = d; best = n; tie = false; } else if (d === bd && NAME_ID.get(n) !== NAME_ID.get(best)) tie = true;
  }
  const limit = t.length >= 7 ? 2 : 1;
  return best && bd <= limit && bd > 0 && !tie ? best : null;
}
