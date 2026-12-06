"use client";

import { useCallback, useEffect, useState } from "react";
import { Archive, Camera, Printer, RefreshCw, ScanBarcode, Tag, Usb } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Bits";
import { CameraScannerModal } from "@/components/CameraScannerModal";
import { PrinterRoleSelect, type InstalledPrinter, type RolePick } from "@/components/PrinterRoleSelect";
import { useLabelSettings } from "@/components/LabelPrint";
import { useTranslation } from "@/components/I18nProvider";
import { useToast } from "@/components/Toast";
import { useBarcodeScanner } from "@/hooks/useBarcodeScanner";
import { api, ApiError } from "@/lib/api";
import { directLabelOptions, labelSize, labelSizeName } from "@/lib/labelPrint";
import type { TranslationKey } from "@/lib/i18n";
import type { ShopSettings } from "@/lib/types";

interface UsbDevice {
  id: string;
  vendor: string | null;
  kind: string;
  name?: string | null;
  status?: "ok" | "noDriver" | "problem";
}

interface DeviceReport {
  platform: string;
  printers: { available: boolean; list: InstalledPrinter[] };
  usb: { available: boolean; list: UsbDevice[] };
  direct: { canPrint: boolean; id: string | null };
  // Windows: which installed printer prints receipts / labels.
  assigned?: { receipt: string | null; label: string | null };
  roles?: { receipt: RolePick; label: RolePick };
}

const KIND_KEY: Record<string, TranslationKey> = {
  printer: "devices.kind.printer",
  scanner: "devices.kind.scanner",
  input: "devices.kind.input",
  camera: "devices.kind.camera",
  storage: "devices.kind.storage",
  serial: "devices.kind.serial",
  wireless: "devices.kind.wireless",
  other: "devices.kind.other",
};

function Section({ icon: Icon, title, status, children }: { icon: typeof Printer; title: string; status?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className="flex flex-col gap-3 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Icon className="h-5 w-5 text-foreground/60" aria-hidden="true" />
          {title}
        </h2>
        {status}
      </div>
      {children}
    </Card>
  );
}

// Settings → Devices: everything the till is connected to, with a live test
// for each. Hardware the browser can't see (a printer's paper, a drawer's
// lock) is checked by a test action instead of a status light.
export function DevicesTab({ settings, openTab }: { settings: ShopSettings; openTab: (tab: "Payments" | "Label printer") => void }) {
  const { t } = useTranslation();
  const { show } = useToast();
  const [labels] = useLabelSettings();
  const [report, setReport] = useState<DeviceReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastScan, setLastScan] = useState<{ code: string; at: Date } | null>(null);
  const [cameras, setCameras] = useState<number | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraScan, setCameraScan] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setReport(await api.get<DeviceReport>("/devices"));
    } catch (err) {
      show(err instanceof ApiError ? err.message : t("devices.loadFailed"), "error");
    } finally {
      setLoading(false);
    }
    try {
      const list = await navigator.mediaDevices?.enumerateDevices?.();
      setCameras(list ? list.filter((d) => d.kind === "videoinput").length : 0);
    } catch {
      setCameras(0);
    }
  }, [show, t]);

  useEffect(() => {
    // Initial load runs once the tab opens; refresh() updates state when its
    // requests finish, not synchronously.
    const id = setTimeout(refresh, 0);
    return () => clearTimeout(id);
  }, [refresh]);

  // A scanner is a keyboard that types very fast and ends with Enter: the same
  // detector the POS uses tells it apart from a person typing.
  useBarcodeScanner({ onScan: (code) => setLastScan({ code, at: new Date() }), enabled: !cameraOpen });

  async function act(key: string, path: string, ok: TranslationKey) {
    setBusy(key);
    try {
      await api.post(path);
      show(t(ok), "success");
    } catch (err) {
      show(err instanceof ApiError ? err.message : t("devices.actionFailed"), "error");
    } finally {
      setBusy(null);
    }
  }

  const usbOf = (kind: string) => (report?.usb.list ?? []).filter((d) => d.kind === kind);
  const usbPrinters = usbOf("printer");
  const usbScanners = usbOf("scanner");
  const systemPrinters = report?.printers.list ?? [];
  const ok = (label: string) => <Badge tone="good">{label}</Badge>;
  const warn = (label: string) => <Badge tone="warn">{label}</Badge>;
  const muted = (label: string) => <Badge tone="neutral">{label}</Badge>;
  const driverBadge = (d: UsbDevice) =>
    d.status === "noDriver" ? warn(t("devices.noDriver")) : d.status === "problem" ? warn(t("devices.problem")) : null;
  const deviceLine = (d: UsbDevice) => (
    <li key={d.id + d.kind} className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="min-w-0 truncate">
        {d.name ?? d.vendor ?? t("devices.unknownMaker")}
        {d.name && d.vendor && <span className="text-foreground-muted"> · {d.vendor}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {driverBadge(d)}
        <span className="font-mono text-xs text-foreground-muted">{d.id}</span>
      </span>
    </li>
  );
  const isWindows = Boolean(report?.roles);
  const noDriver = (report?.usb.list ?? []).some((d) => d.status === "noDriver" && (d.kind === "printer" || d.kind === "other"));
  const labelReady = Boolean(report?.roles?.label.name);
  async function testLabel() {
    setBusy("label");
    try {
      await api.post("/print/label/test", directLabelOptions(labels));
      show(t("devices.testLabelSent"), "success");
    } catch (err) {
      show(err instanceof ApiError ? err.message : t("devices.actionFailed"), "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-foreground-muted">{t("devices.intro")}</p>
        <Button variant="secondary" onClick={refresh} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
          {t("devices.refresh")}
        </Button>
      </div>

      <Section
        icon={Printer}
        title={t("devices.receiptPrinter")}
        status={
          report
            ? report.direct.canPrint || (!isWindows && systemPrinters.length > 0)
              ? ok(t("devices.found"))
              : warn(t("devices.notFound"))
            : null
        }
      >
        {isWindows && report && (
          <PrinterRoleSelect role="receipt" printers={systemPrinters} assigned={report.assigned?.receipt ?? null} pick={report.roles?.receipt} onSaved={refresh} />
        )}
        {noDriver && <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">{t("devices.noDriverHint")}</p>}
        {systemPrinters.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-foreground/50">{t("devices.installedPrinters")}</p>
            <ul className="divide-y divide-border-subtle">
              {systemPrinters.map((p) => (
                <li key={p.name} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                  <span className="min-w-0 truncate">
                    {p.name}
                    {p.isDefault && <span className="ml-2 text-xs text-foreground-muted">({t("devices.default")})</span>}
                  </span>
                  {p.status === "ready" ? ok(t("devices.ready")) : warn(t("devices.offline"))}
                </li>
              ))}
            </ul>
          </div>
        )}
        {report && !report.printers.available && <p className="text-xs text-foreground-muted">{t("devices.noPrinterList")}</p>}
        {!isWindows && (
        <p className="text-sm">
          {t("devices.directUsb")}:{" "}
          {report?.direct.canPrint ? (
            <span className="font-medium text-success">{t("devices.directFound", { id: report.direct.id ?? "/dev/usb/lp" })}</span>
          ) : (
            <span className="text-foreground-muted">{t("devices.directNone")}</span>
          )}
        </p>
        )}
        {!isWindows && usbPrinters.length > 0 && <ul className="divide-y divide-border-subtle">{usbPrinters.map(deviceLine)}</ul>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => act("test", "/print/test", "devices.testSent")} disabled={busy !== null || !report?.direct.canPrint}>
            {t("devices.testUsbReceipt")}
          </Button>
        </div>
      </Section>

      <Section icon={Archive} title={t("devices.cashDrawer")} status={settings.cashDrawer ? ok(t("devices.enabled")) : muted(t("devices.disabled"))}>
        <p className="text-sm text-foreground-muted">{t("devices.drawerHint")}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => act("drawer", "/print/drawer", "devices.drawerOpened")} disabled={busy !== null || !report?.direct.canPrint}>
            {t("devices.openDrawer")}
          </Button>
          <button type="button" onClick={() => openTab("Payments")} className="self-center text-sm font-medium text-brand hover:underline">
            {t("devices.drawerSettings")}
          </button>
        </div>
      </Section>

      <Section
        icon={ScanBarcode}
        title={t("devices.scanner")}
        status={lastScan ? ok(t("devices.working")) : usbScanners.length ? ok(t("devices.found")) : muted(t("devices.waitingForScan"))}
      >
        <div className={`rounded-lg border-2 border-dashed p-4 text-center ${lastScan ? "border-success/50 bg-success/5" : "border-border"}`}>
          {lastScan ? (
            <>
              <p className="font-mono text-lg font-semibold">{lastScan.code}</p>
              <p className="text-xs text-foreground-muted">{t("devices.scannedAt", { time: lastScan.at.toLocaleTimeString() })}</p>
            </>
          ) : (
            <p className="text-sm text-foreground-muted">{t("devices.scanPrompt")}</p>
          )}
        </div>
        {usbScanners.length > 0 && <ul className="divide-y divide-border-subtle">{usbScanners.map(deviceLine)}</ul>}
        <p className="text-xs text-foreground-muted">{t("devices.scannerHint")}</p>
      </Section>

      <Section icon={Camera} title={t("devices.camera")} status={cameras === null ? null : cameras > 0 ? ok(t("devices.cameraCount", { count: cameras })) : muted(t("devices.notFound"))}>
        {cameraScan && <p className="font-mono text-sm">{t("devices.cameraRead", { code: cameraScan })}</p>}
        <div>
          <Button variant="secondary" onClick={() => setCameraOpen(true)} disabled={!cameras}>
            {t("devices.testCamera")}
          </Button>
        </div>
      </Section>

      <Section
        icon={Tag}
        title={t("devices.labelPrinter")}
        status={isWindows && labels.method === "usb" ? (labelReady ? ok(t("devices.found")) : warn(t("devices.notFound"))) : muted(labels.method === "usb" ? t("labelPrint.methodUsbShort") : t("labelPrint.methodBrowserShort"))}
      >
        {isWindows && report && (
          <PrinterRoleSelect role="label" printers={systemPrinters} assigned={report.assigned?.label ?? null} pick={report.roles?.label} onSaved={refresh} />
        )}
        <p className="text-sm">
          {labelSizeName(labelSize(labels.size))} · {labels.method === "usb" ? t("labelPrint.methodUsbShort") : t("labelPrint.methodBrowserShort")}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {isWindows && (
            <Button variant="secondary" onClick={testLabel} disabled={busy !== null || !labelReady}>
              {t("devices.testLabel")}
            </Button>
          )}
          <button type="button" onClick={() => openTab("Label printer")} className="text-sm font-medium text-brand hover:underline">
            {t("devices.labelSettings")}
          </button>
        </div>
      </Section>

      <Section icon={Usb} title={t("devices.usbAll")} status={report?.usb.available ? muted(String(report.usb.list.length)) : null}>
        {report && !report.usb.available ? (
          <p className="text-sm text-foreground-muted">{t("devices.usbUnavailable")}</p>
        ) : (
          <ul className="divide-y divide-border-subtle">
            {(report?.usb.list ?? []).map((d) => (
              <li key={d.id + d.kind} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                <span className="min-w-0 truncate">
                  {d.name ? (
                    <>
                      {d.name}
                      <span className="text-foreground-muted"> · {t(KIND_KEY[d.kind] ?? "devices.kind.other")}</span>
                    </>
                  ) : (
                    <>
                      {t(KIND_KEY[d.kind] ?? "devices.kind.other")}
                      {d.vendor && <span className="text-foreground-muted"> · {d.vendor}</span>}
                    </>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  {driverBadge(d)}
                  <span className="font-mono text-xs text-foreground-muted">{d.id}</span>
                </span>
              </li>
            ))}
            {report?.usb.list.length === 0 && <li className="py-1.5 text-sm text-foreground-muted">{t("devices.usbNone")}</li>}
          </ul>
        )}
        <p className="text-xs text-foreground-muted">{t("devices.usbHint")}</p>
      </Section>

      {cameraOpen && (
        <CameraScannerModal
          onClose={() => setCameraOpen(false)}
          onScan={(code) => {
            setCameraOpen(false);
            setCameraScan(code);
          }}
        />
      )}
    </div>
  );
}
