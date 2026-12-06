"use client";

import { useState } from "react";
import { useTranslation } from "@/components/I18nProvider";
import { useToast } from "@/components/Toast";
import { api, ApiError } from "@/lib/api";

export type PrinterRole = "receipt" | "label";

export interface InstalledPrinter {
  name: string;
  driver: string | null;
  port: string | null;
  isDefault: boolean;
  usb?: boolean;
  status: "ready" | "offline";
}

export interface RolePick {
  name: string | null;
  reason: "assigned" | "auto" | "none" | "onlyOther" | "ambiguous" | "missing";
  wanted?: string;
}

// Which installed Windows printer prints receipts or labels. "Automatic"
// picks the only USB printer, or tells a label printer from a receipt
// printer by its name; the status line says what will actually be used.
export function PrinterRoleSelect({
  role,
  printers,
  assigned,
  pick,
  onSaved,
}: {
  role: PrinterRole;
  printers: InstalledPrinter[];
  assigned: string | null;
  pick: RolePick | undefined;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const { show } = useToast();
  const [saving, setSaving] = useState(false);
  const id = `printer-${role}`;

  async function choose(value: string) {
    setSaving(true);
    try {
      await api.put("/devices/printers", { [role]: value || null });
      show(t("devices.printerSaved"), "success");
      onSaved();
    } catch (err) {
      show(err instanceof ApiError ? err.message : t("devices.actionFailed"), "error");
    } finally {
      setSaving(false);
    }
  }

  // USB printers first, then the rest (PDF writers etc. stay choosable for
  // network label printers, but never get picked automatically).
  const sorted = [...printers].sort((a, b) => Number(Boolean(b.usb)) - Number(Boolean(a.usb)) || a.name.localeCompare(b.name));
  const known = assigned === null || printers.some((p) => p.name === assigned);

  let status: { text: string; tone: string } | null = null;
  if (pick?.name) status = { text: t(pick.reason === "auto" ? "devices.usingAuto" : "devices.using", { name: pick.name }), tone: "text-success" };
  else if (pick?.reason === "ambiguous") status = { text: t("devices.pickAmbiguous"), tone: "text-warning" };
  else if (pick?.reason === "missing") status = { text: t("devices.pickMissing", { name: pick.wanted ?? "" }), tone: "text-warning" };
  else if (pick?.reason === "onlyOther") status = { text: t(role === "receipt" ? "devices.pickOnlyLabel" : "devices.pickOnlyReceipt"), tone: "text-foreground-muted" };
  else if (pick?.reason === "none") status = { text: t("devices.pickNone"), tone: "text-foreground-muted" };

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {t("devices.printerToUse")}
      </label>
      <select
        id={id}
        className="w-full max-w-md rounded-lg border border-border bg-surface px-3 py-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-brand"
        value={known ? (assigned ?? "") : ""}
        disabled={saving}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">{t("devices.autoChoose")}</option>
        {sorted.map((p) => (
          <option key={p.name} value={p.name}>
            {p.name}
            {p.port ? ` — ${p.port}` : ""}
            {p.status === "offline" ? ` (${t("devices.offline")})` : ""}
          </option>
        ))}
      </select>
      {status && <p className={`text-sm ${status.tone}`}>{status.text}</p>}
    </div>
  );
}
