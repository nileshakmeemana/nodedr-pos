"use client";

import { useSyncStatus } from "@/hooks/useSyncStatus";

// "Storely POS v1.7.0" — the version comes from the API (/api/health), so it
// always shows what is actually running. The licence and source-code notice
// lives in Settings → Updates.
export function BrandFooter({ className }: { className?: string }) {
  const { data } = useSyncStatus();
  return (
    <p className={`text-center text-[11px] leading-tight text-foreground/40 ${className ?? ""}`}>
      <span className="font-semibold text-foreground/60">Storely POS</span>
      {data?.version && <span className="tabular"> v{data.version}</span>}
    </p>
  );
}
