// Barcode label printing.
//
// Two ways to reach a label printer, chosen per device (a till and an
// office PC can be wired differently):
//
//   "browser" — the label is laid out at its exact physical size (CSS mm,
//               `@page { size: 50mm 30mm }`) in a hidden same-page iframe and
//               sent to the OS print dialog. Works with ANY label printer
//               that has a driver installed (Xprinter, TSC, Zebra, Gprinter,
//               Brother QL, Dymo…) on Windows, macOS, Linux, Android and
//               iPad. Pick the label printer and its label stock in the
//               dialog the first time; most OSes remember it.
//
//   "usb"     — the backend writes a raw ZPL / EPL / TSPL program straight to
//               a label printer plugged into the POS machine itself (the
//               same direct-USB path receipts use). No dialog at all.
//
// The hidden-iframe approach (rather than window.open) is the same one
// receipts use (lib/print.ts): no extra tab is left behind, and because the
// label document owns its own @page rule it can't clip on narrow stock.

import JsBarcode from "jsbarcode";
import { formatMoney } from "@/lib/format";

export type LabelMethod = "browser" | "usb";
export type LabelLanguage = "tspl" | "zpl" | "epl";
export type CopiesMode = "one" | "stock";

export interface LabelSize {
  id: string;
  w: number; // one sticker, mm
  h: number; // mm
  cols: number; // stickers side by side on the roll
}

// Common thermal label stock. Multi-across rolls (e.g. 3 × 30×20 mm) print
// a whole row per "page", so the printer feeds one row at a time.
export const LABEL_SIZES: LabelSize[] = [
  { id: "30x20x3", w: 30, h: 20, cols: 3 },
  { id: "40x30x2", w: 40, h: 30, cols: 2 },
  { id: "50x30", w: 50, h: 30, cols: 1 },
  { id: "50x25", w: 50, h: 25, cols: 1 },
  { id: "40x30", w: 40, h: 30, cols: 1 },
  { id: "38x25", w: 38, h: 25, cols: 1 },
  { id: "35x25", w: 35, h: 25, cols: 1 },
  { id: "30x20", w: 30, h: 20, cols: 1 },
  { id: "58x40", w: 58, h: 40, cols: 1 },
  { id: "60x40", w: 60, h: 40, cols: 1 },
];

export interface LabelSettings {
  method: LabelMethod;
  size: string;
  language: LabelLanguage;
  // After "Add product" saves: open the print dialog for the new product.
  promptAfterAdd: boolean;
  // …or skip the dialog and print straight away with the saved settings.
  autoPrintAfterAdd: boolean;
  // Default number of labels: one, or one per unit of opening stock.
  copiesMode: CopiesMode;
  showShopName: boolean;
  showName: boolean;
  showPrice: boolean;
  // Multi-across rolls: gap between stickers in a row, and a nudge of the
  // whole row left (-) or right (+) to line up with the stickers.
  gapMm: number;
  offsetMm: number;
  // Calibration: gap between rows along the roll, and a nudge of the print
  // up (-) or down (+) on the sticker.
  rowGapMm: number;
  offsetYMm: number;
  // Per-sticker nudges on top of the row offsets (mm, ±5), one per column.
  columnOffsets: ColumnOffset[];
  // The zero point: this printer's own correction (row and per sticker),
  // always added when printing but not shown as an offset, so a correctly
  // calibrated printer previews (and prints) at 0 mm / 0 mm.
  calibration: Calibration;
}

export interface Calibration {
  x: number;
  y: number;
  columns: ColumnOffset[];
}

export interface ColumnOffset {
  x: number;
  y: number;
}

export const COLUMN_OFFSET_LIMIT = 5;

// Column i's nudge, or zero.
export function columnOffset(settings: Pick<LabelSettings, "columnOffsets">, i: number): ColumnOffset {
  return settings.columnOffsets?.[i] ?? { x: 0, y: 0 };
}

export const DEFAULT_LABEL_SETTINGS: LabelSettings = {
  // Direct: the backend sends the label program to the label printer, so
  // the stickers come out at their exact size with no print dialog. Browser
  // printing depends on the driver's paper size and dialog settings (headers,
  // margins), which is easy to get wrong on label stock.
  method: "usb",
  size: "30x20x3",
  language: "tspl",
  promptAfterAdd: true,
  autoPrintAfterAdd: false,
  copiesMode: "one",
  showShopName: true,
  showName: true,
  showPrice: true,
  gapMm: 2,
  offsetMm: 0,
  rowGapMm: 2,
  offsetYMm: 0,
  columnOffsets: [],
  calibration: { x: 0, y: 0, columns: [] },
};

export const MAX_COPIES = 200;
const STORAGE_KEY = "storely-pos-label-printer";
// v2: direct printing became the default. Settings saved before that still
// say "browser" only because it was the old default, so they move to direct
// once; a later choice of "browser" is saved as v2 and kept.
// v3: the zero point. Offsets saved before it were the printer's correction,
// so they move into the zero point once and the offsets read 0 mm.
const SETTINGS_VERSION = 3;

export function loadLabelSettings(): LabelSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LABEL_SETTINGS };
    const { v, ...parsed } = JSON.parse(raw) as Partial<LabelSettings> & { v?: number };
    const merged = { ...DEFAULT_LABEL_SETTINGS, ...parsed };
    const version = v ?? 1;
    if (version < 2 && merged.method === "browser") merged.method = "usb";
    if (!LABEL_SIZES.some((s) => s.id === merged.size)) merged.size = DEFAULT_LABEL_SETTINGS.size;
    if (!["browser", "usb"].includes(merged.method)) merged.method = DEFAULT_LABEL_SETTINGS.method;
    if (!["tspl", "zpl", "epl"].includes(merged.language)) merged.language = DEFAULT_LABEL_SETTINGS.language;
    merged.gapMm = clampNum(merged.gapMm, 0, 10, DEFAULT_LABEL_SETTINGS.gapMm);
    merged.offsetMm = clampNum(merged.offsetMm, -10, 10, 0);
    merged.rowGapMm = clampNum(merged.rowGapMm, 0, 10, DEFAULT_LABEL_SETTINGS.rowGapMm);
    merged.offsetYMm = clampNum(merged.offsetYMm, -10, 10, 0);
    merged.columnOffsets = (Array.isArray(merged.columnOffsets) ? merged.columnOffsets : []).slice(0, 4).map((c) => ({
      x: clampNum(c?.x, -COLUMN_OFFSET_LIMIT, COLUMN_OFFSET_LIMIT, 0),
      y: clampNum(c?.y, -COLUMN_OFFSET_LIMIT, COLUMN_OFFSET_LIMIT, 0),
    }));
    const cal = (merged.calibration ?? {}) as Partial<Calibration>;
    merged.calibration = {
      x: clampNum(cal.x, -10, 10, 0),
      y: clampNum(cal.y, -10, 10, 0),
      columns: (Array.isArray(cal.columns) ? cal.columns : []).slice(0, 4).map((c) => ({
        x: clampNum(c?.x, -COLUMN_OFFSET_LIMIT, COLUMN_OFFSET_LIMIT, 0),
        y: clampNum(c?.y, -COLUMN_OFFSET_LIMIT, COLUMN_OFFSET_LIMIT, 0),
      })),
    };
    if (version < 3 && !parsed.calibration) Object.assign(merged, setAsZero(merged));
    return merged;
  } catch {
    // localStorage unavailable (private mode) or corrupt — use defaults.
    return { ...DEFAULT_LABEL_SETTINGS };
  }
}

export function saveLabelSettings(settings: LabelSettings) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, v: SETTINGS_VERSION }));
  } catch {
    // Not persisted — still applies for this print.
  }
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

// Width of one printed row (all stickers across + the gaps between them).
// Zero point + adjustment: where the printer is actually told to print.
export function effectiveOffsets(settings: LabelSettings): { x: number; y: number; columns: ColumnOffset[] } {
  const cal = settings.calibration ?? DEFAULT_LABEL_SETTINGS.calibration;
  const n = Math.max(settings.columnOffsets?.length ?? 0, cal.columns.length);
  return {
    x: cal.x + settings.offsetMm,
    y: cal.y + settings.offsetYMm,
    columns: Array.from({ length: n }, (_, i) => {
      const a = columnOffset(settings, i);
      const b = cal.columns[i] ?? { x: 0, y: 0 };
      return { x: a.x + b.x, y: a.y + b.y };
    }),
  };
}

// "Set current position as zero": the adjustment moves into the zero point,
// so it prints the same but every offset reads 0 mm again.
export function setAsZero(settings: LabelSettings): Pick<LabelSettings, "calibration" | "offsetMm" | "offsetYMm" | "columnOffsets"> {
  const eff = effectiveOffsets(settings);
  const lim = (v: number) => Math.max(-COLUMN_OFFSET_LIMIT, Math.min(COLUMN_OFFSET_LIMIT, v));
  return {
    calibration: {
      x: Math.max(-10, Math.min(10, eff.x)),
      y: Math.max(-10, Math.min(10, eff.y)),
      columns: eff.columns.map((c) => ({ x: lim(c.x), y: lim(c.y) })),
    },
    offsetMm: 0,
    offsetYMm: 0,
    columnOffsets: [],
  };
}

// What the backend needs to lay out a label program for the direct method.
export function directLabelOptions(settings: LabelSettings) {
  const eff = effectiveOffsets(settings);
  return {
    size: settings.size,
    gap: settings.gapMm,
    rowGap: settings.rowGapMm,
    offsetX: eff.x,
    offsetY: eff.y,
    columns: eff.columns,
    language: settings.language,
  };
}

export function rowWidthMm(size: LabelSize, gapMm: number): number {
  return Math.round((size.w * size.cols + gapMm * (size.cols - 1)) * 10) / 10;
}

export function labelSizeName(s: LabelSize): string {
  return s.cols > 1 ? `${s.w} × ${s.h} mm · ${s.cols} across` : `${s.w} × ${s.h} mm`;
}

export function labelSize(id: string): LabelSize {
  return LABEL_SIZES.find((s) => s.id === id) ?? LABEL_SIZES[0];
}

// Long Code 128 values on narrow stock come out with bars ~1.5 dots wide on a
// 203 dpi printer, which many scanners can't read. (Measured: a 12-character
// alphanumeric code fails on 35/38mm labels; EAN-13 fits every listed size.)
export function barcodeTooDenseFor(code: string, sizeId: string): boolean {
  const isEan13 = /^\d{13}$/.test(code);
  return !isEan13 && labelSize(sizeId).w < 40 && code.length > 8;
}

// Default copies fill whole rows on multi-across stock, so no sticker in a
// started row is wasted: "one label" on a 3-across roll means one row of 3.
export function roundToRow(n: number, size: LabelSize): number {
  return Math.max(size.cols, Math.ceil(n / size.cols) * size.cols);
}

export function clampCopies(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(MAX_COPIES, Math.floor(n)));
}

// One label per whole unit of opening stock (weighed/fractional stock rounds
// down, never below one), capped so a typo can't queue thousands of labels.
export function defaultCopies(settings: LabelSettings, stock: number | null | undefined): number {
  const size = labelSize(settings.size);
  if (settings.copiesMode !== "stock") return size.cols;
  return clampCopies(roundToRow(Number(stock) || 1, size));
}

export interface LabelProduct {
  barcode: string;
  name: string;
  sellingPrice: number;
}

export interface LabelContent {
  product: LabelProduct;
  shopName?: string | null;
  symbol: string;
  settings: LabelSettings;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

// Barcode as an SVG string: vector output stays razor-sharp at any printer
// resolution (a canvas image gets resampled and blurs on 203 dpi heads).
// EAN-13 when the code is a valid EAN-13, otherwise Code 128, which accepts
// any manufacturer/internal code.
export function barcodeSvg(value: string, opts: { fontSize?: number } = {}): string {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  // 10px side margin = 5 modules of quiet zone, on top of the label padding.
  const common = { width: 2, height: 60, margin: 0, marginLeft: 10, marginRight: 10, displayValue: true, fontSize: opts.fontSize ?? 16, textMargin: 1, background: "#ffffff", lineColor: "#000000", font: "Arial" };
  try {
    JsBarcode(svg, value, { ...common, format: "EAN13" });
  } catch {
    JsBarcode(svg, value, { ...common, format: "CODE128" });
  }
  // Let CSS size it: keep the drawing's aspect via viewBox, drop fixed px.
  const w = svg.getAttribute("width");
  const h = svg.getAttribute("height");
  if (w && h && !svg.getAttribute("viewBox")) svg.setAttribute("viewBox", `0 0 ${parseFloat(w)} ${parseFloat(h)}`);
  svg.removeAttribute("width");
  svg.removeAttribute("height");
  svg.removeAttribute("style");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  svg.setAttribute("class", "lbl-code");
  return svg.outerHTML;
}

// Small stickers (e.g. 30×20 mm) get a compact layout: one line of name,
// no shop name, tighter padding. Font sizes follow the sticker height.
const compact = (size: LabelSize) => size.h < 25 || size.w < 35;

// Shared CSS for the on-screen preview and the printed label. Everything is in
// mm/pt so the preview is a true-size picture of the printed label.
export function labelCss(size: LabelSize, scope = ""): string {
  const s = scope ? `${scope} ` : "";
  const c = compact(size);
  const pt = (max: number, perMm: number) => Math.min(max, size.h * perMm).toFixed(2);
  return `
${s}.lbl{width:${size.w}mm;height:${size.h}mm;box-sizing:border-box;padding:${c ? "0.8mm 1.2mm" : "1.2mm 1.8mm"};display:flex;flex-direction:column;align-items:center;justify-content:space-between;overflow:hidden;background:#fff;color:#000;font-family:Arial,"Noto Serif Sinhala",Helvetica,sans-serif;text-align:center;line-height:1.1}
${s}.lbl-shop,${s}.lbl-name,${s}.lbl-price{flex:0 0 auto;max-width:100%}
${s}.lbl-shop{font-size:${pt(5.5, 0.2)}pt;font-weight:600;text-transform:uppercase;letter-spacing:.04em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${s}.lbl-name{font-size:${pt(7.5, 0.3)}pt;font-weight:700;overflow:hidden;${c ? "white-space:nowrap;text-overflow:ellipsis" : "display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word"}}
${s}.lbl-code{display:block;width:100%;flex:1 1 auto;min-height:0;max-height:${(size.h * (c ? 0.56 : 0.52)).toFixed(1)}mm;margin:${c ? "0.2mm" : "0.4mm"} 0}
${s}.lbl-price{font-size:${pt(10, 0.4)}pt;font-weight:800;white-space:nowrap}
`;
}

export function labelHtml({ product, shopName, symbol, settings }: LabelContent): string {
  const parts: string[] = ['<div class="lbl">'];
  if (settings.showShopName && shopName && !compact(labelSize(settings.size))) parts.push(`<div class="lbl-shop">${escapeHtml(shopName)}</div>`);
  if (settings.showName) parts.push(`<div class="lbl-name">${escapeHtml(product.name)}</div>`);
  parts.push(barcodeSvg(product.barcode));
  if (settings.showPrice) parts.push(`<div class="lbl-price">${escapeHtml(formatMoney(Number(product.sellingPrice) || 0, symbol))}</div>`);
  parts.push("</div>");
  return parts.join("");
}

// Absolute origin for assets inside the srcdoc print frame.
const fontBase = () => (typeof window === "undefined" ? "" : window.location.origin);

// One printed page per row of stickers. On single-column stock a row is one
// sticker; on a 3-across roll it is three stickers side by side, and the
// @page size is the whole row (e.g. 94 × 20 mm), which is what the printer
// feeds per step. Unused slots in the last row stay blank.
export function labelDocument(content: LabelContent, copies: number): string {
  const size = labelSize(content.settings.size);
  const gap = size.cols > 1 ? content.settings.gapMm : 0;
  const rowW = rowWidthMm(size, gap);
  const one = labelHtml(content);
  const eff = effectiveOffsets(content.settings);
  const n = clampCopies(copies);
  const rows: string[] = [];
  for (let i = 0; i < n; i += size.cols) {
    const inRow = Math.min(size.cols, n - i);
    // Each sticker carries its own nudge (per-sticker alignment).
    const stickers = Array.from({ length: inRow }, (_, c) => {
      const o = eff.columns[c] ?? { x: 0, y: 0 };
      return o.x || o.y ? `<div style="transform:translate(${o.x}mm,${o.y}mm)">${one}</div>` : one;
    });
    rows.push(`<div class="page"><div class="row">${stickers.join("")}</div></div>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(content.product.barcode)}</title><style>
@font-face{font-family:"Noto Serif Sinhala";font-weight:100 900;src:url("${fontBase()}/fonts/noto-serif-sinhala/NotoSerifSinhala-wght.woff2") format("woff2");unicode-range:U+0964-0965,U+0D81-0DF4,U+200C-200D,U+25CC}
@page{size:${rowW}mm ${size.h}mm;margin:0}
html,body{margin:0;padding:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.page{width:${rowW}mm;height:${size.h}mm;overflow:hidden;break-after:page;page-break-after:always}
.page:last-child{break-after:auto;page-break-after:auto}
.row{display:flex;gap:${gap}mm;transform:translate(${eff.x}mm,${eff.y}mm)}
${labelCss(size)}
</style></head><body>${rows.join("")}</body></html>`;
}

let labelFrame: HTMLIFrameElement | null = null;

function getLabelFrame(): HTMLIFrameElement {
  if (labelFrame && document.body.contains(labelFrame)) return labelFrame;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("title", "label-print");
  // Off-screen but with a real box so the label lays out at full size before
  // printing (a 0-size frame is what clipped receipts — see lib/print.ts).
  frame.style.position = "fixed";
  frame.style.top = "-10000px";
  frame.style.left = "-10000px";
  frame.style.width = "400px";
  frame.style.height = "400px";
  frame.style.border = "none";
  document.body.appendChild(frame);
  labelFrame = frame;
  return frame;
}

// Opens the OS print dialog with `copies` labels, one per page.
export function printLabelsInBrowser(content: LabelContent, copies: number): Promise<void> {
  const frame = getLabelFrame();
  return new Promise((resolve, reject) => {
    frame.onload = async () => {
      const win = frame.contentWindow;
      if (!win) return reject(new Error("Print frame unavailable"));
      try {
        // Sinhala names: wait for the bundled font so labels don't print in
        // a fallback font (capped, so a missing font never blocks printing).
        await Promise.race([win.document.fonts?.ready, new Promise((r) => setTimeout(r, 1500))]);
        win.focus();
        win.print();
        resolve();
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    frame.srcdoc = labelDocument(content, copies);
  });
}
