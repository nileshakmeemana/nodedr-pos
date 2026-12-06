const express = require('express');
const prisma = require('../lib/prisma');
const { requireAuth } = require('../middleware/auth');
const { buildReceiptHtml } = require('../lib/receipt');
const { buildReceiptPdf } = require('../lib/pdf');
const { buildInvoicePdf } = require('../lib/pdfInvoice');
const { buildReceiptEscPos, DRAWER_KICK } = require('../lib/escposReceipt');
const { alignmentProgram, buildTspl, calibrateProgram, parseStock, LABEL_LANGUAGES } = require('../lib/labels');
const { sendRaw, findPrinterInterface, probeCharDevices, PrinterNotFoundError } = require('../lib/escposUsb');
const { WindowsPrintError } = require('../lib/windowsDevices');

// Failures the shop can act on (no printer, printer refused the job): their
// message goes to the screen as is.
const printerProblem = (err) => err instanceof PrinterNotFoundError || err instanceof WindowsPrintError;

const verifactu = require('../lib/verifactu/service');

const { getSettings } = require('../lib/settings');
const router = express.Router();
router.use(requireAuth);

// GET /api/print/diagnostics — read-only report of what the direct-USB path
// can actually see, so a shop can tell WHY printing does or doesn't work from
// a single button click instead of reading container logs. Does not print.
router.get('/diagnostics', async (req, res) => {
  if (process.platform === 'win32') {
    const { listPrinters } = require('../lib/windowsDevices');
    const { readAssignments, pickPrinter } = require('../lib/printerSetup');
    const printers = await listPrinters({ fresh: true });
    const assigned = readAssignments();
    const receipt = pickPrinter('receipt', printers.list, assigned);
    const label = pickPrinter('label', printers.list, assigned);
    return res.json({ platform: 'win32', printers: printers.list, receipt, label, canPrint: Boolean(receipt.name) });
  }
  const result = { lpDevices: [], libusbPrinter: null, canPrint: false, notes: [] };

  try {
    // Probe (open-test) rather than list, so a node we can create but that has
    // no printer bound to it isn't mistaken for a working printer.
    result.lpDevices = await probeCharDevices();
  } catch (err) {
    result.notes.push(`Could not check /dev/usb/lp* nodes: ${err.message}`);
  }

  try {
    const found = findPrinterInterface();
    if (found) {
      const d = found.device.deviceDescriptor;
      result.libusbPrinter = {
        vendorId: d.idVendor,
        productId: d.idProduct,
        id: `${d.idVendor.toString(16).padStart(4, '0')}:${d.idProduct.toString(16).padStart(4, '0')}`,
      };
      // findPrinterInterface leaves the device open on a match — release it.
      try {
        found.device.close();
      } catch {
        // already gone
      }
    }
  } catch (err) {
    result.notes.push(`USB scan failed: ${err.message}`);
  }

  result.canPrint = result.lpDevices.length > 0 || result.libusbPrinter !== null;
  if (!result.canPrint) {
    result.notes.push(
      'No printer detected. On the till, check `lsusb` lists it and `ls -l /dev/usb/lp0` exists; the backend container needs the USB passthrough from docker-compose.yml (Linux host only).'
    );
  }
  res.json(result);
});

// POST /api/print/test — sends a short test slip to the USB printer so the
// operator can confirm the hardware works end to end without ringing up a sale.
router.post('/test', async (req, res) => {
  const ESC = 0x1b;
  const GS = 0x1d;
  const buffer = Buffer.concat([
    Buffer.from([ESC, 0x40]), // initialize
    Buffer.from([ESC, 0x61, 0x01]), // center
    Buffer.from([ESC, 0x45, 0x01]), // bold on
    Buffer.from('Storely POS\n'),
    Buffer.from([ESC, 0x45, 0x00]), // bold off
    Buffer.from('Printer test OK\n'),
    Buffer.from([ESC, 0x61, 0x00]), // left
    Buffer.from(`${new Date().toLocaleString()}\n`),
    Buffer.from('\n\n\n\n'),
    Buffer.from([GS, 0x56, 0x00]), // full cut
  ]);

  try {
    await sendRaw(buffer);
    res.json({ ok: true });
  } catch (err) {
    if (printerProblem(err)) {
      return res.status(503).json({ error: err.message });
    }
    console.error('USB test print failed:', err);
    res.status(500).json({ error: 'Could not print a test slip to the USB printer' });
  }
});

// POST /api/print/drawer — open the cash drawer (manual "no sale" button, or
// after a cash sale when receipts print through the browser dialog instead of
// raw USB — which would otherwise never fire the drawer kick).
router.post('/drawer', async (req, res) => {
  try {
    await sendRaw(DRAWER_KICK);
    res.json({ ok: true });
  } catch (err) {
    if (printerProblem(err)) return res.status(503).json({ error: err.message });
    console.error('drawer kick failed:', err);
    res.status(500).json({ error: 'Could not open the cash drawer' });
  }
});

// GET /api/print/label/:productId?language=zpl|epl|tspl&copies=&size=50x30|30x20x3&gap=2 —
// the raw label program, to download or send to a label printer yourself.
router.get('/label/:productId', async (req, res) => {
  const id = Number(req.params.productId);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid product id' });
  const [product, shop] = await Promise.all([prisma.product.findUnique({ where: { id } }), getSettings()]);
  if (!product) return res.status(404).json({ error: 'Product not found' });
  const lang = LABEL_LANGUAGES[String(req.query.language || 'zpl')] || LABEL_LANGUAGES.zpl;
  const opts = { product, symbol: shop?.currencySymbol || '', copies: Number(req.query.copies) || 1, size: String(req.query.size || ''), gap: req.query.gap };
  res.type('text/plain; charset=utf-8').set('Content-Disposition', `attachment; filename="label-${product.barcode}.${lang.ext}"`).send(lang.build(opts));
});

// POST /api/print/label {productId, copies, size, language: zpl|epl|tspl} —
// send the label straight to a USB label printer attached to the POS machine.
// Stock and calibration settings sent with every label job (they live in the
// browser's label printer settings, per till).
const labelOpts = (body) => ({
  size: String(body?.size || ''),
  gap: body?.gap,
  rowGap: body?.rowGap,
  offsetX: body?.offsetX,
  offsetY: body?.offsetY,
  columns: Array.isArray(body?.columns) ? body.columns.slice(0, 4) : undefined,
});

router.post('/label', async (req, res) => {
  const id = Number(req.body?.productId);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid product id' });
  const [product, shop] = await Promise.all([prisma.product.findUnique({ where: { id } }), getSettings()]);
  if (!product) return res.status(404).json({ error: 'Product not found' });
  const lang = LABEL_LANGUAGES[String(req.body?.language || 'zpl')];
  if (!lang) return res.status(400).json({ error: 'Unsupported label language' });
  const opts = { product, symbol: shop?.currencySymbol || '', copies: Number(req.body?.copies) || 1, ...labelOpts(req.body) };
  try {
    await sendRaw(Buffer.from(lang.build(opts), 'utf8'), { role: 'label' });
    res.json({ ok: true });
  } catch (err) {
    if (printerProblem(err)) return res.status(503).json({ error: err.message });
    console.error('label print failed:', err);
    res.status(500).json({ error: 'Could not print the label' });
  }
});

// POST /api/print/label/test {size, language} — a sample label on the USB
// label printer, so the shop can check the connection, language and label
// size before printing real products.
router.post('/label/test', async (req, res) => {
  const lang = LABEL_LANGUAGES[String(req.body?.language || 'zpl')];
  if (!lang) return res.status(400).json({ error: 'Unsupported label language' });
  const shop = await getSettings();
  // GS1 "20" prefix = internal use; a valid EAN-13 that is never a real product.
  const product = { name: 'Storely POS test label', barcode: '2000000000008', sellingPrice: 1250 };
  try {
    // A full row, so every sticker's alignment can be checked.
    const { cols } = parseStock(String(req.body?.size || ''), req.body?.gap);
    await sendRaw(Buffer.from(lang.build({ product, symbol: shop?.currencySymbol || '', copies: cols, ...labelOpts(req.body) }), 'utf8'), { role: 'label' });
    res.json({ ok: true });
  } catch (err) {
    if (printerProblem(err)) return res.status(503).json({ error: err.message });
    console.error('test label print failed:', err);
    res.status(500).json({ error: 'Could not print the test label' });
  }
});

// POST /api/print/label/calibrate {language, size, gap, rowGap} — the label
// printer measures the sticker and gap with its sensor (feeds a few blank
// stickers). Fixes labels creeping up or down after a new roll.
router.post('/label/calibrate', async (req, res) => {
  const language = String(req.body?.language || 'tspl');
  const program = LABEL_LANGUAGES[language] ? calibrateProgram(language, labelOpts(req.body)) : null;
  if (!program) return res.status(400).json({ error: 'Unsupported label language' });
  try {
    await sendRaw(Buffer.from(program, 'utf8'), { role: 'label' });
    res.json({ ok: true });
  } catch (err) {
    if (printerProblem(err)) return res.status(503).json({ error: err.message });
    console.error('label calibration failed:', err);
    res.status(500).json({ error: 'Could not calibrate the label printer' });
  }
});

// POST /api/print/label/program {kind: 'label'|'align', size, gap, rowGap,
// offsetX, offsetY, product?} — the TSPL program a print would send, for the
// on-screen alignment preview (nothing is printed). TSPL is used for every
// printer language: they share one layout.
router.post('/label/program', async (req, res) => {
  const opts = labelOpts(req.body);
  if (req.body?.kind === 'align') return res.json({ program: alignmentProgram('tspl', opts) });
  const p = req.body?.product || {};
  const product = {
    name: String(p.name ?? 'Storely POS test label').slice(0, 80),
    barcode: String(p.barcode ?? '2000000000008').slice(0, 40),
    sellingPrice: Number.isFinite(Number(p.sellingPrice)) ? Number(p.sellingPrice) : 1250,
  };
  const shop = await getSettings();
  const copies = Math.max(1, Math.min(Number(req.body?.copies) || 1, 12));
  res.json({ program: buildTspl({ product, symbol: shop?.currencySymbol || '', copies, ...opts }) });
});

// POST /api/print/label/align {language, size, gap, rowGap, offsetX, offsetY}
// — three rows of boxes, one 1 mm inside each sticker, to see exactly how
// the print sits on the stickers.
router.post('/label/align', async (req, res) => {
  const language = String(req.body?.language || 'tspl');
  const program = LABEL_LANGUAGES[language] ? alignmentProgram(language, labelOpts(req.body)) : null;
  if (!program) return res.status(400).json({ error: 'Unsupported label language' });
  try {
    await sendRaw(Buffer.from(program, 'utf8'), { role: 'label' });
    res.json({ ok: true });
  } catch (err) {
    if (printerProblem(err)) return res.status(503).json({ error: err.message });
    console.error('label alignment test failed:', err);
    res.status(500).json({ error: 'Could not print the alignment test' });
  }
});

async function loadInvoiceAndShop(id) {
  const [invoice, shop] = await Promise.all([
    prisma.invoice.findUnique({
      where: { id },
      include: { items: { include: { serials: { select: { serial: true, warrantyEndsAt: true } }, product: { select: { hsn: true } } } } },
    }),
    getSettings(),
  ]);
  return { invoice: await verifactu.withQr(invoice), shop };
}

// GET /api/print/:invoiceId/receipt — a standalone, self-printing HTML page.
// Loaded into a hidden iframe on the same page (see frontend/lib/print.ts),
// it triggers window.print() so the browser's own print dialog handles
// printer selection (thermal, laser, "Save as PDF", whatever the OS/CUPS
// has configured) — we never talk to a USB device directly, and the
// cashier's screen never navigates away.
router.get('/:invoiceId/receipt', async (req, res) => {
  const id = Number(req.params.invoiceId);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid invoice id' });

  const { invoice, shop } = await loadInvoiceAndShop(id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (!shop) return res.status(400).json({ error: 'Shop settings not configured' });

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(buildReceiptHtml({ shop, invoice }));
});

// GET /api/print/:invoiceId/pdf — downloads the receipt as a PDF file.
router.get('/:invoiceId/pdf', async (req, res) => {
  const id = Number(req.params.invoiceId);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid invoice id' });

  const { invoice, shop } = await loadInvoiceAndShop(id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (!shop) return res.status(400).json({ error: 'Shop settings not configured' });

  try {
    // ?layout=a4 | receipt — defaults to the shop's chosen invoice layout.
    const layout = req.query.layout === 'a4' || req.query.layout === 'receipt' ? req.query.layout : shop.invoiceLayout;
    const pdf = layout === 'a4' ? await buildInvoicePdf({ shop, invoice }) : await buildReceiptPdf({ shop, invoice });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${invoice.invoiceNumber}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('PDF generation failed:', err);
    res.status(500).json({ error: 'Could not generate PDF' });
  }
});

// POST /api/print/:invoiceId/usb — sends the receipt directly to a USB
// thermal printer over raw ESC/POS (see escposUsb.js/escposReceipt.js). A
// POST, unlike the two GET routes above, because unlike generating HTML or
// a PDF this has a real side effect on physical hardware.
router.post('/:invoiceId/usb', async (req, res) => {
  const id = Number(req.params.invoiceId);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid invoice id' });

  const { invoice, shop } = await loadInvoiceAndShop(id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (!shop) return res.status(400).json({ error: 'Shop settings not configured' });

  try {
    const width = shop.usbPrinterWidth === 58 ? 32 : 42;
    const buffer = buildReceiptEscPos({ shop, invoice, width });
    await sendRaw(buffer);
    res.json({ ok: true });
  } catch (err) {
    if (printerProblem(err)) {
      return res.status(503).json({ error: err.message });
    }
    console.error('USB print failed:', err);
    res.status(500).json({ error: 'Could not print to USB printer' });
  }
});

module.exports = router;
