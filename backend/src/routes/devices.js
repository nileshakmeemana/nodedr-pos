// GET /api/devices — what hardware the machine running Storely POS can see,
// for Settings → Devices:
//   printers  installed system printers (Windows: Win32_Printer; Linux/macOS:
//             CUPS via lpstat) — the "browser print" path prints to these
//   usb       USB devices with a best guess of what each one is (receipt or
//             label printer, barcode scanner, camera, …)
//   direct    whether the direct-USB receipt printing path finds a printer
//   roles     (Windows) which installed printer prints receipts / labels
//
// GET is read-only: nothing there prints or changes anything. Every probe has a short
// timeout and fails soft, so one missing tool never breaks the page.
const express = require('express');
const { execFile } = require('child_process');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const win = require('../lib/windowsDevices');
const { readAssignments, writeAssignments, pickPrinter } = require('../lib/printerSetup');

const router = express.Router();
router.use(requireAuth);

// USB vendor IDs of common POS hardware brands.
const VENDORS = {
  0x04b8: { name: 'Epson', kind: 'printer' },
  0x0519: { name: 'Star Micronics', kind: 'printer' },
  0x1d90: { name: 'Citizen', kind: 'printer' },
  0x1504: { name: 'Bixolon', kind: 'printer' },
  0x0a5f: { name: 'Zebra', kind: 'printer' },
  0x1203: { name: 'TSC', kind: 'printer' },
  0x0dd4: { name: 'Custom', kind: 'printer' },
  0x0c2e: { name: 'Honeywell', kind: 'scanner' },
  0x05e0: { name: 'Zebra / Symbol', kind: 'scanner' },
  0x05f9: { name: 'Datalogic', kind: 'scanner' },
  0x1eab: { name: 'Newland', kind: 'scanner' },
  0x065a: { name: 'Opticon', kind: 'scanner' },
  0x046d: { name: 'Logitech', kind: 'other' },
};

// USB class codes (device or interface level).
const CLASS_KIND = { 0x07: 'printer', 0x03: 'input', 0x0e: 'camera', 0x08: 'storage', 0x09: 'hub', 0x02: 'serial', 0x0a: 'serial', 0xe0: 'wireless' };

function run(cmd, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

async function systemPrinters() {
  if (process.platform === 'win32') return win.listPrinters({ fresh: true });
  const out = await run('lpstat', ['-p', '-d']);
  if (out === null) return { available: false, list: [] };
  const def = /system default destination: (\S+)/.exec(out)?.[1];
  const list = [...out.matchAll(/^printer (\S+) (?:is |now )?(\w+)/gm)].map((m) => ({
    name: m[1],
    driver: null,
    port: null,
    isDefault: m[1] === def,
    usb: false,
    status: /disabled/.test(m[2]) ? 'offline' : 'ready',
  }));
  return { available: true, list };
}

function usbDevices() {
  let usb;
  try {
    usb = require('usb');
  } catch {
    return { available: false, list: [] };
  }
  let devices = [];
  try {
    devices = usb.getDeviceList();
  } catch {
    return { available: false, list: [] };
  }
  const hex = (n) => n.toString(16).padStart(4, '0');
  const list = devices.map((d) => {
    const desc = d.deviceDescriptor;
    let classes = [desc.bDeviceClass];
    try {
      // Composite devices declare their class per interface.
      classes = classes.concat((d.configDescriptor?.interfaces || []).flat().map((i) => i.bInterfaceClass));
    } catch {
      // descriptor not readable without a driver — device class only
    }
    const vendor = VENDORS[desc.idVendor];
    let kind = classes.map((c) => CLASS_KIND[c]).find((k) => k && k !== 'hub') || (classes.includes(0x09) ? 'hub' : 'other');
    if (vendor?.kind === 'printer' && kind !== 'camera') kind = 'printer';
    if (vendor?.kind === 'scanner') kind = 'scanner';
    return { id: `${hex(desc.idVendor)}:${hex(desc.idProduct)}`, vendor: vendor?.name || null, kind };
  });
  // Root hubs are the computer itself, not something plugged in.
  return { available: true, list: list.filter((d) => d.kind !== 'hub') };
}

router.get('/', async (req, res) => {
  if (process.platform === 'win32') {
    // Windows: the OS's own printer and device lists (libusb can't open
    // devices that have a Windows driver, which is nearly all of them).
    const [printers, usb] = await Promise.all([win.listPrinters({ fresh: true }), win.listUsbDevices()]);
    const assigned = readAssignments();
    const receipt = pickPrinter('receipt', printers.list, assigned);
    const label = pickPrinter('label', printers.list, assigned);
    return res.json({
      platform: process.platform,
      printers,
      usb,
      assigned,
      roles: { receipt, label },
      direct: { canPrint: Boolean(receipt.name), id: receipt.name },
    });
  }

  const [printers] = await Promise.all([systemPrinters().catch(() => ({ available: false, list: [] }))]);
  let direct = { canPrint: false, id: null };
  try {
    const { findPrinterInterface, probeCharDevices } = require('../lib/escposUsb');
    const lp = await probeCharDevices().catch(() => []);
    let id = null;
    try {
      const found = findPrinterInterface();
      if (found) {
        const d = found.device.deviceDescriptor;
        id = `${d.idVendor.toString(16).padStart(4, '0')}:${d.idProduct.toString(16).padStart(4, '0')}`;
        try {
          found.device.close();
        } catch {
          // already closed
        }
      }
    } catch {
      // no libusb access
    }
    direct = { canPrint: lp.length > 0 || id !== null, id };
  } catch {
    // direct USB printing not available on this platform
  }
  res.json({ platform: process.platform, printers, usb: usbDevices(), direct });
});

// PUT /api/devices/printers {receipt?, label?} — which installed printer does
// what on this computer (Windows). null = choose automatically.
router.put('/printers', requireAdmin, async (req, res) => {
  const body = req.body || {};
  const next = {};
  for (const role of ['receipt', 'label']) {
    if (!(role in body)) continue;
    const v = body[role];
    if (v !== null && (typeof v !== 'string' || v.length > 260)) return res.status(400).json({ error: `Invalid ${role} printer` });
    next[role] = v;
  }
  if (process.platform === 'win32') {
    const { list } = await win.listPrinters({ fresh: true });
    const names = new Set(list.map((p) => p.name));
    for (const v of Object.values(next)) {
      if (v && !names.has(v)) return res.status(400).json({ error: `"${v}" is not an installed printer` });
    }
  }
  res.json({ assigned: writeAssignments(next) });
});

module.exports = router;
