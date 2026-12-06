const test = require('node:test');
const assert = require('node:assert/strict');
const { usesSpanishInvoices, verifactuActive, withCountryPrefix } = require('../src/lib/region');

test('VERI*FACTU needs both the switch and a euro shop; Spanish wording follows the switch', () => {
  assert.equal(verifactuActive({ vfEnabled: true, currencyCode: 'EUR' }), true);
  assert.equal(verifactuActive({ vfEnabled: true, currencyCode: 'INR' }), false);
  assert.equal(verifactuActive({ vfEnabled: false, currencyCode: 'EUR' }), false);
  assert.equal(verifactuActive(null), false);
  assert.equal(usesSpanishInvoices({ vfEnabled: true }), true);
  assert.equal(usesSpanishInvoices({ vfEnabled: false }), false);
});

test('India prefix only on 10-digit numbers from rupee shops', () => {
  assert.equal(withCountryPrefix({ currencyCode: 'INR' }, '9999900000'), '919999900000');
  assert.equal(withCountryPrefix({ currencyCode: 'INR' }, '919999900000'), '919999900000');
  assert.equal(withCountryPrefix({ currencyCode: 'EUR' }, '9999900000'), '9999900000');
});

test('Sri Lanka (LKR): local mobile numbers get the 94 prefix for WhatsApp links', () => {
  assert.equal(withCountryPrefix({ currencyCode: 'LKR' }, '0771234567'), '94771234567');
  assert.equal(withCountryPrefix({ currencyCode: 'LKR' }, '771234567'), '94771234567');
  assert.equal(withCountryPrefix({ currencyCode: 'LKR' }, '94771234567'), '94771234567');
});

test('LKR is the default currency and heads the currency list', () => {
  const { CURRENCIES, DEFAULT_CURRENCY, symbolFor } = require('../src/lib/currency');
  assert.equal(DEFAULT_CURRENCY, 'LKR');
  assert.equal(Object.keys(CURRENCIES)[0], 'LKR');
  assert.equal(symbolFor('LKR'), 'Rs.');
  assert.equal(CURRENCIES.LKR.label, 'Sri Lankan Rupee');
});

test('Invoice amount in words: LKR uses million/thousand and cents, INR keeps lakh/paise', () => {
  const { totalInWords } = require('../src/lib/pdfInvoice');
  assert.equal(totalInWords({ currencyCode: 'LKR' }, 1200050.5), 'Rupees One Million Two Hundred Thousand Fifty and Fifty Cents Only');
  assert.equal(totalInWords({ currencyCode: 'LKR' }, 2500), 'Rupees Two Thousand Five Hundred Only');
  assert.equal(totalInWords({ currencyCode: 'INR' }, 1250000.25), 'Rupees Twelve Lakh Fifty Thousand and Twenty Five Paise Only');
  assert.equal(totalInWords({ currencyCode: 'USD' }, 19.99), 'USD Nineteen and Ninety Nine Cents Only');
});
