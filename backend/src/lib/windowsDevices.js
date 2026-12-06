// Windows hardware access through the OS itself, not libusb.
//
// Why: on Windows a USB printer is owned by the Windows printer driver
// (usbprint.sys) as soon as it is plugged in, and libusb can only open devices
// bound to WinUSB. So libusb never sees the printer ("No USB printer found"),
// and it can't read the interface descriptors of keyboards/scanners either, so
// every device looked like "Other". Instead:
//
//   listPrinters()   installed printers (Win32_Printer)
//   listUsbDevices() what is plugged in, with Windows' own names and classes
//                    (Win32_PnPEntity), grouped per physical device
//   spoolRaw()       sends raw printer commands (ESC/POS, TSPL, ZPL, EPL)
//                    through the print spooler with the RAW datatype, which
//                    bypasses the driver's rendering, the way POS software
//                    on Windows normally prints labels and receipts
//
// Everything goes through Windows PowerShell 5.1 (present on every Windows
// 10/11). Scripts are passed with -EncodedCommand, which the execution policy
// does not apply to, and inputs travel in environment variables, so no
// argument is ever parsed as script.
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

// UTF-16LE base64, as -EncodedCommand expects.
function encodeCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

// Runs a script; resolves { ok, stdout, stderr }. Never rejects.
function runPowerShell(script, { env = {}, timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      powershellPath(),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeCommand(script)],
      { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, ...env } },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || ''), error: err })
    );
  });
}

// ConvertTo-Json emits a bare object for one row and nothing for none.
function parseRows(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!s) return [];
  const rows = JSON.parse(s);
  return Array.isArray(rows) ? rows : [rows];
}

const UTF8 = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $ProgressPreference = "SilentlyContinue";';

// --- Printers --------------------------------------------------------------

const PRINTERS_SCRIPT = `${UTF8}
Get-CimInstance Win32_Printer | Select-Object Name,DriverName,PortName,Default,WorkOffline,PrinterStatus | ConvertTo-Json -Compress`;

// Ports a physically attached printer uses: USB001 (Windows' own), TMUSB001 /
// ESDPRT001 (Epson), plus vendor variants that contain "USB".
const USB_PORT = /USB|ESDPRT/i;
// Queues that are never a POS printer.
const VIRTUAL_PRINTER = /Microsoft Print to PDF|Microsoft XPS|OneNote|Fax|Send To|Adobe PDF|PDF24|CutePDF|Snagit/i;

function mapPrinters(rows) {
  return rows
    .filter((p) => p && p.Name)
    .map((p) => ({
      name: String(p.Name),
      driver: p.DriverName || null,
      port: p.PortName || null,
      isDefault: Boolean(p.Default),
      usb: USB_PORT.test(String(p.PortName || '')) && !VIRTUAL_PRINTER.test(String(p.Name)),
      // PrinterStatus 7 = offline; WorkOffline is "Use printer offline".
      status: p.WorkOffline || p.PrinterStatus === 7 ? 'offline' : 'ready',
    }));
}

let printerCache = { at: 0, value: null };

async function listPrinters({ fresh = false } = {}) {
  if (!fresh && printerCache.value && Date.now() - printerCache.at < 15000) return printerCache.value;
  const r = await runPowerShell(PRINTERS_SCRIPT);
  let value;
  if (!r.ok) {
    console.error('[devices] printer list failed:', (r.stderr || r.error?.message || '').trim().slice(0, 500));
    value = { available: false, list: [], error: 'Windows did not return the printer list' };
  } else {
    try {
      value = { available: true, list: mapPrinters(parseRows(r.stdout)) };
    } catch (err) {
      console.error('[devices] printer list unreadable:', err.message, r.stdout.slice(0, 300));
      value = { available: false, list: [], error: 'Windows returned an unreadable printer list' };
    }
  }
  printerCache = { at: Date.now(), value };
  return value;
}

// --- USB devices -------------------------------------------------------------

const USB_SCRIPT = `${UTF8}
Get-CimInstance Win32_PnPEntity -Filter "PNPDeviceID LIKE 'USB%' OR PNPDeviceID LIKE 'HID%'" |
  Select-Object Name,PNPClass,PNPDeviceID,Manufacturer,ConfigManagerErrorCode | ConvertTo-Json -Compress`;

// Names Windows gives the generic plumbing of a device rather than the device.
const GENERIC_NAME = /^(USB Composite Device|USB Input Device|HID Keyboard Device|HID-compliant|USB Printing Support|USB Root Hub|Generic USB Hub|USB Mass Storage Device|USB Serial Device|Unknown USB Device|USB Device)/i;
const SCANNER_NAME = /scan|barcode|bar code|honeywell|zebra|symbol|datalogic|newland|opticon|zkb|netum|inateck|tera|eyoyo/i;

const VENDOR_NAMES = {
  '04b8': 'Epson', '0519': 'Star Micronics', '1d90': 'Citizen', '1504': 'Bixolon', '0a5f': 'Zebra',
  '1203': 'TSC', '0dd4': 'Custom', '1fc9': 'Xprinter', '0483': 'Xprinter / STMicro', '2d37': 'Xprinter',
  '6868': 'Gprinter', '0416': 'Winbond (POS printers)', '1a86': 'QinHeng (USB-serial)', '0c2e': 'Honeywell',
  '05e0': 'Zebra / Symbol', '05f9': 'Datalogic', '1eab': 'Newland', '065a': 'Opticon', '046d': 'Logitech',
};
const SCANNER_VENDORS = new Set(['0c2e', '05e0', '05f9', '1eab', '065a']);

// What one PnP node says about the physical device it belongs to.
function nodeKind(row) {
  const cls = String(row.PNPClass || '');
  const name = String(row.Name || '');
  const id = String(row.PNPDeviceID || '');
  if (cls === 'Printer' || /^USBPRINT\\/i.test(id) || /Printing Support/i.test(name)) return 'printer';
  if (/^USBSTOR\\/i.test(id) || cls === 'DiskDrive' || cls === 'WPD') return 'storage';
  if (cls === 'Camera' || cls === 'Image') return 'camera';
  if (cls === 'Ports' || /Serial|COM\d/i.test(name)) return 'serial';
  if (cls === 'Bluetooth' || cls === 'Net') return 'wireless';
  if (cls === 'Keyboard' || cls === 'Mouse') return 'input';
  if (cls === 'USB' && /hub/i.test(name)) return 'hub';
  return null;
}

const KIND_RANK = ['printer', 'scanner', 'camera', 'storage', 'serial', 'wireless', 'input', 'other', 'hub'];

// Groups the PnP nodes (a scanner is one USB node plus a HID node plus a
// keyboard node, a printer is a USB node plus a USBPRINT node) into one entry
// per physical device, keyed by its vendor/product id.
function groupUsbDevices(rows) {
  const groups = new Map();
  const printerNodes = [];
  for (const row of rows) {
    if (!row || !row.PNPDeviceID) continue;
    const id = String(row.PNPDeviceID);
    if (/^USBPRINT\\/i.test(id)) {
      printerNodes.push(row);
      continue;
    }
    const m = /VID_([0-9A-F]{4})&PID_([0-9A-F]{4})/i.exec(id);
    if (!m) continue; // root hubs and controllers: the computer itself
    const key = `${m[1].toLowerCase()}:${m[2].toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { id: key, vid: m[1].toLowerCase(), nodes: [] });
    groups.get(key).nodes.push(row);
  }

  const list = [];
  for (const g of groups.values()) {
    const kinds = g.nodes.map(nodeKind).filter(Boolean);
    const names = g.nodes.map((n) => String(n.Name || '')).filter(Boolean);
    const allText = names.join(' ');
    let kind = KIND_RANK.find((k) => kinds.includes(k)) || 'other';
    if (kind === 'input' && (SCANNER_VENDORS.has(g.vid) || SCANNER_NAME.test(allText))) kind = 'scanner';
    if (kind === 'other' && SCANNER_VENDORS.has(g.vid)) kind = 'scanner';
    if (kind === 'hub') continue;
    const specific = names.find((n) => !GENERIC_NAME.test(n));
    const problem = g.nodes.reduce((worst, n) => Math.max(worst, Number(n.ConfigManagerErrorCode) || 0), 0);
    list.push({
      id: g.id,
      // Only Windows' generic plumbing names? Show the maker and kind instead.
      name: specific || (VENDOR_NAMES[g.vid] ? null : names[0] || null),
      vendor: VENDOR_NAMES[g.vid] || null,
      kind,
      // Code 28 = no driver installed; anything else non-zero = a problem
      // Windows shows with a yellow mark in Device Manager.
      status: problem === 0 ? 'ok' : problem === 28 ? 'noDriver' : 'problem',
    });
  }

  // A USB printer node carries the printer's own name ("XP-365B") — attach it
  // to the device that looks like a printer but only has generic names.
  for (const p of printerNodes) {
    const target = list.find((d) => d.kind === 'printer' && (!d.name || GENERIC_NAME.test(d.name)));
    if (target && p.Name) target.name = String(p.Name);
  }

  return list.sort((a, b) => KIND_RANK.indexOf(a.kind) - KIND_RANK.indexOf(b.kind));
}

async function listUsbDevices() {
  const r = await runPowerShell(USB_SCRIPT);
  if (!r.ok) {
    console.error('[devices] USB list failed:', (r.stderr || r.error?.message || '').trim().slice(0, 500));
    return { available: false, list: [] };
  }
  try {
    return { available: true, list: groupUsbDevices(parseRows(r.stdout)) };
  } catch (err) {
    console.error('[devices] USB list unreadable:', err.message, r.stdout.slice(0, 300));
    return { available: false, list: [] };
  }
}

// --- Raw printing through the spooler ----------------------------------------

// C# 5 (what Windows PowerShell 5.1's Add-Type compiles). RAW sends the bytes
// untouched to the port; XPS_PASS is the equivalent for v4 (XPS) drivers,
// which refuse RAW.
const RAW_PRINT_CSHARP = `
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class StorelyRawPrinter
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DocInfo
    {
        [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool OpenPrinter(string printerName, out IntPtr handle, IntPtr defaults);

    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool ClosePrinter(IntPtr handle);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int StartDocPrinter(IntPtr handle, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DocInfo info);

    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool EndDocPrinter(IntPtr handle);

    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool StartPagePrinter(IntPtr handle);

    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool EndPagePrinter(IntPtr handle);

    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool WritePrinter(IntPtr handle, byte[] data, int count, out int written);

    public static int Send(string printerName, byte[] data, string docName)
    {
        IntPtr handle;
        if (!OpenPrinter(printerName, out handle, IntPtr.Zero))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot open printer '" + printerName + "'");
        try
        {
            DocInfo info = new DocInfo();
            info.pDocName = docName;
            info.pDataType = "RAW";
            int job = StartDocPrinter(handle, 1, info);
            if (job == 0)
            {
                info.pDataType = "XPS_PASS";
                job = StartDocPrinter(handle, 1, info);
            }
            if (job == 0)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "The printer refused the print job");
            try
            {
                StartPagePrinter(handle);
                int written;
                if (!WritePrinter(handle, data, data.Length, out written))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Could not send data to the printer");
                if (written != data.Length)
                    throw new Exception("The printer accepted only " + written + " of " + data.Length + " bytes");
                EndPagePrinter(handle);
            }
            finally
            {
                EndDocPrinter(handle);
            }
            return job;
        }
        finally
        {
            ClosePrinter(handle);
        }
    }
}
`;

const RAW_PRINT_SCRIPT = `$ErrorActionPreference = 'Stop'
try {
  if (-not ('StorelyRawPrinter' -as [type])) { Add-Type -TypeDefinition $env:STORELY_CSHARP -Language CSharp }
  $bytes = [System.IO.File]::ReadAllBytes($env:STORELY_FILE)
  $job = [StorelyRawPrinter]::Send($env:STORELY_PRINTER, $bytes, $env:STORELY_DOC)
  Write-Output "job $job"
} catch {
  $e = $_.Exception
  while ($e.InnerException) { $e = $e.InnerException }
  [Console]::Error.WriteLine($e.Message)
  exit 1
}`;

class WindowsPrintError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WindowsPrintError';
  }
}

async function spoolRaw(printerName, buffer, docName = 'Storely POS') {
  const file = path.join(os.tmpdir(), `storely-print-${crypto.randomBytes(6).toString('hex')}.bin`);
  await fs.promises.writeFile(file, buffer);
  try {
    const r = await runPowerShell(RAW_PRINT_SCRIPT, {
      env: { STORELY_CSHARP: RAW_PRINT_CSHARP, STORELY_FILE: file, STORELY_PRINTER: printerName, STORELY_DOC: docName },
      timeout: 30000,
    });
    if (!r.ok) {
      const detail = (r.stderr || r.error?.message || '').trim().split(/\r?\n/).filter(Boolean).pop() || 'unknown error';
      console.error(`[print] spooler print to "${printerName}" failed:`, detail);
      throw new WindowsPrintError(`Could not print to "${printerName}": ${detail}`);
    }
  } finally {
    fs.promises.unlink(file).catch(() => {});
  }
}

module.exports = {
  listPrinters,
  listUsbDevices,
  spoolRaw,
  WindowsPrintError,
  // exported for tests
  mapPrinters,
  groupUsbDevices,
  parseRows,
  encodeCommand,
  RAW_PRINT_CSHARP,
  RAW_PRINT_SCRIPT,
};
