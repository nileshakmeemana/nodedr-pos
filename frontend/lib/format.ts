// Formats a numeric amount with the shop's currency symbol. Kept trivial and
// symbol-based (rather than Intl locale currency) so the shop's chosen symbol
// always renders exactly as configured, including "Rs.".
export const DEFAULT_CURRENCY_SYMBOL = "Rs.";

// The symbol every screen shows before the shop settings have loaded (or when
// none is configured).
export const currencySymbolOf = (shop: { currencySymbol?: string | null } | null | undefined): string =>
  shop?.currencySymbol || DEFAULT_CURRENCY_SYMBOL;

// 360000 -> "360,000.00": two decimals with thousands separators. Not
// toLocaleString, so the till shows the same digits whatever the device's
// language. Mirrors backend/src/lib/format.js (receipts and PDFs).
export function formatAmount(amount: number): string {
  const n = Number(amount);
  const fixed = Math.abs(Number.isFinite(n) ? n : 0).toFixed(2);
  const [whole, cents] = fixed.split(".");
  const sign = n < 0 && fixed !== "0.00" ? "-" : "";
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${cents}`;
}

// Short form for chart axes: 950, 1.5k, 360k, 1.2M.
export function formatCompact(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${+(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

// Font size for a big figure in a fixed-width tile: long amounts such as
// "Rs. 1,234,567.89" step down instead of being cut off.
export function figureSize(text: string): string | undefined {
  if (text.length > 15) return "1.25rem";
  if (text.length > 12) return "1.6rem";
  return undefined;
}

export function formatMoney(amount: number, symbol = DEFAULT_CURRENCY_SYMBOL): string {
  return `${symbol} ${formatAmount(amount)}`;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
