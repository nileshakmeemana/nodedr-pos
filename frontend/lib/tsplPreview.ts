// Reads a TSPL label program (as the backend sends it to the label printer)
// into shapes for the on-screen alignment preview, so the preview shows
// exactly what the printer is told to print. Units are printer dots
// (8 per mm at 203 dpi). Only the commands Storely POS writes are read.

export const DOTS_PER_MM = 8;

// TSPL built-in bitmap fonts: [width, height] in dots per character.
export const TSPL_FONTS: Record<string, [number, number]> = {
  "1": [8, 12],
  "2": [12, 20],
  "3": [16, 24],
  "4": [24, 32],
  "5": [32, 48],
};

export type TsplShape =
  | { type: "text"; x: number; y: number; font: string; text: string }
  | { type: "barcode"; x: number; y: number; kind: "EAN13" | "128"; height: number; narrow: number; code: string }
  | { type: "box"; x1: number; y1: number; x2: number; y2: number; thickness: number }
  | { type: "bar"; x: number; y: number; w: number; h: number };

export interface TsplLabel {
  widthMm: number;
  heightMm: number;
  rowGapMm: number;
  shift: number; // dots, + = down
  shapes: TsplShape[]; // the first row's image
  rows: number; // rows the program prints
}

const num = (s: string) => Number(s.trim());
// Splits a TSPL argument list on commas outside double quotes.
function args(rest: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of rest) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}
const unquote = (s: string) => s.replace(/^"|"$/g, "");

export function parseTspl(program: string): TsplLabel {
  const label: TsplLabel = { widthMm: 0, heightMm: 0, rowGapMm: 0, shift: 0, shapes: [], rows: 0 };
  let block = 0; // CLS blocks seen; only the first is drawn
  for (const raw of program.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^([A-Z]+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, cmd, rest] = m;
    const a = args(rest);
    switch (cmd) {
      case "SIZE":
        label.widthMm = parseFloat(a[0]);
        label.heightMm = parseFloat(a[1]);
        break;
      case "GAP":
        label.rowGapMm = parseFloat(a[0]);
        break;
      case "SHIFT":
        label.shift = num(a[a.length - 1]) || 0;
        break;
      case "CLS":
        block += 1;
        break;
      case "PRINT":
        label.rows += num(a[0]) || 1;
        break;
      case "TEXT":
        if (block === 1) label.shapes.push({ type: "text", x: num(a[0]), y: num(a[1]), font: unquote(a[2]), text: unquote(a.slice(6).join(",")) });
        break;
      case "BARCODE":
        if (block === 1)
          label.shapes.push({
            type: "barcode",
            x: num(a[0]),
            y: num(a[1]),
            kind: unquote(a[2]) === "EAN13" ? "EAN13" : "128",
            height: num(a[3]),
            narrow: num(a[6]),
            code: unquote(a.slice(8).join(",")),
          });
        break;
      case "BOX":
        if (block === 1) label.shapes.push({ type: "box", x1: num(a[0]), y1: num(a[1]), x2: num(a[2]), y2: num(a[3]), thickness: num(a[4]) || 1 });
        break;
      case "BAR":
        if (block === 1) label.shapes.push({ type: "bar", x: num(a[0]), y: num(a[1]), w: num(a[2]), h: num(a[3]) });
        break;
    }
  }
  return label;
}

// Snaps a millimetre value to the 0.25 mm steps the settings use.
export const snapMm = (mm: number) => Math.round(mm * 4) / 4;
export const clampMm = (mm: number, min: number, max: number) => Math.max(min, Math.min(max, mm));
