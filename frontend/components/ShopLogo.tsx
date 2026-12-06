// The shop's own logo (Settings → Company). A plain <img>: it's served by the
// API with a content-hash name, so Next's image optimiser adds nothing.
export function ShopLogo({ file, name, className = "h-8 w-auto" }: { file: string; name?: string | null; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/api/settings/logo/${file}`} alt={name || ""} className={`object-contain ${className}`} />;
}
