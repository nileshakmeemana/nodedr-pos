import Image from "next/image";

// The Storely wordmark: black artwork on the light theme, white on the dark
// theme (switched by the [data-theme] attribute in globals.css, so the right
// one shows before React hydrates).
export function BrandLogo({ className = "h-12 w-auto", priority = false }: { className?: string; priority?: boolean }) {
  return (
    <>
      <Image src="/storely-logo.png" alt="Storely" width={650} height={168} className={`brand-logo-light ${className}`} priority={priority} />
      <Image src="/storely-logo-white.png" alt="Storely" width={1300} height={334} className={`brand-logo-dark ${className}`} priority={priority} />
    </>
  );
}
