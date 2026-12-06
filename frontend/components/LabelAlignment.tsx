"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import JsBarcode from "jsbarcode";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useTranslation } from "@/components/I18nProvider";
import { api } from "@/lib/api";
import { COLUMN_OFFSET_LIMIT, columnOffset, labelSize, setAsZero, type ColumnOffset, type LabelSettings } from "@/lib/labelPrint";
import { clampMm, DOTS_PER_MM, parseTspl, snapMm, TSPL_FONTS, type TsplLabel, type TsplShape } from "@/lib/tsplPreview";

// Visual alignment for direct label printing: the roll drawn to scale
// (stickers, gaps, the 1.5/2 mm padding as dashed lines) with the printer's
// own program drawn over it.
//
//   Adjust:            drag the print (or use the arrows) — that sets
//                      "Move left/right" and "Move up/down".
//   Match test print:  print the alignment test, then drag the orange boxes
//                      to where they actually came out on the stickers (the
//                      right-hand handle spreads the columns). "Apply" turns
//                      that into the corrections.

const D = DOTS_PER_MM;
const LINER = 3 * D; // backing paper shown around the stickers
const ROWS = 2;
const PAD_X = 1.5 * D;
const PAD_Y = 2 * D;
const STEP = 0.25; // mm per arrow press

type Content = "label" | "align";
type Mode = "adjust" | "match";
type Product = { name: string; barcode: string; sellingPrice: number };

// A valid EAN-13 (JsBarcode refuses a wrong check digit; the preview then
// falls back to Code 128).
function validEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  const sum = code
    .slice(0, 12)
    .split("")
    .reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

function Barcode({ shape, color }: { shape: Extract<TsplShape, { type: "barcode" }>; color: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const ean = shape.kind === "EAN13" && validEan13(shape.code);
  // JsBarcode leaves 12 modules for the leading digit; the printer's x is
  // where the bars start.
  const lead = ean ? 12 * shape.narrow : 0;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    JsBarcode(el, shape.code, {
      format: ean ? "EAN13" : "CODE128",
      width: shape.narrow,
      height: shape.height,
      displayValue: true,
      fontSize: 18,
      textMargin: 2,
      margin: 0,
      background: "transparent",
      lineColor: color,
      font: "monospace",
    });
  }, [shape.code, ean, shape.narrow, shape.height, color]);
  return (
    <g transform={`translate(${shape.x - lead},${shape.y})`}>
      <svg ref={ref} overflow="visible" />
    </g>
  );
}

function Shapes({ label, color, faint }: { label: TsplLabel; color: string; faint?: boolean }) {
  return (
    <g opacity={faint ? 0.35 : 1}>
      {label.shapes.map((s, i) => {
        if (s.type === "text") {
          const [w, h] = TSPL_FONTS[s.font] ?? [8, 12];
          return (
            <text
              key={i}
              x={s.x}
              y={s.y + h * 0.82}
              fontFamily="ui-monospace, Menlo, Consolas, monospace"
              fontSize={h}
              fontWeight={600}
              fill={color}
              textLength={s.text.length * w}
              lengthAdjust="spacingAndGlyphs"
            >
              {s.text}
            </text>
          );
        }
        if (s.type === "barcode") return <Barcode key={i} shape={s} color={color} />;
        if (s.type === "box")
          return <rect key={i} x={s.x1} y={s.y1} width={s.x2 - s.x1} height={s.y2 - s.y1} fill="none" stroke={color} strokeWidth={s.thickness} />;
        return <rect key={i} x={s.x} y={s.y} width={s.w} height={s.h} fill={color} />;
      })}
    </g>
  );
}

export function LabelAlignment({
  settings,
  onChange,
  product,
}: {
  settings: LabelSettings;
  onChange: (patch: Partial<LabelSettings>) => void;
  product: Product;
}) {
  const { t } = useTranslation();
  const size = labelSize(settings.size);
  const [mode, setMode] = useState<Mode>("adjust");
  const [content, setContent] = useState<Content>("label");
  // What the arrows and dragging move: the whole row, or one sticker.
  const [target, setTarget] = useState<Target>("all");
  const shown: Content = mode === "match" ? "align" : content;
  const tgt: Target = typeof target === "number" && target >= size.cols ? "all" : target;

  // The program without any offsets: the preview applies the row and
  // per-sticker offsets itself, so dragging is instant (the printer gets the
  // same offsets in its program: SHIFT for the row's up/down, coordinates
  // for the rest).
  const [program, setProgram] = useState<TsplLabel | null>(null);
  const [error, setError] = useState(false);

  const base = useMemo(
    () => ({ size: settings.size, gap: settings.gapMm, rowGap: settings.rowGapMm }),
    [settings.size, settings.gapMm, settings.rowGapMm]
  );

  useEffect(() => {
    const id = setTimeout(async () => {
      try {
        const r = await api.post<{ program: string }>("/print/label/program", { kind: shown, ...base, offsetX: 0, offsetY: 0, product, copies: size.cols * ROWS });
        setProgram(parseTspl(r.program));
        setError(false);
      } catch {
        setError(true);
      }
    }, 120);
    return () => clearTimeout(id);
  }, [shown, base, product, size.cols]);

  // --- geometry (dots) ---
  const w = size.w * D;
  const h = size.h * D;
  const gap = (size.cols > 1 ? settings.gapMm : 0) * D;
  const pitch = w + gap;
  const rowGap = settings.rowGapMm * D;
  const rowW = size.cols * w + (size.cols - 1) * gap;
  const viewW = rowW + LINER * 2;
  const viewH = ROWS * h + (ROWS - 1) * rowGap + LINER * 2;
  const cols = Array.from({ length: size.cols }, (_, i) => i);
  const rowsY = Array.from({ length: ROWS }, (_, r) => LINER + r * (h + rowGap));

  // Shapes of each sticker column, from the offset-free program.
  const byColumn = useMemo(
    () => cols.map((i) => (program ? { ...program, shapes: program.shapes.filter((s) => shapeColumn(s, pitch) === i) } : null)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [program, pitch, size.cols]
  );

  // --- dragging ---
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: "move" | "spread"; x: number; y: number; start: MatchState } | null>(null);
  const [adjustDrag, setAdjustDrag] = useState<{ dx: number; dy: number } | null>(null); // dots, while dragging
  const [match, setMatch] = useState<MatchState>(EMPTY_MATCH); // dots

  // Dots per screen pixel. Drags are measured as mouse movement × scale, so
  // the page scrolling or reflowing during a drag can't add to it.
  const dotsPerPx = useCallback(() => {
    const ctm = svgRef.current?.getScreenCTM();
    return ctm && ctm.a ? 1 / ctm.a : 1;
  }, []);

  function start(e: ReactPointerEvent, kind: "move" | "spread") {
    e.preventDefault();
    e.stopPropagation();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    drag.current = { kind, x: e.clientX, y: e.clientY, start: match };
  }
  function move(e: ReactPointerEvent) {
    const d = drag.current;
    if (!d) return;
    const k = dotsPerPx();
    const ddx = (e.clientX - d.x) * k;
    const ddy = (e.clientY - d.y) * k;
    if (mode === "adjust") setAdjustDrag({ dx: ddx, dy: ddy });
    else if (d.kind === "spread") setMatch({ ...d.start, spread: d.start.spread + ddx / Math.max(1, size.cols - 1) });
    else setMatch(shiftMatch(d.start, tgt, ddx, ddy));
  }
  function end() {
    if (drag.current && mode === "adjust" && adjustDrag) nudge(adjustDrag.dx / D, adjustDrag.dy / D);
    drag.current = null;
    setAdjustDrag(null);
  }

  // Row offsets or one sticker's nudge, as stored.
  const columnsSaved = (): ColumnOffset[] => cols.map((i) => columnOffset(settings, i));
  function withColumn(i: number, f: (c: ColumnOffset) => ColumnOffset): ColumnOffset[] {
    return columnsSaved().map((c, k) => (k === i ? f(c) : c));
  }
  const lim = (v: number) => clampMm(snapMm(v), -COLUMN_OFFSET_LIMIT, COLUMN_OFFSET_LIMIT);

  // Moves the selected target by (mm) — or, in Match mode, the boxes.
  function nudge(xMm: number, yMm: number) {
    if (mode === "match") {
      setMatch((m) => shiftMatch(m, tgt, xMm * D, yMm * D));
      return;
    }
    if (tgt === "all") {
      onChange({
        offsetMm: clampMm(snapMm(settings.offsetMm + xMm), -10, 10),
        offsetYMm: clampMm(snapMm(settings.offsetYMm + yMm), -10, 10),
      });
    } else {
      onChange({ columnOffsets: withColumn(tgt, (c) => ({ x: lim(c.x + xMm), y: lim(c.y + yMm) })) });
    }
  }

  function onKey(e: React.KeyboardEvent) {
    const k: Record<string, [number, number]> = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] };
    const v = k[e.key];
    if (!v) return;
    e.preventDefault();
    nudge(v[0], v[1]);
  }

  // Match mode, in mm: how far off the real print is.
  const mm = (dots: number) => snapMm(dots / D);
  // The boxes were printed through the zero point, so how far off they came
  // out is the zero point's error: correct the zero point (and the gap), and
  // the preview keeps showing 0 mm.
  function applyMatch() {
    const cal = settings.calibration;
    onChange({
      calibration: {
        x: clampMm(snapMm(cal.x - mm(match.dx)), -10, 10),
        y: clampMm(snapMm(cal.y - mm(match.dy)), -10, 10),
        columns: cols.map((i) => {
          const c = cal.columns[i] ?? { x: 0, y: 0 };
          return { x: lim(c.x - mm(match.cols[i]?.dx ?? 0)), y: lim(c.y - mm(match.cols[i]?.dy ?? 0)) };
        }),
      },
      ...(size.cols > 1 ? { gapMm: clampMm(snapMm(settings.gapMm - mm(match.spread)), 0, 10) } : {}),
    });
    setMatch(EMPTY_MATCH);
    setMode("adjust");
  }
  const matchEmpty = !mm(match.dx) && !mm(match.dy) && !mm(match.spread) && match.cols.every((c) => !mm(c?.dx ?? 0) && !mm(c?.dy ?? 0));

  // "1.75 mm too far right, 2.75 mm too high · columns 1.25 mm too close together"
  function describeMatch(): string {
    const fmtMm = (v: number) => `${Math.abs(v).toFixed(2)} mm`;
    const where = (x: number, y: number) => {
      const out: string[] = [];
      if (x) out.push(t(x > 0 ? "labelAlign.tooRight" : "labelAlign.tooLeft", { mm: fmtMm(x) }));
      if (y) out.push(t(y > 0 ? "labelAlign.tooLow" : "labelAlign.tooHigh", { mm: fmtMm(y) }));
      return out;
    };
    const parts = where(mm(match.dx), mm(match.dy));
    if (mm(match.spread) && size.cols > 1)
      parts.push(t(match.spread > 0 ? "labelAlign.columnsWide" : "labelAlign.columnsClose", { mm: fmtMm(mm(match.spread)) }));
    cols.forEach((i) => {
      const c = match.cols[i];
      const p = c ? where(mm(c.dx), mm(c.dy)) : [];
      if (p.length) parts.push(`${t("labelAlign.sticker", { n: i + 1 })}: ${p.join(", ")}`);
    });
    return parts.length ? parts.join(" · ") : t("labelAlign.matchStart");
  }

  // Live offsets (mm): saved values plus any drag in progress.
  const dragMm = { x: (adjustDrag?.dx ?? 0) / D, y: (adjustDrag?.dy ?? 0) / D };
  const rowX = snapMm(settings.offsetMm + (tgt === "all" ? dragMm.x : 0));
  const rowY = snapMm(settings.offsetYMm + (tgt === "all" ? dragMm.y : 0));
  const colLive = (i: number): ColumnOffset => {
    const c = columnOffset(settings, i);
    return tgt === i ? { x: lim(c.x + dragMm.x), y: lim(c.y + dragMm.y) } : c;
  };

  const fmt = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)} mm`;
  const anyColumn = cols.some((i) => columnOffset(settings, i).x || columnOffset(settings, i).y);

  function reset() {
    if (tgt === "all") onChange({ offsetMm: 0, offsetYMm: 0 });
    else onChange({ columnOffsets: withColumn(tgt, () => ({ x: 0, y: 0 })) });
  }
  // --- zero point ---
  const [editingZero, setEditingZero] = useState(false);
  const cal = settings.calibration;
  const calCol = (i: number): ColumnOffset => cal.columns[i] ?? { x: 0, y: 0 };
  const anyAdjustment = Boolean(settings.offsetMm || settings.offsetYMm || anyColumn);
  function setZeroRow(patch: Partial<{ x: number; y: number }>) {
    onChange({ calibration: { ...cal, ...patch } });
  }
  function setZeroColumn(i: number, patch: Partial<ColumnOffset>) {
    onChange({ calibration: { ...cal, columns: cols.map((k) => (k === i ? { ...calCol(k), ...patch } : calCol(k))) } });
  }
  const zeroSummary = [
    `${t("labelPrint.offset")} ${fmt(cal.x)}`,
    `${t("labelPrint.offsetY")} ${fmt(cal.y)}`,
    ...cols.filter((i) => calCol(i).x || calCol(i).y).map((i) => `${t("labelAlign.sticker", { n: i + 1 })}: ${fmt(calCol(i).x)}, ${fmt(calCol(i).y)}`),
  ].join(" · ");
  const zeroInput = (value: number, onValue: (v: number) => void, label: string, limit: number) => (
    <label className="flex flex-col gap-1 text-xs font-medium text-foreground/70">
      {label}
      <input
        type="number"
        step={0.25}
        min={-limit}
        max={limit}
        value={value}
        onChange={(e) => onValue(clampMm(Number(e.target.value) || 0, -limit, limit))}
        className="w-24 rounded-lg border border-border bg-surface px-2 py-1.5 text-sm text-foreground tabular"
      />
    </label>
  );

  const resetDisabled = tgt === "all" ? !settings.offsetMm && !settings.offsetYMm : !columnOffset(settings, tgt).x && !columnOffset(settings, tgt).y;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-border p-0.5 text-sm" role="tablist">
          {(["adjust", "match"] as Mode[]).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`rounded-md px-3 py-1.5 font-medium ${mode === m ? "bg-brand text-brand-foreground" : "text-foreground/70 hover:bg-surface-muted"}`}
            >
              {t(m === "adjust" ? "labelAlign.modeAdjust" : "labelAlign.modeMatch")}
            </button>
          ))}
        </div>
        {mode === "adjust" && (
          <label className="flex items-center gap-2 text-sm text-foreground/70">
            {t("labelAlign.preview")}
            <select
              value={content}
              onChange={(e) => setContent(e.target.value as Content)}
              className="rounded-lg border border-border bg-surface px-2 py-1.5 text-sm text-foreground"
            >
              <option value="label">{t("labelAlign.previewLabel")}</option>
              <option value="align">{t("labelAlign.previewBoxes")}</option>
            </select>
          </label>
        )}
      </div>

      {size.cols > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-foreground/70">{t("labelAlign.move")}</span>
          <div className="inline-flex flex-wrap rounded-lg border border-border p-0.5" role="radiogroup" aria-label={t("labelAlign.move")}>
            {(["all", ...cols] as Target[]).map((v) => (
              <button
                key={String(v)}
                type="button"
                role="radio"
                aria-checked={tgt === v}
                onClick={() => setTarget(v)}
                className={`rounded-md px-3 py-1.5 font-medium ${tgt === v ? "bg-foreground text-background" : "text-foreground/70 hover:bg-surface-muted"}`}
              >
                {v === "all" ? t("labelAlign.allStickers") : t("labelAlign.sticker", { n: v + 1 })}
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="text-sm text-foreground/70">
        {t(mode === "adjust" ? "labelAlign.adjustHint" : "labelAlign.matchHint")} {tgt !== "all" && t("labelAlign.stickerHint", { n: tgt + 1 })}
      </p>

      <div className="overflow-x-auto rounded-xl border border-border bg-surface-muted p-3">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${viewW} ${viewH}`}
          className="mx-auto block w-full max-w-3xl cursor-grab touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-brand active:cursor-grabbing"
          role="application"
          aria-label={t("labelAlign.canvasLabel")}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onPointerDown={(e) => start(e, "move")}
        >
          {/* backing paper and stickers, to scale */}
          <rect x={0} y={0} width={viewW} height={viewH} rx={8} fill="#ece6c3" />
          {rowsY.map((y, r) =>
            cols.map((i) => (
              <g key={`${r}-${i}`}>
                <rect
                  x={LINER + i * pitch}
                  y={y}
                  width={w}
                  height={h}
                  rx={D}
                  fill="#ffffff"
                  stroke={tgt === i ? "#2563eb" : "#d8d2b0"}
                  strokeWidth={tgt === i ? 3 : 1}
                />
                <rect
                  x={LINER + i * pitch + PAD_X}
                  y={y + PAD_Y}
                  width={w - 2 * PAD_X}
                  height={h - 2 * PAD_Y}
                  fill="none"
                  stroke="#f08a8a"
                  strokeWidth={1}
                  strokeDasharray="4 3"
                />
              </g>
            ))
          )}

          {/* the print: printer image origin = first sticker's top-left,
              moved by the row offsets and each sticker's own nudge */}
          {rowsY.map((y, r) =>
            cols.map((i) => {
              const c = colLive(i);
              const col = byColumn[i];
              if (!col) return null;
              return (
                <g key={`p${r}-${i}`} transform={`translate(${LINER + (rowX + c.x) * D},${y + (rowY + c.y) * D})`}>
                  <Shapes label={col} color="#111827" faint={mode === "match"} />
                </g>
              );
            })
          )}

          {/* Match mode: orange boxes the user moves to where the test really printed */}
          {mode === "match" &&
            rowsY.map((y, r) =>
              cols.map((i) => {
                const col = byColumn[i];
                if (!col) return null;
                const c = columnOffset(settings, i);
                const m = match.cols[i] ?? { dx: 0, dy: 0 };
                const x0 = LINER + (settings.offsetMm + c.x) * D + match.dx + i * match.spread + m.dx;
                const y0 = y + (settings.offsetYMm + c.y) * D + match.dy + m.dy;
                return (
                  <g key={`m${r}-${i}`} transform={`translate(${x0},${y0})`}>
                    <Shapes label={col} color="#ea580c" />
                  </g>
                );
              })
            )}
          {mode === "match" && tgt === "all" && size.cols > 1 && (
            <circle
              cx={LINER + (settings.offsetMm + columnOffset(settings, size.cols - 1).x) * D + match.dx + (size.cols - 1) * (pitch + match.spread) + (match.cols[size.cols - 1]?.dx ?? 0) + w - D}
              cy={rowsY[0] + (settings.offsetYMm + columnOffset(settings, size.cols - 1).y) * D + match.dy + (match.cols[size.cols - 1]?.dy ?? 0) + h / 2}
              r={D * 1.6}
              fill="#ea580c"
              stroke="#fff"
              strokeWidth={3}
              style={{ cursor: "ew-resize" }}
              onPointerDown={(e) => start(e, "spread")}
            >
              <title>{t("labelAlign.spreadHandle")}</title>
            </circle>
          )}
        </svg>
        {error && <p className="mt-2 text-center text-sm text-danger">{t("labelAlign.previewFailed")}</p>}
      </div>

      <div className="flex min-h-[5.5rem] flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="secondary" aria-label={t("labelAlign.left")} onClick={() => nudge(-STEP, 0)} className="px-2.5">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <div className="flex flex-col gap-1.5">
            <Button type="button" variant="secondary" aria-label={t("labelAlign.up")} onClick={() => nudge(0, -STEP)} className="px-2.5 py-1">
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button type="button" variant="secondary" aria-label={t("labelAlign.down")} onClick={() => nudge(0, STEP)} className="px-2.5 py-1">
              <ArrowDown className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          <Button type="button" variant="secondary" aria-label={t("labelAlign.right")} onClick={() => nudge(STEP, 0)} className="px-2.5">
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
          <span className="ml-2 text-xs text-foreground/50">{t("labelAlign.step")}</span>
        </div>

        {mode === "adjust" ? (
          <div className="flex flex-col items-end gap-1 text-sm">
            <div className="flex flex-wrap items-center gap-4">
              {tgt !== "all" && <span className="font-semibold">{t("labelAlign.sticker", { n: tgt + 1 })}</span>}
              <span>
                {t("labelPrint.offset")}: <strong className="tabular">{fmt(tgt === "all" ? rowX : colLive(tgt).x)}</strong>
              </span>
              <span>
                {t("labelPrint.offsetY")}: <strong className="tabular">{fmt(tgt === "all" ? rowY : colLive(tgt).y)}</strong>
              </span>
              <Button type="button" variant="ghost" onClick={reset} disabled={resetDisabled}>
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                {t("labelAlign.reset")}
              </Button>
            </div>
            {tgt === "all" && anyColumn && (
              <p className="text-xs text-foreground/60 tabular">
                {cols
                  .filter((i) => columnOffset(settings, i).x || columnOffset(settings, i).y)
                  .map((i) => `${t("labelAlign.sticker", { n: i + 1 })}: ${fmt(columnOffset(settings, i).x)}, ${fmt(columnOffset(settings, i).y)}`)
                  .join(" · ")}
              </p>
            )}
            {tgt !== "all" && (
              <p className="text-xs text-foreground/60 tabular">{t("labelAlign.onTopOfRow", { x: fmt(rowX), y: fmt(rowY) })}</p>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <span className="tabular">{describeMatch()}</span>
            <Button type="button" variant="ghost" onClick={() => setMatch(EMPTY_MATCH)}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              {t("labelAlign.reset")}
            </Button>
            <Button type="button" onClick={applyMatch} disabled={matchEmpty}>
              {t("labelAlign.apply")}
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-foreground">{t("labelAlign.zeroTitle")}</p>
            <p className="text-xs text-foreground/60">{t("labelAlign.zeroHint")}</p>
            <p className="mt-1 text-sm tabular">{zeroSummary}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => onChange(setAsZero(settings))} disabled={!anyAdjustment}>
              {t("labelAlign.setZero")}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditingZero((v) => !v)} aria-expanded={editingZero}>
              {editingZero ? t("labelAlign.doneZero") : t("labelAlign.editZero")}
            </Button>
          </div>
        </div>
        {editingZero && (
          <div className="flex flex-col gap-3 border-t border-border-subtle pt-3">
            <div className="flex flex-wrap items-end gap-3">
              <span className="w-24 pb-2 text-sm font-medium">{t("labelAlign.zeroWhole")}</span>
              {zeroInput(cal.x, (v) => setZeroRow({ x: v }), t("labelPrint.offset"), 10)}
              {zeroInput(cal.y, (v) => setZeroRow({ y: v }), t("labelPrint.offsetY"), 10)}
            </div>
            {size.cols > 1 &&
              cols.map((i) => (
                <div key={i} className="flex flex-wrap items-end gap-3">
                  <span className="w-24 pb-2 text-sm font-medium">{t("labelAlign.sticker", { n: i + 1 })}</span>
                  {zeroInput(calCol(i).x, (v) => setZeroColumn(i, { x: v }), t("labelPrint.offset"), COLUMN_OFFSET_LIMIT)}
                  {zeroInput(calCol(i).y, (v) => setZeroColumn(i, { y: v }), t("labelPrint.offsetY"), COLUMN_OFFSET_LIMIT)}
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

type Target = "all" | number;
interface MatchState {
  dx: number;
  dy: number;
  spread: number; // extra per column
  cols: { dx: number; dy: number }[]; // one sticker's own displacement
}
const EMPTY_MATCH: MatchState = { dx: 0, dy: 0, spread: 0, cols: [] };

// Moves the whole set of boxes, or one sticker's box, by (dots).
function shiftMatch(m: MatchState, target: Target, dx: number, dy: number): MatchState {
  if (target === "all") return { ...m, dx: m.dx + dx, dy: m.dy + dy };
  const cols = [...m.cols];
  const c = cols[target] ?? { dx: 0, dy: 0 };
  cols[target] = { dx: c.dx + dx, dy: c.dy + dy };
  return { ...m, cols };
}

// Which sticker column a shape belongs to (by its left edge).
function shapeColumn(s: TsplShape, pitch: number): number {
  const x = s.type === "box" ? s.x1 : s.x;
  return Math.max(0, Math.floor(x / pitch));
}
