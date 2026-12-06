// Text formatting shared by receipts, invoices, PDFs and e-mailed reports.

// 360000 -> "360,000.00": two decimals with thousands separators. Not
// toLocaleString, so receipts read the same on every machine whatever its
// locale. Rounds first, so -0.004 becomes "0.00", never "-0.00".
function formatAmount(amount) {
  const n = Number(amount);
  const fixed = Math.abs(Number.isFinite(n) ? n : 0).toFixed(2);
  const [whole, cents] = fixed.split('.');
  const sign = n < 0 && fixed !== '0.00' ? '-' : '';
  return `${sign}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`;
}

// Amount with the shop's currency symbol in front: "Rs. 360,000.00".
const formatMoney = (symbol, amount) => `${symbol} ${formatAmount(amount)}`;

// Escapes text for HTML (receipts, e-mail bodies).
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// One CSV cell. Quotes values containing commas, quotes or newlines, and
// defuses spreadsheet formulas: a text cell starting with = + - @ (or a tab or
// carriage return) gets a leading ' so Excel/Sheets show it instead of running
// it. Real numbers, and strings that are plainly numeric, are left alone.
function csvCell(value) {
  let s = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().,-]+$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

module.exports = { formatMoney, formatAmount, esc, csvCell };
