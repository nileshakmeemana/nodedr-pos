"use client";

import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ImageUp, Trash2 } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { ShopLogo } from "@/components/ShopLogo";
import { useToast } from "@/components/Toast";
import { usePasswordConfirm } from "@/components/PasswordConfirm";
import { useTranslation } from "@/components/I18nProvider";
import { api, describeApiError } from "@/lib/api";
import { queryKeys } from "@/lib/queryKeys";
import type { ShopSettings } from "@/lib/types";

// Shrinks the picked image in the browser (max 256×256, PNG so transparency
// survives) before upload — it's shown at icon size in the sidebar.
function toLogoDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 256 / img.naturalWidth, 256 / img.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("unreadable image"));
    };
    img.src = url;
  });
}

export function CompanyLogoCard({ settings }: { settings: ShopSettings }) {
  const { t } = useTranslation();
  const { show } = useToast();
  const qc = useQueryClient();
  const { withPasswordConfirm } = usePasswordConfirm();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const upload = useMutation({
    mutationFn: (image: string) => withPasswordConfirm(t("settings.logo.confirmSave"), (confirmPassword) => api.put("/settings/logo", { image, confirmPassword })),
    onSuccess: (r) => {
      if (r) {
        qc.invalidateQueries({ queryKey: queryKeys.shopSettings });
        show(t("settings.logo.saved"), "success");
      }
    },
    onError: (e) => show(describeApiError(e, t("settings.logo.saveFailed")), "error"),
  });
  const remove = useMutation({
    mutationFn: () => withPasswordConfirm(t("settings.logo.confirmRemove"), (confirmPassword) => api.delete("/settings/logo", { confirmPassword })),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.shopSettings }),
  });

  async function onPick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      upload.mutate(await toLogoDataUrl(file));
    } catch {
      show(t("settings.logo.unreadable"), "error");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <Card className="flex max-w-2xl flex-col gap-4 p-6">
      <div>
        <h2 className="text-base font-semibold">{t("settings.logo.title")}</h2>
        <p className="text-sm text-foreground-muted">{t("settings.logo.desc")}</p>
      </div>
      <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-border bg-surface-muted/40 px-4">
        {settings.logoFile ? (
          // Preview as it appears in the sidebar: icon next to the shop name.
          <div className="flex items-center gap-2.5 rounded-xl bg-surface px-4 py-3 shadow-sm">
            <ShopLogo file={settings.logoFile} name={settings.shopName} className="h-9 w-9 shrink-0 rounded-xl" />
            <span className="font-semibold tracking-tight text-foreground">{settings.shopName}</span>
          </div>
        ) : (
          <p className="text-sm text-foreground-muted">{t("settings.logo.none")}</p>
        )}
      </div>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => onPick(e.target.files?.[0])} />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => input.current?.click()} disabled={busy || upload.isPending}>
          <ImageUp className="h-4 w-4" aria-hidden="true" />
          {settings.logoFile ? t("settings.logo.replace") : t("settings.logo.upload")}
        </Button>
        {settings.logoFile && (
          <Button variant="ghost" onClick={() => remove.mutate()} disabled={remove.isPending}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            {t("settings.logo.remove")}
          </Button>
        )}
      </div>
      <p className="text-xs text-foreground-muted">{t("settings.logo.hint")}</p>
    </Card>
  );
}
