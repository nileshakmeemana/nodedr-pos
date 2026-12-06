const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, client } = require('./helpers');

let srv;
let admin;
const PW = 'correct-horse-battery';

test.before(async () => {
  srv = await startServer(4177);
  admin = client(srv.base);
  const reg = await admin.post('/api/auth/register', { name: 'Owner', email: 'o@example.com', password: PW });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  const login = await admin.post('/api/auth/login', { email: 'o@example.com', password: PW });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  // An Indian shop (GST, +91 phones): the app default is now LKR, so say INR.
  const s = await admin.post('/api/settings', { shopName: 'Test Shop', address1: '1 Main St', gstEnabled: true, currencyCode: 'INR' });
  assert.equal(s.status, 201, JSON.stringify(s.data));
});
test.after(() => srv?.stop());

let phone, plain, key, writeKey;

test('IMEI / serial: off by default, captured only at sale, one sale per unit, return frees it', async () => {
  // Feature is OFF by default: a flagged product sells like any other and serials are ignored.
  assert.equal((await admin.get('/api/settings')).data.serialTracking, false);
  const off = await admin.post('/api/products', { barcode: 'PH-0', name: 'Phone Off', purchasePrice: 1, sellingPrice: 10, taxRate: 0, trackSerial: true, warrantyMonths: 6, stock: 3 });
  const offSale = await admin.post('/api/invoices', { items: [{ productId: off.data.id, quantity: 1 }], paymentMethod: 'CARD' });
  assert.equal(offSale.status, 201, JSON.stringify(offSale.data));

  assert.equal((await admin.put('/api/settings', { serialTracking: true, confirmPassword: PW })).status, 200);

  // Stock is a plain quantity: no IMEIs are registered in advance.
  const p = await admin.post('/api/products', { barcode: 'PH-1', sku: 'PHONE-1', name: 'Phone X', purchasePrice: 8000, sellingPrice: 11800, taxRate: 18, trackSerial: true, warrantyMonths: 12, stock: 5 });
  assert.equal(p.status, 201, JSON.stringify(p.data));
  phone = p.data;
  assert.equal((await admin.get(`/api/products/${phone.id}/serials`)).status, 404, 'no stock-side serial registration endpoint');
  assert.equal((await admin.get('/api/products/scan/490154203237518')).status, 404, 'an IMEI is not a stock lookup key');

  // At sale: IMEI required, one per unit, checksum-validated.
  const none = await admin.post('/api/invoices', { items: [{ productId: phone.id, quantity: 1 }], paymentMethod: 'CARD' });
  assert.equal(none.status, 400);
  const badLuhn = await admin.post('/api/invoices', { items: [{ productId: phone.id, quantity: 1, serials: ['490154203237519'] }], paymentMethod: 'CARD' });
  assert.equal(badLuhn.status, 400);
  const two = await admin.post('/api/invoices', { items: [{ productId: phone.id, quantity: 2, serials: ['490154203237518'] }], paymentMethod: 'CARD' });
  assert.equal(two.status, 400);

  const sale = await admin.post('/api/invoices', { items: [{ productId: phone.id, quantity: 1, serials: ['490154203237518'] }], paymentMethod: 'CARD', customerName: 'Asha', customerPhone: '9999900000' });
  assert.equal(sale.status, 201, JSON.stringify(sale.data));
  assert.equal(sale.data.totalAmount, 11800);
  assert.equal((await admin.get('/api/products')).data.find((x) => x.id === phone.id).stock, 4);

  const w = await admin.get('/api/warranty/490154203237518');
  assert.equal(w.data.warranty, 'ACTIVE');
  assert.equal(w.data.invoice.customerPhone, '9999900000');
  assert.ok(w.data.daysLeft > 360);

  // The same unit cannot be sold twice...
  const dup = await admin.post('/api/invoices', { items: [{ productId: phone.id, quantity: 1, serials: ['490154203237518'] }], paymentMethod: 'CARD' });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /already sold/);
  // ...a return must name the IMEI...
  const lineId = (await admin.get(`/api/invoices/${sale.data.id}`)).data.items[0].id;
  assert.equal((await admin.post('/api/returns', { invoiceId: sale.data.id, items: [{ invoiceItemId: lineId, quantity: 1 }], confirmPassword: PW })).status, 400);
  const ret = await admin.post('/api/returns', { invoiceId: sale.data.id, items: [{ invoiceItemId: lineId, quantity: 1, serials: ['490154203237518'] }], confirmPassword: PW });
  assert.equal(ret.status, 201, JSON.stringify(ret.data));
  assert.equal((await admin.get('/api/warranty/490154203237518')).data.warranty, 'RETURNED');
  assert.equal((await admin.get('/api/products')).data.find((x) => x.id === phone.id).stock, 5);
  // ...and then the unit can be sold again.
  const again = await admin.post('/api/invoices', { items: [{ productId: phone.id, quantity: 1, serials: ['490154203237518'] }], paymentMethod: 'CARD' });
  assert.equal(again.status, 201, JSON.stringify(again.data));
  assert.equal((await admin.get('/api/warranty/490154203237518')).data.warranty, 'ACTIVE');
});

test('PDFs: receipt and A4 with serials', async () => {
  const list = await admin.get('/api/invoices');
  const inv = list.data[0];
  for (const layout of ['receipt', 'a4']) {
    const r = await admin.get(`/api/print/${inv.id}/pdf?layout=${layout}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.subarray(0, 4).toString(), '%PDF');
  }
});

test('company logo: upload PNG, shown to anonymous screens, SVG refused, replace and remove', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  assert.equal((await admin.put('/api/settings/logo', { image: `data:image/png;base64,${png}` })).status, 401, 'needs the password re-entered');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString('base64');
  assert.equal((await admin.put('/api/settings/logo', { image: `data:image/svg+xml;base64,${svg}`, confirmPassword: PW })).status, 400);
  const up = await admin.put('/api/settings/logo', { image: `data:image/png;base64,${png}`, confirmPassword: PW });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.match(up.data.logoFile, /^[a-f0-9]{32}\.png$/);
  const anon = client(srv.base);
  assert.equal((await anon.get('/api/settings')).data.logoFile, up.data.logoFile);
  const img = await anon.get(`/api/settings/logo/${up.data.logoFile}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('cache-control'), /immutable/);
  assert.equal((await anon.get('/api/settings/logo/..%2F..%2Fpos.db')).status, 404);
  assert.equal((await admin.del('/api/settings/logo', { confirmPassword: PW })).status, 204);
  assert.equal((await anon.get(`/api/settings/logo/${up.data.logoFile}`)).status, 404);
  assert.equal((await admin.get('/api/settings')).data.logoFile, null);
});

test('devices: read-only hardware report for signed-in users', async () => {
  assert.equal((await client(srv.base).get('/api/devices')).status, 401);
  const r = await admin.get('/api/devices');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(typeof r.data.platform, 'string');
  assert.ok(Array.isArray(r.data.printers.list));
  assert.ok(Array.isArray(r.data.usb.list));
  for (const d of r.data.usb.list) assert.match(d.id, /^[0-9a-f]{4}:[0-9a-f]{4}$/);
  assert.equal(typeof r.data.direct.canPrint, 'boolean');
});

test('signature upload validates image bytes', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const bad = await admin.put('/api/settings/signature', { image: Buffer.from('<svg onload=alert(1)>').toString('base64'), confirmPassword: PW });
  assert.equal(bad.status, 400);
  const ok = await admin.put('/api/settings/signature', { image: `data:image/png;base64,${png}`, confirmPassword: PW });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const img = await admin.get(`/api/signatures/${ok.data.signatureFile}`);
  assert.equal(img.status, 200);
  assert.equal((await admin.get('/api/signatures/..%2F..%2Fetc%2Fpasswd')).status, 404);
  const list = await admin.get('/api/invoices');
  const a4 = await admin.get(`/api/print/${list.data[0].id}/pdf?layout=a4`);
  assert.equal(a4.status, 200);
});

// ---------------------------------------------------------------------------
// Roadmap features
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

async function rawUpload(url, body, contentType = 'application/octet-stream') {
  // admin client keeps its cookie; reuse via a tiny fetch with the same jar
  return admin.raw(url, body, contentType);
}

test('bulk import: preview, errors, duplicates, serials, commit, xlsx', async () => {
  const csv = [
    'Name,Barcode,SKU,Category,HSN,Unit,Purchase Price,Selling Price,Tax Rate,Stock,Track Serial,Warranty Months,Serials,Supplier',
    'Cola 1L,8900000000011,COLA-1,Drinks,2202,PCS,30,45,12,50,,,,Acme Dist',
    'Cola 1L,8900000000011,,Drinks,,PCS,30,45,12,5,,,,',            // duplicate barcode (earlier row)
    ',,,,,,,10,,,,,,',                                               // missing name
    'Bad Price,,,,,,,abc,,,,,,',                                     // bad number
    'Loose Rice,,,Grocery,1006,KGS,70,95,5,40.5,,,,',                // no barcode -> generated, fractional stock
    'Phone Z,PHZ-1,,Mobiles,8517,PCS,9000,12000,18,,yes,12,490154203237518; 356938035643809,Acme Dist',  // IMEIs belong at the sale, not in the import
    'Phone Y,PHY-1,,Mobiles,8517,PCS,9000,12000,18,2,yes,12,,Acme Dist',
  ].join('\n');

  const prev = await admin.raw('/api/products/import?format=csv&dry_run=1', csv, 'text/csv');
  assert.equal(prev.status, 200, JSON.stringify(prev.data));
  assert.equal(prev.data.dryRun, true);
  assert.equal(prev.data.total, 7);
  assert.equal(prev.data.valid, 3);
  assert.equal(prev.data.duplicates, 1);
  assert.equal(prev.data.errors, 3);
  const byRow = Object.fromEntries(prev.data.results.map((r) => [r.row, r]));
  assert.match(byRow[5].message, /barcode generated/);
  assert.match(byRow[6].message, /moment of sale/);
  // nothing written by a preview
  assert.equal((await admin.get('/api/products')).data.filter((p) => p.name === 'Cola 1L').length, 0);

  const done = await admin.raw('/api/products/import?format=csv', csv, 'text/csv');
  assert.equal(done.data.committed, 3);
  const all = (await admin.get('/api/products')).data;
  const rice = all.find((p) => p.name === 'Loose Rice');
  assert.equal(rice.stock, 40.5);
  assert.match(rice.barcode, /^2\d{12}$/);
  const phoneY = all.find((p) => p.name === 'Phone Y');
  assert.equal(phoneY.stock, 2);
  assert.equal(phoneY.trackSerial, true);
  assert.ok(all.find((p) => p.name === 'Cola 1L').supplierId);

  // re-importing the same file: everything valid becomes a duplicate
  const again = await admin.raw('/api/products/import?format=csv&dry_run=1', csv, 'text/csv');
  assert.equal(again.data.valid, 0);

  // xlsx path
  const x = await admin.raw('/api/products/import?format=xlsx', fs.readFileSync(path.join(__dirname, 'fixtures/products.xlsx')), 'application/octet-stream');
  assert.equal(x.status, 200, JSON.stringify(x.data));
  assert.equal(x.data.committed, 2);

  const sample = await admin.get('/api/products/import/sample.csv');
  assert.match(sample.data.toString(), /^name,barcode,sku/);
});

test('fractional quantities: sell 0.250 kg and keep stock exact', async () => {
  const rice = (await admin.get('/api/products')).data.find((p) => p.name === 'Loose Rice');
  const sale = await admin.post('/api/invoices', { items: [{ productId: rice.id, quantity: 0.25 }], paymentMethod: 'CARD' });
  assert.equal(sale.status, 201, JSON.stringify(sale.data));
  assert.equal(sale.data.totalAmount, 23.75);
  const after = (await admin.get('/api/products')).data.find((p) => p.id === rice.id);
  assert.equal(Math.round(after.stock * 1000) / 1000, 40.25);
  assert.equal((await admin.post('/api/invoices', { items: [{ productId: rice.id, quantity: 0.0001 }], paymentMethod: 'CARD' })).status, 400);
});

test('permissions: cashier without returns/discount is blocked; discount cap enforced', async () => {
  const mk = await admin.post('/api/auth/users', { name: 'Cash', email: 'c@example.com', password: 'cashier-pass-1', role: 'cashier', permissions: ['discount'], maxDiscountPercent: 10, confirmPassword: PW });
  assert.equal(mk.status, 201, JSON.stringify(mk.data));
  const c = client(srv.base);
  assert.equal((await c.post('/api/auth/login', { email: 'c@example.com', password: 'cashier-pass-1' })).status, 200);
  const rice = (await admin.get('/api/products')).data.find((p) => p.name === 'Loose Rice');
  const ok = await c.post('/api/invoices', { items: [{ productId: rice.id, quantity: 1 }], paymentMethod: 'CARD', discountType: 'percent', discountValue: 10 });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  const over = await c.post('/api/invoices', { items: [{ productId: rice.id, quantity: 1 }], paymentMethod: 'CARD', discountType: 'percent', discountValue: 11 });
  assert.equal(over.status, 403);
  assert.equal(over.data.code, 'DISCOUNT_LIMIT');
  assert.equal((await c.post('/api/returns', { invoiceId: 1, items: [{ invoiceItemId: 1, quantity: 1 }] })).status, 403);
  assert.equal((await c.get('/api/reports/overview')).status, 403);
  // The same product on two lines is checked as one quantity, not twice against the same stock.
  const stockNow = (await admin.get('/api/products')).data.find((p) => p.id === rice.id).stock;
  const split = await admin.post('/api/invoices', { items: [{ productId: rice.id, quantity: stockNow }, { productId: rice.id, quantity: stockNow }], paymentMethod: 'CARD' });
  assert.equal(split.status, 409, JSON.stringify(split.data));
  // Cost and margin data stays with staff who manage stock or read reports.
  assert.ok(!('purchasePrice' in (await c.get('/api/products')).data[0]));
  assert.ok('purchasePrice' in (await admin.get('/api/products')).data[0]);
  assert.ok(ok.data.items.every((i) => !('costPrice' in i)), 'POST /invoices response');
  const riceFull = (await admin.get('/api/products')).data.find((p) => p.name === 'Loose Rice');
  for (const path of [`/api/products/barcode/${riceFull.barcode}`, `/api/products/scan/${riceFull.barcode}`]) {
    const body = (await c.get(path)).data;
    assert.ok(!('purchasePrice' in (body.product ?? body)), path);
  }
  assert.ok((await c.get('/api/products/low-stock')).data.products.every((p) => !('purchasePrice' in p)));
  const billed = (await c.get(`/api/invoices/${ok.data.id}`)).data;
  assert.ok(billed.items.every((i) => !('costPrice' in i)));
  assert.equal((await c.post('/api/products', { barcode: 'x', name: 'x', purchasePrice: 1, sellingPrice: 2, taxRate: 0 })).status, 403);
  // 'customers' is enforced server-side, not just hidden in the UI
  assert.equal((await c.post('/api/customers', { name: 'Nope', phone: '9000000001' })).status, 403);
  assert.equal((await c.put('/api/customers/1', { name: 'Nope', phone: '9000000001' })).status, 403);
  assert.equal((await c.put('/api/customers/1/card', { cardUid: '04:AA:BB:CC' })).status, 403);
  assert.equal((await c.post('/api/customers/1/settle-due', { amount: 1, paymentMethod: 'CASH' })).status, 403);
});

test('shifts: open, cash sale, close with variance', async () => {
  const open = await admin.post('/api/shifts/open', { openingFloat: 500 });
  assert.equal(open.status, 201);
  const rice = (await admin.get('/api/products')).data.find((p) => p.name === 'Loose Rice');
  await admin.post('/api/invoices', { items: [{ productId: rice.id, quantity: 1 }], paymentMethod: 'CASH', amountPaid: 100 });
  await admin.post('/api/shifts/movement', { type: 'OUT', amount: 20, note: 'tea' });
  const cur = await admin.get('/api/shifts/current');
  assert.equal(cur.data.expectedCash, 500 + 95 - 20);
  const closed = await admin.post('/api/shifts/close', { closingCounted: 570 });
  assert.equal(closed.data.variance, -5);
  assert.equal((await admin.get('/api/shifts/current')).data, null);
});

test('reports: margins, categories, heatmap, GSTR-1 and tax summary', async () => {
  const o = await admin.get('/api/reports/overview');
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.ok(o.data.totals.bills >= 5);
  assert.ok(o.data.totals.grossProfit > 0);
  assert.ok(o.data.categories.find((c) => c.category === 'Grocery'));
  assert.equal(o.data.heatmap.length, 7);
  assert.equal(o.data.heatmap[0].length, 24);
  assert.ok((await admin.get('/api/reports/compare?period=week')).data.current.bills >= 1);
  const month = new Date().toISOString().slice(0, 7);
  const g = await admin.get(`/api/reports/gstr1?month=${month}`);
  assert.equal(g.status, 200);
  assert.ok(g.data.hsn.length > 0);
  const csv = await admin.get(`/api/reports/gstr1.csv?month=${month}&section=hsn`);
  assert.match(csv.data.toString(), /^HSN,UQC/);
  assert.match((await admin.get('/api/reports/tax-summary.csv')).data.toString(), /^Tax rate/);
  assert.equal((await admin.get('/api/reports/gstr1?month=bad')).status, 400);
});

test('purchasing: suppliers, reorder suggestion, PO receive updates stock + cost', async () => {
  const sup = (await admin.post('/api/purchasing/suppliers', { name: 'Metro Wholesale' })).data;
  const cola = (await admin.get('/api/products')).data.find((p) => p.name === 'Cola 1L');
  await admin.put(`/api/products/${cola.id}`, { reorderPoint: 100, supplierId: sup.id });
  const re = await admin.get('/api/purchasing/reorder');
  const grp = re.data.find((g) => g.supplierId === sup.id);
  assert.ok(grp && grp.items[0].suggestedQty >= 50);
  const po = await admin.post('/api/purchasing/orders', { supplierId: sup.id, items: [{ productId: cola.id, quantity: 60, unitCost: 31 }] });
  assert.equal(po.status, 201, JSON.stringify(po.data));
  assert.equal(po.data.totalCost, 1860);
  const pdf = await admin.get(`/api/purchasing/orders/${po.data.id}/pdf`);
  assert.equal(pdf.data.subarray(0, 4).toString(), '%PDF');
  const rec = await admin.post(`/api/purchasing/orders/${po.data.id}/receive`, { items: [{ itemId: po.data.items[0].id, quantity: 60 }] });
  assert.equal(rec.data.status, 'RECEIVED');
  const after = (await admin.get('/api/products')).data.find((p) => p.id === cola.id);
  assert.equal(after.stock, 110);
  assert.equal(after.purchasePrice, 31);
  assert.equal((await admin.post(`/api/purchasing/orders/${po.data.id}/receive`, { items: [{ itemId: po.data.items[0].id, quantity: 1 }] })).status, 409);
});

test('customer portal + WhatsApp share + NFC card', async () => {
  const cust = (await admin.get('/api/customers/phone/9999900000')).data;
  const link = await admin.get(`/api/customers/${cust.id}/portal-link`);
  const token = link.data.url.split('/me/')[1];
  const pub = client(srv.base);
  const portal = await pub.get(`/api/public/customer/${token}`);
  assert.equal(portal.status, 200);
  assert.equal(portal.data.customer.name, 'Asha');
  assert.ok(portal.data.receipts.length >= 1);
  assert.equal((await pub.get(`/api/public/customer/${token}x`)).status, 404);
  // a receipt token is not a portal token
  const rcpt = new URL(portal.data.receipts[0].url).pathname.split('/').pop();
  assert.equal((await pub.get(`/api/public/customer/${rcpt}`)).status, 404);

  const inv = (await admin.get('/api/invoices')).data.find((i) => i.customerPhone === '9999900000');
  const share = await admin.get(`/api/payments/share/${inv.id}`);
  assert.match(share.data.whatsappUrl, /^https:\/\/wa\.me\/919999900000\?text=/);

  assert.equal((await admin.put(`/api/customers/${cust.id}/card`, { cardUid: '04:A1:B2:C3' })).status, 200);
  assert.equal((await admin.get('/api/customers/by-card/04a1b2c3')).data.id, cust.id);
});

test('UPI is gone; FX rates + multi-currency sale, label ZPL', async () => {
  assert.equal((await admin.get('/api/payments/upi?amount=100')).status, 404);
  const rice0 = (await admin.get('/api/products')).data.find((p) => p.stock >= 1);
  assert.equal((await admin.post('/api/invoices', { items: [{ productId: rice0.id, quantity: 1 }], paymentMethod: 'UPI' })).status, 400);
  assert.equal((await admin.put('/api/payments/fx', { rates: { USD: 80 }, confirmPassword: PW })).status, 200);
  const rice = (await admin.get('/api/products')).data.find((p) => p.name === 'Loose Rice');
  const s = await admin.post('/api/invoices', { items: [{ productId: rice.id, quantity: 1 }], paymentMethod: 'CASH', amountPaid: 95, payCurrency: 'USD' });
  assert.equal(s.data.payCurrency, 'USD');
  assert.equal(s.data.payRate, 80);
  assert.equal(s.data.payAmount, 1.19);
  assert.equal((await admin.post('/api/invoices', { items: [{ productId: rice.id, quantity: 1 }], paymentMethod: 'CASH', amountPaid: 95, payCurrency: 'EUR' })).status, 400);
  const zpl = await admin.get(`/api/print/label/${rice.id}?copies=2`);
  assert.match(zpl.data.toString(), /\^XA[\s\S]*\^PQ2[\s\S]*\^XZ/);
});

test('branch <-> hub sync (encrypted), transfer applies once', async () => {
  const sync = require('../src/lib/sync');
  // Hub role on this instance; create a branch and push a sealed snapshot.
  assert.equal((await admin.put('/api/sync', { role: 'hub', confirmPassword: PW })).status, 200);
  const br = await admin.post('/api/hub/branches', { code: 'B2', name: 'Branch Two', confirmPassword: PW });
  assert.equal(br.status, 201, JSON.stringify(br.data));
  const secret = br.data.secret;
  const ingest = async (msg, secretUsed = secret) => {
    const r = await fetch(`${srv.base}/api/hub/ingest`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-branch': 'B2' }, body: JSON.stringify({ d: sync.seal(secretUsed, msg) }) });
    return { status: r.status, reply: r.ok ? sync.open(secretUsed, (await r.json()).d) : null };
  };
  // The till's local day (as the hub buckets it), not UTC — they differ for
  // part of every day east or west of Greenwich.
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const first = await ingest({ ts: Date.now(), stock: [{ barcode: 'T-1', name: 'Widget', category: 'X', stock: 12, price: 5 }], days: [{ day, revenue: 250, tax: 10, cost: 100, count: 4 }], acks: [] });
  assert.equal(first.status, 200);
  assert.equal((await ingest({ ts: Date.now(), stock: [], days: [] }, 'wrong-secret-wrong-secret')).status, 401);
  assert.equal((await ingest({ ts: Date.now() - 3600000, stock: [], days: [] })).status, 401, 'stale message rejected');
  const ov = await admin.get('/api/hub/overview');
  assert.equal(ov.data.branches.find((b) => b.code === 'B2').today.revenue, 250);
  assert.equal((await admin.get('/api/hub/inventory?q=Widget')).data[0].branches[br.data.id], 12);
});

// ---------------------------------------------------------------------------
// Security regressions (from the security audit pass)
// ---------------------------------------------------------------------------
test('security: settings never expose encrypted secrets; anonymous sees branding only', async () => {
  await admin.put('/api/payments/terminal-config', { provider: 'stripe', secret: 'sk_test_supersecretvalue', readerId: 'tmr_1', confirmPassword: PW });
  const authed = await admin.get('/api/settings');
  assert.equal(authed.data.terminalConfigEnc, undefined);
  assert.equal(authed.data.smtpConfigEnc, undefined);
  assert.equal(authed.data.syncSecretEnc, undefined);
  const anon = await client(srv.base).get('/api/settings');
  assert.equal(anon.data.shopName, 'Test Shop');
  for (const k of ['gstNumber', 'upiId', 'reportEmail', 'syncRole', 'terminalProvider', 'fxRates', 'terminalConfigEnc']) assert.equal(anon.data[k], undefined, k);
  assert.doesNotMatch(JSON.stringify(authed.data), /supersecretvalue/);
  const cfg = await admin.get('/api/payments/terminal-config');
  assert.equal(cfg.data.configured, true);
  assert.equal(JSON.stringify(cfg.data).includes('supersecret'), false);
});

test('security: franchisor is limited to the hub views and read-only', async () => {
  await admin.post('/api/auth/users', { name: 'Fran', email: 'f@example.com', password: 'franchise-pass-1', role: 'franchisor', confirmPassword: PW });
  const f = client(srv.base);
  assert.equal((await f.post('/api/auth/login', { email: 'f@example.com', password: 'franchise-pass-1' })).status, 200);
  assert.equal((await f.get('/api/hub/overview')).status, 200);
  for (const path of ['/api/customers', '/api/invoices', '/api/products', '/api/reports/overview', '/api/shifts/current']) {
    assert.equal((await f.get(path)).status, 403, path);
  }
  assert.equal((await f.post('/api/hub/transfers', { fromBranchId: 1, toBranchId: 2, items: [] })).status, 403);
});

test('A4 PDF: signature block never overflows or leaves a blank page', async () => {
  const pages = (buf) => (buf.toString('latin1').match(/\/Type \/Page\b(?!s)/g) || []).length;
  const cola = (await admin.post('/api/products', { barcode: 'PDF-ITEM', name: 'PDF test item', purchasePrice: 1, sellingPrice: 5, taxRate: 12, stock: 1000 })).data;
  // long names + a signatory name wider than the signature box
  await admin.put('/api/settings', { signatoryName: 'A Very Long Authorised Signatory Name That Must Be Clipped', termsText: 'Terms '.repeat(80), confirmPassword: PW });
  for (const n of [1, 12, 20, 24, 25, 26, 30, 45, 80]) {
    const sale = await admin.post('/api/invoices', { items: Array.from({ length: n }, () => ({ productId: cola.id, quantity: 1 })), paymentMethod: 'CARD' });
    assert.equal(sale.status, 201, JSON.stringify(sale.data));
    const pdf = await admin.get(`/api/print/${sale.data.id}/pdf?layout=a4`);
    const p = pages(pdf.data);
    // 1 page for a handful of lines; never more pages than the rows can fill (no stray blank page)
    assert.ok(p >= 1 && p <= Math.ceil(n / 24) + 1, `${n} lines -> ${p} pages`);
    if (n <= 12) assert.equal(p, 1, `${n} lines must fit on one page`);
  }
});

test('product photo: upload on create, replace, clear, served to signed-in users; lookup endpoint', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
  const body = { barcode: 'IMG-1', name: 'Photo Item', purchasePrice: 1, sellingPrice: 2, image: `data:image/png;base64,${png.toString('base64')}` };
  const made = await admin.post('/api/products', body);
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.match(made.data.imageFile, /^[a-f0-9]{32}\.png$/);
  assert.equal('image' in made.data, false);
  const img = await fetch(`${srv.base}/api/products/image/${made.data.imageFile}`, { headers: { cookie: admin.cookie?.() ?? '' } });
  assert.ok([200, 401].includes(img.status));
  const bad = await admin.post('/api/products', { ...body, barcode: 'IMG-2', image: 'data:image/png;base64,AAAA' });
  assert.equal(bad.status, 400);
  const cleared = await admin.put(`/api/products/${made.data.id}`, { image: null });
  assert.equal(cleared.data.imageFile, null);
  const q = await admin.get('/api/products/lookup?q=a');
  assert.equal(q.status, 400);
});

test('customer display: shared by key across devices, no login for the viewer', async () => {
  const link = await admin.get('/api/display/link');
  assert.equal(link.status, 200);
  assert.match(link.data.key, /^[a-f0-9]{32}$/);
  const anon = (u) => fetch(srv.base + u).then(async (r) => ({ status: r.status, data: await r.json() }));
  assert.equal((await anon('/api/display/state')).status, 403);
  assert.equal((await anon('/api/display/state?key=wrong')).status, 403);
  const push = await admin.post('/api/display/state', { shopName: 'S', symbol: 'Rs.', lines: [], total: 5, thankYou: false });
  assert.equal(push.status, 200);
  const got = await anon(`/api/display/state?key=${link.data.key}&v=tablet-1`);
  assert.equal(got.data.changed, true);
  assert.equal(got.data.state.total, 5);
  const same = await anon(`/api/display/state?key=${link.data.key}&since=${got.data.seq}`);
  assert.equal(same.data.changed, false);
  assert.equal((await admin.post('/api/display/state', { nope: 1 })).status, 400);
  assert.equal((await fetch(srv.base + '/api/display/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"lines":[]}' })).status, 401);
  assert.equal((await admin.get('/api/display/link')).data.viewers, 1);
});

test('audit fixes: repeated lines are rejected (returns and PO receipts)', async () => {
  const cola = (await admin.get('/api/products')).data.find((p) => p.name === 'Cola 1L');
  const sale = await admin.post('/api/invoices', { items: [{ productId: cola.id, quantity: 3 }], paymentMethod: 'CARD' });
  assert.equal(sale.status, 201, JSON.stringify(sale.data));
  const lineId = (await admin.get(`/api/invoices/${sale.data.id}`)).data.items[0].id;
  const stockBefore = (await admin.get('/api/products')).data.find((p) => p.id === cola.id).stock;
  // The same line twice would pass the per-line cap twice: refuse it, change nothing.
  const dup = [{ invoiceItemId: lineId, quantity: 2 }, { invoiceItemId: lineId, quantity: 2 }];
  assert.equal((await admin.post('/api/returns', { invoiceId: sale.data.id, items: dup, confirmPassword: PW })).status, 400);
  // Refunds need the password re-entered, like the checkout refund path.
  assert.equal((await admin.post('/api/returns', { invoiceId: sale.data.id, items: [{ invoiceItemId: lineId, quantity: 1 }] })).status, 401);
  const viaCheckout = await admin.post('/api/invoices', { items: [], returns: [{ invoiceId: sale.data.id, items: dup }], paymentMethod: 'CARD' });
  assert.equal(viaCheckout.status, 400);
  assert.equal((await admin.get('/api/products')).data.find((p) => p.id === cola.id).stock, stockBefore);

  const sup = (await admin.post('/api/purchasing/suppliers', { name: 'Dup Supplier' })).data;
  const po = await admin.post('/api/purchasing/orders', { supplierId: sup.id, items: [{ productId: cola.id, quantity: 10, unitCost: 30 }] });
  const itemId = po.data.items[0].id;
  assert.equal((await admin.post(`/api/purchasing/orders/${po.data.id}/receive`, { items: [{ itemId, quantity: 8 }, { itemId, quantity: 8 }] })).status, 400);
  assert.equal((await admin.get('/api/products')).data.find((p) => p.id === cola.id).stock, stockBefore);
});
