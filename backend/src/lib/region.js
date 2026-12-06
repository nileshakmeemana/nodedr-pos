// Where the shop trades decides which local rules apply. Every region-specific
// branch asks one of these, so adding a market means editing this file rather
// than hunting for `currencyCode === ...` and `vfEnabled` checks.

const SPAIN_CURRENCY = 'EUR';
const INDIA_CURRENCY = 'INR';
const SRI_LANKA_CURRENCY = 'LKR';

// Spain wording on customer documents: IVA, the NIF, a simplified-invoice
// title. Follows the shop turning VERI*FACTU on.
const usesSpanishInvoices = (shop) => !!shop?.vfEnabled;

// VERI*FACTU records are produced only for a Spanish (euro) shop that enabled it.
const verifactuActive = (shop) => !!shop?.vfEnabled && shop.currencyCode === SPAIN_CURRENCY;

// Customer phone numbers are stored without a country code; add the shop's
// country code when a local number is used to open a WhatsApp link.
//   India (INR):     10-digit mobile           9876543210 -> 919876543210
//   Sri Lanka (LKR): 0 + 9 digits, or 9 digits  0771234567 / 771234567 -> 94771234567
// Numbers that already carry the country code are left alone.
const withCountryPrefix = (shop, phone) => {
  const code = shop?.currencyCode;
  if (code === INDIA_CURRENCY) return phone.length === 10 ? `91${phone}` : phone;
  if (code === SRI_LANKA_CURRENCY) {
    if (phone.length === 10 && phone.startsWith('0')) return `94${phone.slice(1)}`;
    if (phone.length === 9 && !phone.startsWith('0')) return `94${phone}`;
  }
  return phone;
};

module.exports = { SPAIN_CURRENCY, SRI_LANKA_CURRENCY, usesSpanishInvoices, verifactuActive, withCountryPrefix };
