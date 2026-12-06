"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Crosshair, Printer, SquareDashed } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { LabelPreview, LabelPrinterSettingsForm, useLabelSettings } from "@/components/LabelPrint";
import { LabelAlignment } from "@/components/LabelAlignment";
import { PrinterRoleSelect, type InstalledPrinter, type RolePick } from "@/components/PrinterRoleSelect";
import { useTranslation } from "@/components/I18nProvider";
import { useToast } from "@/components/Toast";
import { api, ApiError } from "@/lib/api";
import { directLabelOptions, printLabelsInBrowser } from "@/lib/labelPrint";
import { useShopSettings } from "@/hooks/useShopSettings";
import { currencySymbolOf } from "@/lib/format";

// Per-device barcode label printer setup (stored in this browser, not on the
// server), with a test print for either connection type.
export function LabelPrinterTab() {
  const { t } = useTranslation();
  const { show } = useToast();
  const { data: shop } = useShopSettings();
  const [settings, update] = useLabelSettings();
  const [busy, setBusy] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [aligning, setAligning] = useState(false);
  // Windows: which installed printer the direct method prints to.
  const [devices, setDevices] = useState<{ printers: { list: InstalledPrinter[] }; assigned?: { label: string | null }; roles?: { label: RolePick } } | null>(null);
  const loadDevices = useCallback(async () => {
    try {
      setDevices(await api.get("/devices"));
    } catch {
      setDevices(null);
    }
  }, []);
  useEffect(() => {
    if (settings.method !== "usb") return;
    const id = setTimeout(loadDevices, 0);
    return () => clearTimeout(id);
  }, [settings.method, loadDevices]);
  // A structurally valid internal EAN-13 (GS1 "20" prefix), never a real product.
  const testName = t("labelPrint.testProduct");
  const sample = useMemo(() => ({ barcode: "2000000000008", name: testName, sellingPrice: 1250 }), [testName]);

  async function testPrint() {
    setBusy(true);
    try {
      if (settings.method === "usb") {
        await api.post("/print/label/test", directLabelOptions(settings));
        show(t("labelPrint.sentToPrinter", { count: 1 }), "success");
      } else {
        await printLabelsInBrowser({ product: sample, shopName: shop?.shopName, symbol: currencySymbolOf(shop), settings }, 1);
      }
    } catch (err) {
      show(err instanceof ApiError ? err.message : t("labelPrint.printFailed"), "error");
    } finally {
      setBusy(false);
    }
  }

  // The printer feeds a few blank stickers to measure the label and gap.
  async function calibrate() {
    setCalibrating(true);
    try {
      await api.post("/print/label/calibrate", directLabelOptions(settings));
      show(t("labelPrint.calibrateSent"), "success");
    } catch (err) {
      show(err instanceof ApiError ? err.message : t("labelPrint.calibrateFailed"), "error");
    } finally {
      setCalibrating(false);
    }
  }

  // Three rows of boxes, one 1 mm inside each sticker.
  async function alignmentTest() {
    setAligning(true);
    try {
      await api.post("/print/label/align", directLabelOptions(settings));
      show(t("labelPrint.alignSent"), "success");
    } catch (err) {
      show(err instanceof ApiError ? err.message : t("labelPrint.alignFailed"), "error");
    } finally {
      setAligning(false);
    }
  }

  return (
    <div className="grid max-w-4xl grid-cols-1 gap-6 lg:grid-cols-[1fr_auto]">
      <Card className="p-6">
        <p className="mb-4 text-sm text-foreground/70">{t("labelPrint.settingsIntro")}</p>
        <LabelPrinterSettingsForm settings={settings} onChange={update} />
        {settings.method === "usb" && devices?.roles && (
          <div className="mt-5 border-t border-border-subtle pt-4">
            <PrinterRoleSelect role="label" printers={devices.printers.list} assigned={devices.assigned?.label ?? null} pick={devices.roles.label} onSaved={loadDevices} />
          </div>
        )}
      </Card>
      <div className="flex flex-col items-center gap-4">
        <LabelPreview product={sample} settings={settings} />
        <Button type="button" variant="secondary" onClick={testPrint} disabled={busy}>
          <Printer className="h-4 w-4" aria-hidden="true" />
          {busy ? t("labelPrint.printing") : t("labelPrint.testPrint")}
        </Button>
        {settings.method === "usb" && (
          <div className="flex max-w-60 flex-col items-center gap-1.5 text-center">
            <Button type="button" variant="ghost" onClick={alignmentTest} disabled={aligning}>
              <SquareDashed className="h-4 w-4" aria-hidden="true" />
              {t("labelPrint.alignTest")}
            </Button>
            <p className="text-xs text-foreground/60">{t("labelPrint.alignHint")}</p>
          </div>
        )}
        {settings.method === "usb" && (
          <div className="flex max-w-60 flex-col items-center gap-1.5 text-center">
            <Button type="button" variant="ghost" onClick={calibrate} disabled={calibrating}>
              <Crosshair className="h-4 w-4" aria-hidden="true" />
              {t("labelPrint.calibrate")}
            </Button>
            <p className="text-xs text-foreground/60">{t("labelPrint.calibrateHint")}</p>
          </div>
        )}
      </div>
      {settings.method === "usb" && (
        <Card className="p-6 lg:col-span-2">
          <h3 className="mb-1 text-base font-semibold text-foreground">{t("labelAlign.title")}</h3>
          <LabelAlignment settings={settings} onChange={update} product={sample} />
        </Card>
      )}
    </div>
  );
}
