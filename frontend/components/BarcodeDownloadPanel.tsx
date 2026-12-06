"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { BarcodeCanvas } from "@/components/BarcodeCanvas";
import { useTranslation } from "@/components/I18nProvider";
import { useShopSettings } from "@/hooks/useShopSettings";
import { currencySymbolOf, formatMoney } from "@/lib/format";

// Shared by BarcodeLabelModal (Inventory row, after a product is saved) and
// ProductModal (right where the barcode is generated, before saving) — one
// implementation so a fix here applies everywhere the barcode can be
// downloaded. Downloads the barcode as a PNG/JPG image for use in other label
// software, with the product name above it and the price below (each can be
// switched off). In-app label printing lives in components/LabelPrint.tsx.

const SCALE = 3; // export at 3× so the bars stay sharp when the image is printed
const PAD = 14;

// Splits text into at most `maxLines` lines that fit `maxWidth`, ending the
// last one with "…" if the text is longer.
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(next).width <= maxWidth || !line) {
      line = next;
      continue;
    }
    lines.push(line);
    line = words[i];
    if (lines.length === maxLines) {
      line = "";
      break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  const used = lines.join(" ").split(/\s+/).filter(Boolean).length;
  if (used < words.length && lines.length) {
    let last = lines[lines.length - 1];
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last.trimEnd()}…`;
  }
  // A single word wider than the label: shorten it.
  return lines.map((l) => {
    if (ctx.measureText(l).width <= maxWidth) return l;
    let s = l;
    while (s && ctx.measureText(`${s}…`).width > maxWidth) s = s.slice(0, -1);
    return `${s}…`;
  });
}

export function BarcodeDownloadPanel({ value, name, price }: { value: string; name?: string; price?: number | null }) {
  const { t } = useTranslation();
  const { data: shop } = useShopSettings();
  const symbol = currencySymbolOf(shop);
  const canvasId = useId();
  const outRef = useRef<HTMLCanvasElement>(null);
  const [format, setFormat] = useState<"EAN13" | "QR">("EAN13");
  const [imageType, setImageType] = useState<"png" | "jpg">("png");
  const [withName, setWithName] = useState(true);
  const [withPrice, setWithPrice] = useState(true);

  const nameText = (name ?? "").trim();
  const hasPrice = typeof price === "number" && Number.isFinite(price);
  const priceText = hasPrice ? formatMoney(price, symbol) : "";
  const showName = withName && Boolean(nameText);
  const showPrice = withPrice && hasPrice;

  // Compose name + barcode + price onto one white image. Runs after
  // BarcodeCanvas (a child, so its effect has already drawn the code).
  useEffect(() => {
    let cancelled = false;
    async function compose() {
      const code = document.getElementById(canvasId) as HTMLCanvasElement | null;
      const out = outRef.current;
      if (!code || !out || !code.width) return;
      const family = getComputedStyle(document.body).fontFamily || "sans-serif";
      const nameFont = `600 15px ${family}`;
      const priceFont = `700 20px ${family}`;
      // Sinhala/Tamil glyphs come from a web font: make sure it's loaded
      // before measuring, or the first export would use a fallback font.
      try {
        await Promise.all([
          showName ? document.fonts.load(nameFont, nameText) : null,
          showPrice ? document.fonts.load(priceFont, priceText) : null,
        ]);
      } catch {
        // draw with whatever is available
      }
      if (cancelled) return;

      const measure = document.createElement("canvas").getContext("2d")!;
      const width = Math.max(code.width, 200) + PAD * 2;
      measure.font = nameFont;
      const nameLines = showName ? wrap(measure, nameText, width - PAD * 2, 2) : [];
      const nameH = nameLines.length * 19;
      const priceH = showPrice ? 26 : 0;
      const height = PAD + nameH + (nameH ? 6 : 0) + code.height + (priceH ? 4 : 0) + priceH + PAD;

      out.width = width * SCALE;
      out.height = height * SCALE;
      out.style.width = `${width}px`;
      const ctx = out.getContext("2d")!;
      ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#000000";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";

      let y = PAD;
      ctx.font = nameFont;
      for (const line of nameLines) {
        ctx.fillText(line, width / 2, y);
        y += 19;
      }
      if (nameH) y += 6;
      ctx.imageSmoothingEnabled = false; // crisp bars when scaled up
      ctx.drawImage(code, Math.round((width - code.width) / 2), y);
      y += code.height;
      if (showPrice) {
        y += 4;
        ctx.font = priceFont;
        ctx.fillText(priceText, width / 2, y);
      }
    }
    compose();
    return () => {
      cancelled = true;
    };
  }, [canvasId, value, format, showName, showPrice, nameText, priceText]);

  function download() {
    const out = outRef.current;
    if (!out) return;
    const link = document.createElement("a");
    // The composed image already has a white background, so JPEG (no alpha)
    // looks the same as PNG.
    link.download = `${value}.${imageType}`;
    link.href = imageType === "jpg" ? out.toDataURL("image/jpeg", 0.95) : out.toDataURL("image/png");
    link.click();
  }

  if (!value) return null;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setFormat("EAN13")}
          className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
            format === "EAN13" ? "border-brand bg-brand text-brand-foreground" : "border-border text-foreground/70 hover:bg-surface-muted"
          }`}
        >
          {t("barcodePanel.barcode")}
        </button>
        <button
          type="button"
          onClick={() => setFormat("QR")}
          className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
            format === "QR" ? "border-brand bg-brand text-brand-foreground" : "border-border text-foreground/70 hover:bg-surface-muted"
          }`}
        >
          {t("barcodePanel.qrCode")}
        </button>
      </div>

      {(nameText || hasPrice) && (
        <div className="flex flex-col gap-2 rounded-lg border border-border-subtle p-3">
          {nameText && <Toggle label={t("barcodePanel.includeName")} checked={withName} onChange={setWithName} />}
          {hasPrice && <Toggle label={t("barcodePanel.includePrice")} checked={withPrice} onChange={setWithPrice} />}
        </div>
      )}

      <div className="flex justify-center overflow-hidden rounded-lg border border-border bg-white p-3">
        {/* The bare code, drawn off-screen and composed into the image below. */}
        <BarcodeCanvas value={value} format={format} id={canvasId} className="hidden" />
        <canvas ref={outRef} className="h-auto max-w-full" aria-label={t("barcodePanel.previewAlt")} role="img" />
      </div>

      <div className="flex items-center justify-center gap-3 text-sm">
        <span className="text-foreground/60">{t("barcodePanel.downloadAs")}</span>
        <label className="flex items-center gap-1.5">
          <input type="radio" name={`${canvasId}-image-type`} checked={imageType === "png"} onChange={() => setImageType("png")} />
          PNG
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name={`${canvasId}-image-type`} checked={imageType === "jpg"} onChange={() => setImageType("jpg")} />
          JPG
        </label>
      </div>

      <Button type="button" variant="secondary" onClick={download} className="w-full">
        <Download className="h-4 w-4" aria-hidden="true" />
        {t("barcodePanel.download", { format: imageType.toUpperCase() })}
      </Button>
    </div>
  );
}
