"use client";

import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { BarcodeDownloadPanel } from "@/components/BarcodeDownloadPanel";
import { BarcodePrintPanel } from "@/components/LabelPrint";
import { useTranslation } from "@/components/I18nProvider";
import type { Product } from "@/lib/types";

// Inventory row → barcode icon. Print the label on the label printer, or
// download the barcode as an image for other label software.
export function BarcodeLabelModal({ product, onClose }: { product: Product; onClose: () => void }) {
  const { t } = useTranslation();
  const [showDownload, setShowDownload] = useState(false);
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="barcode-modal-title"
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl bg-surface p-6 shadow-xl"
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 id="barcode-modal-title" className="text-lg font-semibold text-foreground">
            {t("barcodeLabel.title")}
          </h2>
          <button type="button" aria-label={t("common.closeDialog")} onClick={onClose} className="text-foreground/40 hover:text-foreground">
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <p className="mb-4 text-sm text-foreground/70">{product.name}</p>

        <BarcodePrintPanel product={product} />

        <div className="mt-4 border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={() => setShowDownload((v) => !v)}
            aria-expanded={showDownload}
            className="flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"
          >
            {t("barcodeLabel.downloadImage")}
            <ChevronDown className={`h-4 w-4 transition-transform ${showDownload ? "rotate-180" : ""}`} aria-hidden="true" />
          </button>
          {showDownload && (
            <div className="mt-3">
              <BarcodeDownloadPanel value={product.barcode} name={product.name} price={product.sellingPrice} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
