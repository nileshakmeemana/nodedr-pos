const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const win = require('../src/lib/windowsDevices');
const { pickPrinter } = require('../src/lib/printerSetup');

// What Win32_Printer returns on a shop PC with a label and a receipt printer.
const PRINTER_ROWS = [
  { Name: 'Microsoft Print to PDF', DriverName: 'Microsoft Print To PDF', PortName: 'PORTPROMPT:', Default: true, WorkOffline: false, PrinterStatus: 3 },
  { Name: 'Xprinter XP-365B', DriverName: 'Xprinter XP-365B', PortName: 'USB001', Default: false, WorkOffline: false, PrinterStatus: 3 },
  { Name: 'POS-80C', DriverName: 'POS-80C', PortName: 'USB002', Default: false, WorkOffline: true, PrinterStatus: 3 },
  { Name: 'OneNote (Desktop)', DriverName: 'Send to Microsoft OneNote 16 Driver', PortName: 'nul:', Default: false, WorkOffline: false, PrinterStatus: 3 },
];

test('printer list: USB-port printers are marked, virtual ones are not', () => {
  const list = win.mapPrinters(PRINTER_ROWS);
  assert.deepEqual(
    list.map((p) => [p.name, p.usb, p.status, p.isDefault]),
    [
      ['Microsoft Print to PDF', false, 'ready', true],
      ['Xprinter XP-365B', true, 'ready', false],
      ['POS-80C', true, 'offline', false],
      ['OneNote (Desktop)', false, 'ready', false],
    ]
  );
});

test('PowerShell JSON: a single object, nothing at all, and a BOM all parse', () => {
  assert.deepEqual(win.parseRows(''), []);
  assert.deepEqual(win.parseRows('﻿{"Name":"A"}'), [{ Name: 'A' }]);
  assert.deepEqual(win.parseRows('[{"Name":"A"},{"Name":"B"}]').length, 2);
});

test('printer roles: one USB printer does both; two are told apart by name; ambiguity is reported', () => {
  const list = win.mapPrinters(PRINTER_ROWS);
  const none = { receipt: null, label: null };
  assert.deepEqual(pickPrinter('label', list, none), { name: 'Xprinter XP-365B', reason: 'auto' });
  assert.deepEqual(pickPrinter('receipt', list, none), { name: 'POS-80C', reason: 'auto' });

  // Only a label printer: it prints labels, but receipts aren't sent to it.
  const single = list.filter((p) => p.name !== 'POS-80C');
  assert.equal(pickPrinter('label', single, none).name, 'Xprinter XP-365B');
  assert.deepEqual(pickPrinter('receipt', single, none), { name: null, reason: 'onlyOther' });
  // An unnamed single printer does both.
  const plain = win.mapPrinters([{ Name: 'Printer A', PortName: 'USB001' }]);
  assert.equal(pickPrinter('receipt', plain, none).name, 'Printer A');
  assert.equal(pickPrinter('label', plain, none).name, 'Printer A');

  const twoUnknown = win.mapPrinters([
    { Name: 'Printer A', PortName: 'USB001' },
    { Name: 'Printer B', PortName: 'USB002' },
  ]);
  assert.equal(pickPrinter('label', twoUnknown, none).reason, 'ambiguous');
  // choosing one role settles the other
  assert.deepEqual(pickPrinter('receipt', twoUnknown, { receipt: null, label: 'Printer A' }), { name: 'Printer B', reason: 'auto' });

  assert.deepEqual(pickPrinter('label', list, { receipt: null, label: 'POS-80C' }), { name: 'POS-80C', reason: 'assigned' });
  assert.deepEqual(pickPrinter('label', list, { receipt: null, label: 'Gone' }), { name: null, reason: 'missing', wanted: 'Gone' });
  assert.equal(pickPrinter('label', [], none).reason, 'none');
});

// Win32_PnPEntity rows for: a label printer (USB node + USBPRINT node), a
// barcode scanner (USB + HID + keyboard nodes), a webcam, a driverless
// device, and the PC's own root hub.
const PNP_ROWS = [
  { Name: 'USB Printing Support', PNPClass: 'USB', PNPDeviceID: 'USB\\VID_2D37&PID_DEF4\\XP365B001', ConfigManagerErrorCode: 0 },
  { Name: 'Xprinter XP-365B', PNPClass: 'Printer', PNPDeviceID: 'USBPRINT\\XPRINTERXP-365B\\7&1A2B&0&USB001', ConfigManagerErrorCode: 0 },
  { Name: 'USB Input Device', PNPClass: 'HIDClass', PNPDeviceID: 'USB\\VID_0C2E&PID_0B61\\5&2C', ConfigManagerErrorCode: 0 },
  { Name: 'HID Keyboard Device', PNPClass: 'Keyboard', PNPDeviceID: 'HID\\VID_0C2E&PID_0B61\\6&1F', ConfigManagerErrorCode: 0 },
  { Name: 'Integrated Webcam', PNPClass: 'Camera', PNPDeviceID: 'USB\\VID_0BDA&PID_5689&MI_00\\6&3', ConfigManagerErrorCode: 0 },
  { Name: 'USB Composite Device', PNPClass: 'USB', PNPDeviceID: 'USB\\VID_0BDA&PID_5689\\200901010001', ConfigManagerErrorCode: 0 },
  { Name: 'POS-80', PNPClass: null, PNPDeviceID: 'USB\\VID_0416&PID_5011\\ABC', ConfigManagerErrorCode: 28 },
  { Name: 'USB Root Hub (USB 3.0)', PNPClass: 'USB', PNPDeviceID: 'USB\\ROOT_HUB30\\4&2', ConfigManagerErrorCode: 0 },
  { Name: 'Generic USB Hub', PNPClass: 'USB', PNPDeviceID: 'USB\\VID_05E3&PID_0610\\5&1', ConfigManagerErrorCode: 0 },
];

test('USB devices: grouped per device, named by Windows, classified, driver problems flagged', () => {
  const list = win.groupUsbDevices(PNP_ROWS);
  const byId = Object.fromEntries(list.map((d) => [d.id, d]));
  assert.deepEqual(Object.keys(byId).sort(), ['0416:5011', '0bda:5689', '0c2e:0b61', '2d37:def4']);
  assert.deepEqual(byId['2d37:def4'], { id: '2d37:def4', name: 'Xprinter XP-365B', vendor: 'Xprinter', kind: 'printer', status: 'ok' });
  assert.equal(byId['0c2e:0b61'].kind, 'scanner');
  assert.equal(byId['0c2e:0b61'].name, null, 'generic names give way to maker + kind');
  assert.equal(byId['0c2e:0b61'].vendor, 'Honeywell');
  assert.equal(byId['0bda:5689'].kind, 'camera');
  assert.equal(byId['0bda:5689'].name, 'Integrated Webcam');
  assert.equal(byId['0416:5011'].status, 'noDriver');
  assert.equal(byId['0416:5011'].name, 'POS-80');
  assert.equal(list[0].kind, 'printer', 'printers listed first');
});

test('-EncodedCommand is UTF-16LE base64', () => {
  assert.equal(Buffer.from(win.encodeCommand('Get-Date'), 'base64').toString('utf16le'), 'Get-Date');
});

// End to end through a stand-in powershell.exe: proves the script reaches
// PowerShell intact, inputs arrive in the environment (never on the command
// line), the bytes file is written and cleaned up, and errors surface.
test('spoolRaw hands PowerShell the printer, the bytes and the compiled helper', async (t) => {
  if (process.platform === 'win32') return t.skip('uses a stand-in powershell.exe');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-win-'));
  const dir = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0');
  fs.mkdirSync(dir, { recursive: true });
  const record = path.join(root, 'record.json');
  fs.writeFileSync(
    path.join(dir, 'powershell.exe'),
    `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
if (process.env.STORELY_PRINTER === 'Broken') { process.stderr.write('The printer refused the print job\\n'); process.exit(1); }
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
  args, script, printer: process.env.STORELY_PRINTER, doc: process.env.STORELY_DOC,
  bytes: fs.readFileSync(process.env.STORELY_FILE).toString('hex'), file: process.env.STORELY_FILE,
  csharp: process.env.STORELY_CSHARP.includes('WritePrinter'),
}));
process.stdout.write('job 12\\n');
`,
    { mode: 0o755 }
  );
  const prev = process.env.SystemRoot;
  process.env.SystemRoot = root;
  t.after(() => {
    if (prev === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = prev;
    fs.rmSync(root, { recursive: true, force: true });
  });

  await win.spoolRaw('Xprinter XP-365B "&" test', Buffer.from([0x1b, 0x40, 0x41]), 'Storely POS label');
  const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(rec.printer, 'Xprinter XP-365B "&" test');
  assert.equal(rec.doc, 'Storely POS label');
  assert.equal(rec.bytes, '1b4041');
  assert.equal(rec.csharp, true);
  assert.equal(rec.script, win.RAW_PRINT_SCRIPT);
  assert.ok(rec.args.includes('-NonInteractive') && rec.args.includes('Bypass'));
  assert.ok(!rec.args.join(' ').includes('Xprinter'), 'printer name never on the command line');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.existsSync(rec.file), false, 'temp file removed');

  await assert.rejects(win.spoolRaw('Broken', Buffer.from('x')), (err) => {
    assert.equal(err.name, 'WindowsPrintError');
    assert.match(err.message, /Could not print to "Broken": The printer refused the print job/);
    return true;
  });
});
