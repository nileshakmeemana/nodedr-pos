const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTspl, buildZpl, buildEpl, parseStock, calibrateProgram, alignmentProgram, code128Modules, LABEL_LANGUAGES, SAFE, SAFE_Y } = require('../src/lib/labels');

const product = { name: 'Anchor Milk Powder 400g', barcode: '2012345678903', sellingPrice: 1250 };

test('TSPL label: size, gap, EAN-13 barcode, LKR price and copies', () => {
  const out = buildTspl({ product, symbol: 'Rs.', copies: 3, size: '50x30' });
  assert.match(out, /^SIZE 50 mm, 30 mm\r\n/);
  assert.match(out, /\r\nGAP 2 mm, 0 mm\r\n/);
  assert.match(out, /\r\nCLS\r\n/);
  assert.match(out, /BARCODE \d+,\d+,"EAN13",\d+,1,0,2,2,"2012345678903"/);
  // price centred on the 400-dot sticker: 12 chars × 16 dots = 192 → x 104
  assert.match(out, /TEXT 104,\d+,"3",0,1,1,"Rs\. 1,250\.00"/);
  assert.match(out, /\r\nPRINT 3,1\r\n$/);
});

test('3-across 30x20 roll: one row is 3 stickers side by side; copies fill rows then a partial row', () => {
  const st = parseStock('30x20x3', 2);
  assert.deepEqual([st.cols, st.rowMm, st.w, st.pitch, st.h], [3, 94, 240, 256, 160]);
  const out = buildTspl({ product, symbol: 'Rs.', copies: 7, size: '30x20x3', gap: 2 });
  assert.match(out, /^SIZE 94 mm, 20 mm\r\n/);
  const blocks = out.split('CLS').slice(1);
  assert.equal(blocks.length, 2, 'full rows + one partial row');
  assert.equal(blocks[0].match(/BARCODE/g).length, 3);
  assert.match(blocks[0], /PRINT 2,1/); // 2 full rows = 6 stickers
  assert.equal(blocks[1].match(/BARCODE/g).length, 1);
  assert.match(blocks[1], /PRINT 1,1/); // the 7th
  // stickers sit 32 mm (256 dots) apart
  const xs = [...blocks[0].matchAll(/^BARCODE (\d+),/gm)].map((m) => Number(m[1]));
  assert.deepEqual(xs.map((x) => x - xs[0]), [0, 256, 512]);
  // a whole number of rows needs no partial block
  assert.equal(buildTspl({ product, symbol: 'Rs.', copies: 6, size: '30x20x3' }).split('CLS').length - 1, 1);
});

test('ZPL and EPL also lay out multi-across rows', () => {
  const zpl = buildZpl({ product, symbol: 'Rs.', copies: 4, size: '30x20x3', gap: 2 });
  assert.equal(zpl.match(/\^XA/g).length, 2);
  assert.match(zpl, /\^PW752/); // 94 mm
  assert.match(zpl, /\^PQ1\n\^XZ\n\^XA/);
  const epl = buildEpl({ product, symbol: 'Rs.', copies: 3, size: '30x20x3' });
  assert.match(epl, /^N\nq752\nQ160,16\n/); // 2 mm row gap
  assert.equal(epl.match(/^B\d+/gm).length, 3);
  assert.match(epl, /P1\n$/);
});

test('TSPL: non-EAN codes use Code 128; names cannot inject commands', () => {
  const out = buildTspl({ product: { name: 'Bad"\r\nPRINT 1,999', barcode: 'ABC-123', sellingPrice: 5 }, symbol: 'Rs.', size: '38x25' });
  assert.match(out, /"128"/);
  assert.match(out, /^SIZE 38 mm, 25 mm/);
  assert.equal(out.match(/^PRINT /gm).length, 1);
  assert.match(out, /PRINT 1,1\r\n$/);
});

test('TSPL drops non-ASCII text (Sinhala/Tamil) instead of printing garbage', () => {
  const out = buildTspl({ product: { name: 'කිරි Milk', barcode: '2012345678903', sellingPrice: 1 }, symbol: 'Rs.' });
  assert.match(out, /"Milk"/);
});

test('copies are clamped, bad sizes fall back, every language is registered', () => {
  assert.match(buildTspl({ product, symbol: 'Rs.', copies: 10000 }), /PRINT 500,1/);
  assert.match(buildZpl({ product, symbol: 'Rs.', copies: 0 }), /\^PQ1/);
  assert.equal(parseStock('9x9x9').cols, 1);
  assert.deepEqual(Object.keys(LABEL_LANGUAGES).sort(), ['epl', 'tspl', 'zpl']);
});

// Every element must stay inside the 1.5 mm safe margin of its own sticker.
function assertInsideStickers(out, size, gap) {
  const st = parseStock(size, gap);
  const font = { 1: [8, 12], 2: [12, 20], 3: [16, 24] };
  for (const m of out.matchAll(/^TEXT (\d+),(\d+),"(\d)",0,1,1,"(.*)"$/gm)) {
    const [x, y, f, text] = [Number(m[1]), Number(m[2]), m[3], m[4]];
    const i = Math.floor(x / st.pitch);
    const left = x - i * st.pitch;
    assert.ok(left >= SAFE && left + text.length * font[f][0] <= st.w - SAFE, `horizontal: ${m[0]}`);
    assert.ok(y >= SAFE_Y && y + font[f][1] <= st.h - SAFE_Y, `vertical: ${m[0]}`);
  }
  for (const m of out.matchAll(/^BARCODE (\d+),(\d+),"(EAN13|128)",(\d+),1,0,(\d),\d,"(.*)"$/gm)) {
    const [x, y, type, h, narrow, code] = [Number(m[1]), Number(m[2]), m[3], Number(m[4]), Number(m[5]), m[6]];
    const width = (type === 'EAN13' ? 95 : code128Modules(code)) * narrow;
    const lead = type === 'EAN13' ? 7 * narrow : 0;
    const i = Math.floor(x / st.pitch);
    const left = x - i * st.pitch;
    assert.ok(left - lead >= SAFE && left + width <= st.w - SAFE, `barcode width: ${m[0]} (${width} dots)`);
    assert.ok(y >= SAFE_Y && y + h + 20 <= st.h - SAFE_Y, `barcode height: ${m[0]}`);
  }
}

test('safe margins: name, barcode and price stay 1.5 mm (sides) / 2 mm (top, bottom) inside every sticker', () => {
  const long = { name: 'Munchee Super Cream Cracker Family Pack 490g', sellingPrice: 120000 };
  for (const size of ['30x20x3', '30x20', '38x25', '40x30', '50x30', '50x25x2']) {
    for (const barcode of ['2012345678903', 'T43439607', 'SKU-000123', '4792024012345']) {
      assertInsideStickers(buildTspl({ product: { ...long, barcode }, symbol: 'Rs.', copies: 3, size, gap: 2 }), size, 2);
    }
  }
});

test('Code 128 width: digits pack two per symbol; narrow bars when 2-dot bars do not fit', () => {
  assert.equal(code128Modules('T43439607'), 101); // B:T, switch, 4 pairs
  assert.equal(code128Modules('ABC'), 68);
  assert.equal(code128Modules('123456'), 68); // 3 pairs
  // 14 letters at 2 dots = 382 dots > 216 → 1-dot bars on a 30 mm sticker
  const out = buildTspl({ product: { name: 'x', barcode: 'ABCDEFGHIJKLMN', sellingPrice: 1 }, symbol: 'Rs.', size: '30x20x3' });
  assert.match(out, /"128",\d+,1,0,1,1,"ABCDEFGHIJKLMN"/);
});

test('calibration: row gap, left/right and up/down offsets', () => {
  const base = buildTspl({ product, symbol: 'Rs.', size: '30x20x3', gap: 2 });
  const moved = buildTspl({ product, symbol: 'Rs.', size: '30x20x3', gap: 2, rowGap: 3, offsetX: 1.5, offsetY: -1 });
  assert.match(moved, /\r\nGAP 3 mm, 0 mm\r\n/);
  const pos = (s) => [...s.matchAll(/^BARCODE (\d+),(\d+)/gm)].map((m) => [Number(m[1]), Number(m[2])]);
  assert.deepEqual(pos(moved), pos(base).map(([x, y]) => [x + 12, y]));
  // up/down goes to the printer, so moving down never clips the price
  assert.match(moved, /\r\nSHIFT -8\r\n/);
  assert.match(buildTspl({ product, symbol: 'Rs.', size: '30x20x3', offsetY: 3 }), /\r\nSHIFT 24\r\nCLS/);
  assert.match(base, /\r\nSHIFT 0\r\n/);
  assert.match(buildZpl({ product, symbol: 'Rs.', size: '30x20x3', offsetY: 2.5 }), /\^LT20\n/);
  // offsets are clamped to ±10 mm, row gap to 0–10 mm
  assert.match(buildTspl({ product, symbol: 'Rs.', rowGap: 99 }), /GAP 10 mm/);
  assert.match(buildEpl({ product, symbol: 'Rs.', size: '30x20x3', rowGap: 3 }), /^Q160,24$/m);
  assert.match(buildZpl({ product, symbol: 'Rs.', size: '30x20x3', offsetX: 2 }), /\^FO28,16\^A0N/);
});

test('calibrate programs make the printer measure the label and gap', () => {
  assert.equal(calibrateProgram('tspl', { size: '30x20x3', gap: 2, rowGap: 2 }), 'SIZE 94 mm, 20 mm\r\nGAP 2 mm, 0 mm\r\nGAPDETECT\r\nHOME\r\n');
  assert.equal(calibrateProgram('zpl'), '~JC\n');
  assert.equal(calibrateProgram('epl'), '\nxa\n');
  assert.equal(calibrateProgram('pdf'), null);
});

test('alignment test: a box 1 mm inside each sticker, three rows, offsets applied', () => {
  const tspl = alignmentProgram('tspl', { size: '30x20x3', gap: 3, rowGap: 3 });
  assert.match(tspl, /^SIZE 96 mm, 20 mm\r\nGAP 3 mm, 0 mm\r\n/);
  assert.deepEqual([...tspl.matchAll(/^BOX (\d+),(\d+),(\d+),(\d+),2$/gm)].map((m) => m.slice(1).map(Number)), [
    [8, 8, 232, 152],
    [272, 8, 496, 152],
    [536, 8, 760, 152],
  ]);
  assert.match(tspl, /PRINT 3,1\r\n$/);
  const moved = alignmentProgram('tspl', { size: '30x20x3', gap: 3, offsetX: -0.5, offsetY: 1 });
  assert.match(moved, /^BOX 4,8,228,152,2$/m);
  assert.match(moved, /\r\nSHIFT 8\r\n/);
  assert.match(alignmentProgram('zpl', { size: '30x20x3' }), /\^GB224,144,2\^FS/);
  assert.match(alignmentProgram('epl', { size: '30x20x3' }), /^X8,8,2,232,152$/m);
  assert.equal(alignmentProgram('pdf'), null);
});

test('TSPL leaves tear/peel settings to the printer', () => {
  const out = buildTspl({ product, symbol: 'Rs.', size: '30x20x3' });
  assert.doesNotMatch(out, /SET TEAR|OFFSET/);
});

test('per-sticker offsets move only that sticker, on top of the row offsets', () => {
  const opts = { product, symbol: 'Rs.', copies: 3, size: '30x20x3', gap: 3, offsetX: -1.5, offsetY: -3.75 };
  const pos = (s) => [...s.matchAll(/^BARCODE (\d+),(\d+)/gm)].map((m) => [Number(m[1]), Number(m[2])]);
  const base = pos(buildTspl(opts));
  const tuned = pos(buildTspl({ ...opts, columns: [{ x: 0, y: 0 }, null, { x: 0.75, y: -0.5 }] }));
  assert.deepEqual(tuned, [base[0], base[1], [base[2][0] + 6, base[2][1] - 4]]);
  // the row's SHIFT is unchanged
  assert.match(buildTspl({ ...opts, columns: [{}, {}, { y: 2 }] }), /\r\nSHIFT -30\r\n/);
  // clamped to ±10 mm; junk ignored
  const wild = pos(buildTspl({ ...opts, columns: [{ x: 'abc' }, { x: 99 }, { y: -99 }] }));
  assert.deepEqual(wild, [base[0], [base[1][0] + 80, base[1][1]], [base[2][0], Math.max(0, base[2][1] - 80)]]);
  // same for ZPL, EPL and the alignment test
  const fo = (z) => [...z.matchAll(/\^FO(\d+),(\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const zBase = fo(buildZpl(opts));
  const zTuned = fo(buildZpl({ ...opts, columns: [{}, {}, { x: 1 }] }));
  assert.deepEqual(zTuned, zBase.map(([x, y], k) => [k >= 6 ? x + 8 : x, y]));
  const eplBase = buildEpl(opts);
  const eplTuned = buildEpl({ ...opts, columns: [{}, {}, { x: 1 }] });
  assert.notEqual(eplBase, eplTuned);
  const boxes = (s) => [...s.matchAll(/^BOX (\d+),(\d+),(\d+),(\d+),2$/gm)].map((m) => m.slice(1).map(Number));
  const a = boxes(alignmentProgram('tspl', opts));
  const b = boxes(alignmentProgram('tspl', { ...opts, columns: [{}, {}, { x: 0.5, y: 0.5 }] }));
  assert.deepEqual(b, [a[0], a[1], a[2].map((v) => v + 4)]);
});
