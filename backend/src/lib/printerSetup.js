// Which installed printer prints receipts and which prints barcode labels, on
// the machine running Storely POS. Stored in DATA_DIR/printers.json (it
// belongs to this computer's hardware, not to the shop's data), and chosen
// automatically when there's an obvious answer.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./dataDir');

const FILE = path.join(DATA_DIR, 'printers.json');
const ROLES = ['receipt', 'label'];

function readAssignments() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { receipt: typeof raw.receipt === 'string' ? raw.receipt : null, label: typeof raw.label === 'string' ? raw.label : null };
  } catch {
    return { receipt: null, label: null };
  }
}

function writeAssignments(next) {
  const current = readAssignments();
  const merged = { ...current };
  for (const role of ROLES) {
    if (role in next) merged[role] = typeof next[role] === 'string' && next[role].trim() ? next[role].trim() : null;
  }
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(merged, null, 2));
  return merged;
}

// Common label printers (Xprinter XP-3xx/4xx, TSC, Zebra, Godex, Gprinter,
// Deli, Rongta labels…) vs. receipt printers (58/80 mm models, Epson TM…).
const LABEL_NAME = /label|barcode|bar code|sticker|tsc|zebra|godex|gprinter|xp-?(2\d\d|3\d\d|4\d\d|4\d\db|tt\d+)|\btt\d|zd\d|gk\d|gc\d|lp\s?-?\d|deli|argox|honeywell pc|rongta.*label/i;
const RECEIPT_NAME = /receipt|pos[-\s]?(58|80)|xp-?(58|80|c\d|q\d|n\d)|tm-|\b(58|80)\s?mm|thermal|rp-?\d|star tsp|bixolon srp|citizen ct|epson/i;

// Returns { name, reason } where reason is 'assigned' | 'auto' when a printer
// was found, or null name with reason 'none' | 'onlyOther' (only a printer of
// the other kind is connected) | 'ambiguous' | 'missing'.
function pickPrinter(role, printers, assigned) {
  const names = new Set(printers.map((p) => p.name));
  const mine = assigned[role];
  if (mine) {
    if (names.has(mine)) return { name: mine, reason: 'assigned' };
    // The assigned printer was renamed or removed — say so, don't guess.
    return { name: null, reason: 'missing', wanted: mine };
  }
  const other = assigned[role === 'label' ? 'receipt' : 'label'];
  const candidates = printers.filter((p) => p.usb && p.name !== other);
  if (candidates.length === 0) return { name: null, reason: 'none' };
  const own = role === 'label' ? LABEL_NAME : RECEIPT_NAME;
  const rival = role === 'label' ? RECEIPT_NAME : LABEL_NAME;
  // A label printer can't print a receipt (or open the drawer) and the other
  // way round, so the only printer is used for both jobs only when its name
  // doesn't say it's the other kind.
  const usable = candidates.filter((p) => !rival.test(p.name) || own.test(p.name));
  if (usable.length === 0) return { name: null, reason: 'onlyOther' };
  if (usable.length === 1) return { name: usable[0].name, reason: 'auto' };
  const byName = usable.filter((p) => own.test(p.name) && !rival.test(p.name));
  if (byName.length === 1) return { name: byName[0].name, reason: 'auto' };
  return { name: null, reason: 'ambiguous' };
}

module.exports = { readAssignments, writeAssignments, pickPrinter, ROLES };
