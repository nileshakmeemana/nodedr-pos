"use client";

import { useCallback, useId, useMemo, useState } from "react";
import { ChevronDown, Minus, Plus, Printer, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Toggle } from "@/components/ui/Toggle";
import { useTranslation } from "@/components/I18nProvider";
import { useToast } from "@/components/Toast";
import { useShopSettings } from "@/hooks/useShopSettings";
import { api, ApiError } from "@/lib/api";
import { currencySymbolOf } from "@/lib/format";
import {
  DEFAULT_LABEL_SETTINGS,
  LABEL_SIZES,
  MAX_COPIES,
  barcodeTooDenseFor,
  labelSizeName,
  rowWidthMm,
  clampCopies,
  defaultCopies,
  directLabelOptions,
  labelCss,
  labelHtml,
  labelSize,
  loadLabelSettings,
  printLabelsInBrowser,
  saveLabelSettings,
  type LabelProduct,
  type LabelSettings,
} from "@/lib/labelPrint";

// A product as far as label printing cares. `id` is only needed for the
// direct-USB path (the backend looks the product up); `stock` seeds the
// "one label per unit" copies option.
export type PrintableProduct = LabelProduct & { id?: number; stock?: number | null };

// ---- settings --------------------------------------------------------------

// Per-device label printer settings, loaded once from localStorage and saved
// on every change.
export function useLabelSettings() {
  // Only rendered client-side (inside dialogs / the settings tab), but guard
  // the server render anyway.
  const [settings, setSettings] = useState<LabelSettings>(() =>
    typeof window === "undefined" ? { ...DEFAULT_LABEL_SETTINGS } : loadLabelSettings()
  );
  const update = useCallback((patch: Partial<LabelSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveLabelSettings(next);
      return next;
    });
  }, []);
  return [settings, update] as const;
}

// ---- printing --------------------------------------------------------------

export function usePrintLabel() {
  const { t } = useTranslation();
  const { show } = useToast();
  const { data: shop } = useShopSettings();
  const symbol = currencySymbolOf(shop);
  const shopName = shop?.shopName;

  return useCallback(
    async (product: PrintableProduct, copies: number, settings: LabelSettings): Promise<boolean> => {
      const n = clampCopies(copies);
      try {
        if (settings.method === "usb") {
          if (!product.id) {
            show(t("labelPrint.usbNeedsSaved"), "error");
            return false;
          }
          await api.post("/print/label", { productId: product.id, copies: n, ...directLabelOptions(settings) });
          show(t("labelPrint.sentToPrinter", { count: n }), "success");
        } else {
          await printLabelsInBrowser({ product, shopName, symbol, settings }, n);
        }
        return true;
      } catch (err) {
        show(err instanceof ApiError ? err.message : t("labelPrint.printFailed"), "error");
        return false;
      }
    },
    [show, t, shopName, symbol]
  );
}

// ---- preview ---------------------------------------------------------------

// A true-to-size picture of the label (same HTML/CSS that gets printed),
// scaled up on screen so it's easy to read.
export function LabelPreview({ product, settings }: { product: LabelProduct; settings: LabelSettings }) {
  const { data: shop } = useShopSettings();
  const symbol = currencySymbolOf(shop);
  const scopeId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const scope = `.lblprev-${scopeId}`;
  const size = labelSize(settings.size);
  const shopName = shop?.shopName;
  // Barcode SVGs are drawn with `document`; this only ever renders on the
  // client (inside dialogs / the settings tab), the guard covers a server pass.
  const html = useMemo(() => {
    if (typeof document === "undefined") return "";
    try {
      return labelHtml({ product, shopName, symbol, settings });
    } catch {
      return "";
    }
  }, [product, shopName, symbol, settings]);

  // A whole row of stickers (one on single-column stock), as it comes off
  // the roll. 1mm ≈ 3.78px at 96dpi; scale so the preview is ~300px wide.
  const gap = size.cols > 1 ? settings.gapMm : 0;
  const rowW = rowWidthMm(size, gap);
  const zoom = Math.min(2.4, 300 / (rowW * 3.78));
  const css = useMemo(() => labelCss(size, scope), [size, scope]);

  return (
    <div className="flex flex-col items-center gap-1.5">
      <style>{css}</style>
      <div className="overflow-hidden rounded-md border border-border bg-[#e9ece8] shadow-sm" style={{ width: `${rowW * zoom}mm`, height: `${size.h * zoom}mm` }}>
        <div
          className={`lblprev-${scopeId} flex`}
          style={{ transform: `scale(${zoom})`, transformOrigin: "top left", width: `${rowW}mm`, height: `${size.h}mm`, gap: `${gap}mm` }}
        >
          {Array.from({ length: size.cols }, (_, i) => (
            <div key={i} className="bg-white" dangerouslySetInnerHTML={{ __html: html }} />
          ))}
        </div>
      </div>
      <span className="text-xs text-foreground/50">
        {labelSizeName(size)}
        {size.cols > 1 ? ` · ${rowW} × ${size.h} mm` : ""}
      </span>
    </div>
  );
}

// ---- setup form ------------------------------------------------------------

export function LabelPrinterSettingsForm({
  settings,
  onChange,
  showAfterAddOptions = true,
}: {
  settings: LabelSettings;
  onChange: (patch: Partial<LabelSettings>) => void;
  showAfterAddOptions?: boolean;
}) {
  const { t } = useTranslation();
  const name = useId();
  const select = "w-full rounded-lg border border-border bg-surface px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand";
  const radio = (active: boolean) =>
    `flex cursor-pointer flex-col gap-0.5 rounded-lg border p-3 text-sm transition-colors ${active ? "border-brand bg-brand-soft" : "border-border hover:bg-surface-muted"}`;

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-sm font-medium text-foreground">{t("labelPrint.connection")}</legend>
        <label className={radio(settings.method === "usb")}>
          <span className="flex items-center gap-2 font-medium">
            <input type="radio" name={`${name}-method`} checked={settings.method === "usb"} onChange={() => onChange({ method: "usb" })} className="accent-[var(--brand)]" />
            {t("labelPrint.methodUsb")}
          </span>
          <span className="pl-6 text-xs text-foreground/60">{t("labelPrint.methodUsbHint")}</span>
        </label>
        <label className={radio(settings.method === "browser")}>
          <span className="flex items-center gap-2 font-medium">
            <input type="radio" name={`${name}-method`} checked={settings.method === "browser"} onChange={() => onChange({ method: "browser" })} className="accent-[var(--brand)]" />
            {t("labelPrint.methodBrowser")}
          </span>
          <span className="pl-6 text-xs text-foreground/60">{t("labelPrint.methodBrowserHint")}</span>
        </label>
      </fieldset>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
          {t("labelPrint.labelSize")}
          <select className={select} value={settings.size} onChange={(e) => onChange({ size: e.target.value })}>
            {LABEL_SIZES.map((s) => (
              <option key={s.id} value={s.id}>
                {labelSizeName(s)}
              </option>
            ))}
          </select>
        </label>
        {settings.method === "usb" ? (
          <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
            {t("labelPrint.language")}
            <select className={select} value={settings.language} onChange={(e) => onChange({ language: e.target.value as LabelSettings["language"] })}>
              <option value="tspl">{t("labelPrint.langTspl")}</option>
              <option value="zpl">{t("labelPrint.langZpl")}</option>
              <option value="epl">{t("labelPrint.langEpl")}</option>
            </select>
          </label>
        ) : (
          <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
            {t("labelPrint.defaultCopies")}
            <select className={select} value={settings.copiesMode} onChange={(e) => onChange({ copiesMode: e.target.value as LabelSettings["copiesMode"] })}>
              <option value="one">{t("labelPrint.copiesOne")}</option>
              <option value="stock">{t("labelPrint.copiesStock")}</option>
            </select>
          </label>
        )}
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-foreground/50">{t("labelPrint.calibration")}</p>
        <div className="grid grid-cols-2 gap-3">
          {labelSize(settings.size).cols > 1 && (
            <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
              {t("labelPrint.gap")}
              <input type="number" min={0} max={10} step={0.25} value={settings.gapMm} onChange={(e) => onChange({ gapMm: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })} className={select} />
            </label>
          )}
          {settings.method === "usb" && (
            <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
              {t("labelPrint.rowGap")}
              <input type="number" min={0} max={10} step={0.25} value={settings.rowGapMm} onChange={(e) => onChange({ rowGapMm: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })} className={select} />
            </label>
          )}
          <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
            {t("labelPrint.offset")}
            <input type="number" min={-10} max={10} step={0.25} value={settings.offsetMm} onChange={(e) => onChange({ offsetMm: Math.max(-10, Math.min(10, Number(e.target.value) || 0)) })} className={select} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
            {t("labelPrint.offsetY")}
            <input type="number" min={-10} max={10} step={0.25} value={settings.offsetYMm} onChange={(e) => onChange({ offsetYMm: Math.max(-10, Math.min(10, Number(e.target.value) || 0)) })} className={select} />
          </label>
        </div>
        <p className="text-xs text-foreground/60">{t("labelPrint.calibrationHint")}</p>
        {settings.method === "browser" && labelSize(settings.size).cols > 1 && (
          <p className="text-xs text-foreground/60">
            {t("labelPrint.paperHint", { w: rowWidthMm(labelSize(settings.size), settings.gapMm), h: labelSize(settings.size).h })}
          </p>
        )}
      </div>

      {settings.method === "usb" && (
        <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground">
          {t("labelPrint.defaultCopies")}
          <select className={select} value={settings.copiesMode} onChange={(e) => onChange({ copiesMode: e.target.value as LabelSettings["copiesMode"] })}>
            <option value="one">{t("labelPrint.copiesOne")}</option>
            <option value="stock">{t("labelPrint.copiesStock")}</option>
          </select>
        </label>
      )}

      {settings.method === "browser" && (
        <div className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-foreground/50">{t("labelPrint.onLabel")}</p>
          <Toggle label={t("labelPrint.showShopName")} checked={settings.showShopName} onChange={(v) => onChange({ showShopName: v })} />
          <Toggle label={t("labelPrint.showName")} checked={settings.showName} onChange={(v) => onChange({ showName: v })} />
          <Toggle label={t("labelPrint.showPrice")} checked={settings.showPrice} onChange={(v) => onChange({ showPrice: v })} />
        </div>
      )}

      {showAfterAddOptions && (
        <div className="flex flex-col gap-3 rounded-lg border border-border-subtle p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-foreground/50">{t("labelPrint.afterAdding")}</p>
          <Toggle
            label={t("labelPrint.promptAfterAdd")}
            description={t("labelPrint.promptAfterAddHint")}
            checked={settings.promptAfterAdd}
            onChange={(v) => onChange({ promptAfterAdd: v, autoPrintAfterAdd: v ? settings.autoPrintAfterAdd : false })}
          />
          <Toggle
            label={t("labelPrint.autoPrint")}
            description={t("labelPrint.autoPrintHint")}
            checked={settings.autoPrintAfterAdd}
            onChange={(v) => onChange({ autoPrintAfterAdd: v, promptAfterAdd: v ? true : settings.promptAfterAdd })}
          />
        </div>
      )}
    </div>
  );
}

// ---- print panel -----------------------------------------------------------

export function BarcodePrintPanel({ product, initialCopies }: { product: PrintableProduct; initialCopies?: number }) {
  const { t } = useTranslation();
  const [settings, update] = useLabelSettings();
  const print = usePrintLabel();
  const [copies, setCopies] = useState(() => initialCopies ?? defaultCopies(settings, product.stock));
  // On multi-across rolls the stepper moves a whole row at a time.
  const perRow = labelSize(settings.size).cols;
  const step = perRow;
  const [busy, setBusy] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const copiesId = useId();

  const usbBlocked = settings.method === "usb" && !product.id;

  async function onPrint() {
    setBusy(true);
    try {
      await print(product, copies, settings);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <LabelPreview product={product} settings={settings} />

      <div className="flex items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={copiesId} className="text-sm font-medium text-foreground">
            {t("labelPrint.copies")}
          </label>
          <div className="flex items-center rounded-lg border border-border">
            <button type="button" aria-label={t("labelPrint.fewer")} onClick={() => setCopies((c) => clampCopies(c - step))} className="px-2.5 py-2.5 text-foreground/70 hover:bg-surface-muted">
              <Minus className="h-4 w-4" aria-hidden="true" />
            </button>
            <input
              id={copiesId}
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_COPIES}
              value={copies}
              onChange={(e) => setCopies(clampCopies(Number(e.target.value)))}
              className="w-16 border-x border-border bg-surface py-2 text-center text-sm text-foreground focus:outline-none"
            />
            <button type="button" aria-label={t("labelPrint.more")} onClick={() => setCopies((c) => clampCopies(c + step))} className="px-2.5 py-2.5 text-foreground/70 hover:bg-surface-muted">
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
        <Button type="button" onClick={onPrint} disabled={busy || usbBlocked} className="flex-1">
          <Printer className="h-4 w-4" aria-hidden="true" />
          {busy ? t("labelPrint.printing") : t("labelPrint.print", { count: copies })}
        </Button>
      </div>
      {perRow > 1 && <p className="-mt-2 text-xs text-foreground/60">{t("labelPrint.rows", { rows: Math.ceil(copies / perRow), perRow })}</p>}
      {usbBlocked && <p className="text-xs text-danger">{t("labelPrint.usbNeedsSaved")}</p>}
      {barcodeTooDenseFor(product.barcode, settings.size) && (
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-foreground/80">{t("labelPrint.tooDense")}</p>
      )}

      <div className="rounded-lg border border-border">
        <button
          type="button"
          onClick={() => setSetupOpen((v) => !v)}
          aria-expanded={setupOpen}
          className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium text-foreground"
        >
          <span className="flex items-center gap-2">
            <Settings2 className="h-4 w-4 text-foreground/60" aria-hidden="true" />
            {t("labelPrint.printerSetup")}
            <span className="font-normal text-foreground/50">
              · {settings.method === "usb" ? t("labelPrint.methodUsbShort") : t("labelPrint.methodBrowserShort")}, {labelSizeName(labelSize(settings.size))}
            </span>
          </span>
          <ChevronDown className={`h-4 w-4 transition-transform ${setupOpen ? "rotate-180" : ""}`} aria-hidden="true" />
        </button>
        {setupOpen && (
          <div className="border-t border-border p-3">
            <LabelPrinterSettingsForm settings={settings} onChange={update} />
          </div>
        )}
      </div>
    </div>
  );
}

// ---- after "Add product" -----------------------------------------------------

export function BarcodePrintModal({ product, onClose }: { product: PrintableProduct; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Modal title={t("labelPrint.title")} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-foreground/70">{t("labelPrint.addedIntro", { name: product.name })}</p>
        <BarcodePrintPanel product={product} />
        <div className="flex justify-end border-t border-border-subtle pt-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t("labelPrint.done")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
