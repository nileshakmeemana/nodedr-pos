// Product label printing for thermal label printers:
//   ZPL II — Zebra (and ZPL-emulating printers)
//   EPL2   — older Zebra/Eltron
//   TSPL   — TSC, Xprinter (XP-350B/360B/365B/420B…), Gprinter, HPRT and most
//            low-cost Chinese label printers sold in Sri Lanka and India.
//
// Label stock is "<w>x<h>" (one sticker per row) or "<w>x<h>x<cols>" for
// multi-across rolls, e.g. "30x20x3" = three 30×20 mm stickers side by side
// with `gap` mm between them. A row is printed as one label image; N copies
// become full rows plus, if needed, one partial row.
//
// Placement, so labels stay on their stickers:
//   - everything sits inside a safe margin (1.5 mm left/right, 2 mm top/
//     bottom) of every sticker, centred, so a little feed drift never cuts off text or bars
//   - the barcode's real width is measured (EAN-13 and Code 128) and the bar
//     width is chosen so the code fits between the margins
//   - `rowGap` is the gap between rows along the roll (the TSPL/EPL GAP the
//     printer uses to find the next row); a wrong value makes every row
//     land a little further off than the one before
//   - `offsetX` / `offsetY` (mm) move the whole print to match how the roll
//     sits under the print head (up/down through the printer's own SHIFT /
//     ^LT, so moving down never clips the bottom of the label);
//     `calibrateProgram` makes the printer measure
//     the label and gap itself
//
// Any user-controlled text is stripped of ZPL/EPL/TSPL control characters
// first so a product name can never inject printer commands.
const { formatAmount } = require('./format');

const clean = (s, max) => String(s ?? '').replace(/[\^~"\\\r\n\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
// These printers' built-in fonts are ASCII: drop anything else so a
// Sinhala/Tamil name prints as blank rather than garbage.
const ascii = (v, max) => clean(v, max).replace(/[^\x20-\x7e]/g, '').trim();

const DPMM = 8; // 203 dpi
const MAX_DOTS = 832; // 104 mm print head
const SAFE = 12; // 1.5 mm margin inside every sticker, left and right
const SAFE_Y = 16; // 2 mm top and bottom, where feed drift shows first

const clampMm = (v, min, max, dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
};

// Per-sticker fine-tuning on top of the row offsets: [{x, y}] in mm, one per
// column (±10 mm: the till's zero point plus its adjustment). Lets one
// sticker that sits differently on the roll be nudged without moving the
// others.
function columnOffsets(list, cols) {
  const arr = Array.isArray(list) ? list : [];
  return Array.from({ length: cols }, (_, i) => ({
    dx: Math.round(clampMm(arr[i]?.x, -10, 10, 0) * DPMM),
    dy: Math.round(clampMm(arr[i]?.y, -10, 10, 0) * DPMM),
  }));
}

function parseStock(size, gap, { rowGap, offsetX, offsetY, columns } = {}) {
  const m = /^(\d{2,3})x(\d{2,3})(?:x([1-4]))?$/.exec(String(size || ''));
  const wMm = m ? Number(m[1]) : 50;
  const hMm = m ? Number(m[2]) : 30;
  const cols = m && m[3] ? Number(m[3]) : 1;
  const gapMm = cols > 1 ? clampMm(gap, 0, 10, 2) : 0;
  const rowMm = wMm * cols + gapMm * (cols - 1);
  return {
    wMm, hMm, cols, gapMm, rowMm,
    rowGapMm: clampMm(rowGap, 0, 10, 2),
    dx: Math.round(clampMm(offsetX, -15, 15, 0) * DPMM),
    dy: Math.round(clampMm(offsetY, -15, 15, 0) * DPMM),
    w: Math.round(wMm * DPMM), // one sticker, dots
    h: Math.min(Math.round(hMm * DPMM), 1200),
    pitch: Math.round((wMm + gapMm) * DPMM), // x distance from one sticker to the next
    rowDots: Math.min(Math.round(rowMm * DPMM), MAX_DOTS),
    col: columnOffsets(columns, cols),
  };
}

const isEan13 = (c) => /^\d{13}$/.test(c);
const clampCopies = (n) => Math.max(1, Math.min(Number(n) || 1, 500));
const price = (symbol, product) => `${ascii(symbol, 6)} ${formatAmount(product.sellingPrice)}`.trim();

// Code 128 width in modules as printers encode it automatically: runs of 4+
// digits in subset C (two digits per symbol), the rest in subset B.
function code128Modules(code) {
  let symbols = 0;
  let i = 0;
  let inC = false;
  while (i < code.length) {
    const run = /^\d+/.exec(code.slice(i));
    const len = run ? run[0].length : 0;
    if (len >= 4 || (len >= 2 && len === code.length)) {
      const pairs = Math.floor(len / 2);
      if (!inC && i > 0) symbols += 1; // code switch
      inC = true;
      symbols += pairs;
      i += pairs * 2;
    } else {
      if (inC) symbols += 1;
      inC = false;
      symbols += 1;
      i += 1;
    }
  }
  return 11 * (symbols + 2) + 13; // + start + check, stop is 13
}

// Barcode type, bar (module) width and printed width in dots, chosen so the
// code fits between the sticker's margins. EAN-13 prints its first digit
// left of the bars, so it needs 7 extra modules on the left.
function barcodeFor(code, st) {
  const ean = isEan13(code);
  const modules = ean ? 95 : code128Modules(code);
  const lead = ean ? 7 : 0;
  const room = st.w - 2 * SAFE;
  const narrow = (modules + lead) * 2 <= room ? 2 : 1;
  return { ean, narrow, width: modules * narrow, lead: lead * narrow };
}

// Rows to print: [{ stickers, repeat }] — full rows repeated, then the rest.
function rowsFor(copies, cols) {
  const n = clampCopies(copies);
  const out = [];
  if (Math.floor(n / cols)) out.push({ stickers: cols, repeat: Math.floor(n / cols) });
  if (n % cols) out.push({ stickers: n % cols, repeat: 1 });
  return out;
}

// Vertical layout of one sticker, in dots, inside the safe margin. Small
// stickers (≤ 20 mm high) use the smallest fonts.
//   name (one line) · gap · bars · human-readable digits · gap · price
function layout(st, fonts) {
  const small = st.h <= 180;
  const f = small ? fonts.small : fonts.large;
  const top = SAFE_Y;
  const bottom = st.h - SAFE_Y;
  const nameY = top;
  const barY = nameY + f.name.h + (small ? 4 : 8);
  const priceY = bottom - f.price.h;
  const digits = small ? 20 : 24; // human-readable line under the bars
  const barH = Math.max(32, Math.min(small ? 90 : 140, priceY - (small ? 4 : 8) - digits - barY));
  return { small, f, nameY, barY, barH, priceY };
}

// Left x that centres `width` dots on the sticker starting at x0, never
// closer than the margin.
const centre = (x0, w, width) => x0 + Math.max(SAFE, Math.round((w - width) / 2));
// Longest text in a fixed-width font that fits between the margins.
const fitChars = (st, charW) => Math.max(4, Math.floor((st.w - 2 * SAFE) / charW));

const TSPL_FONTS = {
  small: { name: { id: '1', w: 8, h: 12 }, price: { id: '2', w: 12, h: 20 } },
  large: { name: { id: '2', w: 12, h: 20 }, price: { id: '3', w: 16, h: 24 } },
};

function buildTspl({ product, symbol, copies = 1, size, gap, rowGap, offsetX, offsetY, columns }) {
  const st = parseStock(size, gap, { rowGap, offsetX, offsetY, columns });
  const L = layout(st, TSPL_FONTS);
  const code = clean(product.barcode, 40);
  const bc = barcodeFor(code, st);
  const name = ascii(product.name, fitChars(st, L.f.name.w));
  const amount = price(symbol, product).slice(0, fitChars(st, L.f.price.w));
  // Row offset + this sticker's own nudge. Up/down for the whole row is done
  // by the printer (SHIFT / ^LT), so nothing gets clipped at the bottom of
  // the label when the print moves down.
  const X = (x, i = 0) => Math.max(0, x + st.dx + st.col[i].dx);
  const Y = (y, i = 0) => Math.max(0, y + st.col[i].dy);
  const sticker = (i) => {
    const Xc = (x) => X(x, i);
    const Yc = (y) => Y(y, i);
    const x0 = i * st.pitch;
    const bx = centre(x0, st.w, bc.width + bc.lead) + bc.lead;
    const lines = [];
    if (name) lines.push(`TEXT ${Xc(centre(x0, st.w, name.length * L.f.name.w))},${Yc(L.nameY)},"${L.f.name.id}",0,1,1,"${name}"`);
    lines.push(`BARCODE ${Xc(bx)},${Yc(L.barY)},"${bc.ean ? 'EAN13' : '128'}",${L.barH},1,0,${bc.narrow},${bc.narrow},"${code}"`);
    lines.push(`TEXT ${Xc(centre(x0, st.w, amount.length * L.f.price.w))},${Yc(L.priceY)},"${L.f.price.id}",0,1,1,"${amount}"`);
    return lines;
  };
  const out = [
    `SIZE ${st.rowMm} mm, ${st.hMm} mm`,
    `GAP ${st.rowGapMm} mm, 0 mm`,
    'DIRECTION 1',
    'REFERENCE 0,0',
    `SHIFT ${st.dy}`,
  ];
  for (const row of rowsFor(copies, st.cols)) {
    out.push('CLS');
    for (let i = 0; i < row.stickers; i++) out.push(...sticker(i));
    out.push(`PRINT ${row.repeat},1`);
  }
  out.push('');
  return out.join('\r\n');
}

function buildZpl({ product, symbol, copies = 1, size, gap, offsetX, offsetY, columns }) {
  const st = parseStock(size, gap, { offsetX, offsetY, columns });
  const fonts = { small: { name: { h: 18 }, price: { h: 22 } }, large: { name: { h: 26 }, price: { h: 30 } } };
  const L = layout(st, fonts);
  const code = clean(product.barcode, 40);
  const bc = barcodeFor(code, st);
  const name = clean(product.name, 60);
  const inner = st.w - 2 * SAFE;
  const barcodeCmd = bc.ean ? `^BEN,${L.barH},Y,N` : `^BCN,${L.barH},Y,N,N`;
  // Row offset + this sticker's own nudge. Up/down for the whole row is done
  // by the printer (SHIFT / ^LT), so nothing gets clipped at the bottom of
  // the label when the print moves down.
  const X = (x, i = 0) => Math.max(0, x + st.dx + st.col[i].dx);
  const Y = (y, i = 0) => Math.max(0, y + st.col[i].dy);
  const sticker = (i) => {
    const Xc = (x) => X(x, i);
    const Yc = (y) => Y(y, i);
    const x0 = i * st.pitch;
    return [
      // ^FB … C centres the text in the box between the margins
      `^FO${Xc(x0 + SAFE)},${Yc(L.nameY)}^A0N,${L.f.name.h},${L.f.name.h}^FB${inner},1,0,C^FD${name}^FS`,
      `^FO${Xc(centre(x0, st.w, bc.width + bc.lead) + bc.lead)},${Yc(L.barY)}^BY${bc.narrow}${barcodeCmd}^FD${code}^FS`,
      `^FO${Xc(x0 + SAFE)},${Yc(L.priceY)}^A0N,${L.f.price.h},${L.f.price.h}^FB${inner},1,0,C^FD${clean(symbol, 6)} ${formatAmount(product.sellingPrice)}^FS`,
    ];
  };
  const out = [];
  for (const row of rowsFor(copies, st.cols)) {
    out.push('^XA', `^PW${st.rowDots}`, `^LL${st.h}`, '^CI28', `^LT${Math.max(-120, Math.min(120, st.dy))}`);
    for (let i = 0; i < row.stickers; i++) out.push(...sticker(i));
    out.push(`^PQ${row.repeat}`, '^XZ');
  }
  out.push('');
  return out.join('\n');
}

const EPL_FONTS = {
  small: { name: { id: 1, w: 10, h: 12 }, price: { id: 2, w: 12, h: 16 } },
  large: { name: { id: 3, w: 14, h: 20 }, price: { id: 4, w: 16, h: 24 } },
};

function buildEpl({ product, symbol, copies = 1, size, gap, rowGap, offsetX, offsetY, columns }) {
  const st = parseStock(size, gap, { rowGap, offsetX, offsetY, columns });
  const L = layout(st, EPL_FONTS);
  const code = clean(product.barcode, 40);
  const bc = barcodeFor(code, st);
  const name = ascii(product.name, fitChars(st, L.f.name.w));
  const amount = price(symbol, product).slice(0, fitChars(st, L.f.price.w));
  const X = (x, i = 0) => Math.max(0, x + st.dx + st.col[i].dx);
  const Y = (y, i = 0) => Math.max(0, y + st.dy + st.col[i].dy);
  const sticker = (i) => {
    const Xc = (x) => X(x, i);
    const Yc = (y) => Y(y, i);
    const x0 = i * st.pitch;
    const bx = centre(x0, st.w, bc.width + bc.lead) + bc.lead;
    return [
      `A${Xc(centre(x0, st.w, name.length * L.f.name.w))},${Yc(L.nameY)},0,${L.f.name.id},1,1,N,"${name}"`,
      `B${Xc(bx)},${Yc(L.barY)},0,${bc.ean ? 'E30' : '1'},${bc.narrow},${bc.narrow * 2 + 1},${L.barH},B,"${code}"`,
      `A${Xc(centre(x0, st.w, amount.length * L.f.price.w))},${Yc(L.priceY)},0,${L.f.price.id},1,1,N,"${amount}"`,
    ];
  };
  const out = [];
  for (const row of rowsFor(copies, st.cols)) {
    out.push('N', `q${st.rowDots}`, `Q${st.h},${Math.round(st.rowGapMm * DPMM)}`);
    for (let i = 0; i < row.stickers; i++) out.push(...sticker(i));
    out.push(`P${row.repeat}`);
  }
  out.push('');
  return out.join('\n');
}

// Makes the printer measure the label length and gap with its sensor (it
// feeds a few blank stickers). Needed after loading a new roll, or when
// labels start creeping up or down the stickers.
function calibrateProgram(language, { size, gap, rowGap } = {}) {
  const st = parseStock(size, gap, { rowGap });
  if (language === 'tspl') {
    return [`SIZE ${st.rowMm} mm, ${st.hMm} mm`, `GAP ${st.rowGapMm} mm, 0 mm`, 'GAPDETECT', 'HOME', ''].join('\r\n');
  }
  if (language === 'zpl') return '~JC\n';
  if (language === 'epl') return '\nxa\n';
  return null;
}

// Alignment test: a box 1 mm inside every sticker with a cross at its
// centre, on three rows. Every box should sit evenly inside its sticker; a
// box that is off to one side, or creeps up/down from row to row, shows
// which setting to change (left/right, up/down, gap between stickers, gap
// between rows).
function alignmentProgram(language, { size, gap, rowGap, offsetX, offsetY, columns } = {}) {
  const st = parseStock(size, gap, { rowGap, offsetX, offsetY, columns });
  const inset = DPMM; // 1 mm
  const X = (x, i) => Math.max(0, x + st.dx + st.col[i].dx);
  // TSPL and ZPL move the row up/down in the printer (as real labels do);
  // EPL in the coordinates.
  const Y = (y, i) => Math.max(0, (language === 'epl' ? y + st.dy : y) + st.col[i].dy);
  const cx = Math.round(st.w / 2);
  const cy = Math.round(st.h / 2);
  const arm = Math.min(40, Math.round(st.h / 4));
  const boxes = [];
  for (let i = 0; i < st.cols; i++) {
    const x0 = i * st.pitch;
    boxes.push({ x1: X(x0 + inset, i), y1: Y(inset, i), x2: X(x0 + st.w - inset, i), y2: Y(st.h - inset, i), cx: X(x0 + cx, i), cy: Y(cy, i) });
  }
  if (language === 'tspl') {
    const out = [`SIZE ${st.rowMm} mm, ${st.hMm} mm`, `GAP ${st.rowGapMm} mm, 0 mm`, 'DIRECTION 1', 'REFERENCE 0,0', `SHIFT ${st.dy}`, 'CLS'];
    for (const b of boxes) {
      out.push(`BOX ${b.x1},${b.y1},${b.x2},${b.y2},2`);
      out.push(`BAR ${b.cx - arm},${b.cy - 1},${arm * 2},2`, `BAR ${b.cx - 1},${b.cy - arm},2,${arm * 2}`);
    }
    out.push('PRINT 3,1', '');
    return out.join('\r\n');
  }
  if (language === 'zpl') {
    const out = ['^XA', `^PW${st.rowDots}`, `^LL${st.h}`, `^LT${Math.max(-120, Math.min(120, st.dy))}`];
    for (const b of boxes) {
      out.push(`^FO${b.x1},${b.y1}^GB${b.x2 - b.x1},${b.y2 - b.y1},2^FS`);
      out.push(`^FO${b.cx - arm},${b.cy - 1}^GB${arm * 2},2,2^FS`, `^FO${b.cx - 1},${b.cy - arm}^GB2,${arm * 2},2^FS`);
    }
    out.push('^PQ3', '^XZ', '');
    return out.join('\n');
  }
  if (language === 'epl') {
    const out = ['N', `q${st.rowDots}`, `Q${st.h},${Math.round(st.rowGapMm * DPMM)}`];
    for (const b of boxes) {
      out.push(`X${b.x1},${b.y1},2,${b.x2},${b.y2}`);
      out.push(`LO${b.cx - arm},${b.cy - 1},${arm * 2},2`, `LO${b.cx - 1},${b.cy - arm},2,${arm * 2}`);
    }
    out.push('P3', '');
    return out.join('\n');
  }
  return null;
}

const LABEL_LANGUAGES = {
  zpl: { build: buildZpl, ext: 'zpl' },
  epl: { build: buildEpl, ext: 'epl' },
  tspl: { build: buildTspl, ext: 'prn' },
};

module.exports = { columnOffsets, buildZpl, buildEpl, buildTspl, calibrateProgram, alignmentProgram, code128Modules, LABEL_LANGUAGES, parseStock, clean, SAFE, SAFE_Y };
