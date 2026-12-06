// The shop's own logo (Settings → Company), shown in the app's top bar.
//
// Stored like signatures: a file under DATA_DIR/branding with a content-hash
// name, so the URL changes whenever the logo does (it can be cached forever)
// and a caller can never choose the path. Only raster images are accepted —
// SVG can carry script and would run on the app's own origin.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { httpError } = require('./http');

const DIR = path.join(require('./dataDir').DATA_DIR, 'branding');
const MAX_BYTES = 1024 * 1024;
const NAME_RE = /^[a-f0-9]{32}\.(png|jpg|webp)$/;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function sniff(buf) {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

function saveLogo(input) {
  if (typeof input !== 'string' || input.length === 0) throw httpError('Logo image required', 400);
  const b64 = input.replace(/^data:image\/(png|jpe?g|webp);base64,/i, '');
  if (b64.length > MAX_BYTES * 1.4) throw httpError('Logo too large (max 1 MB)', 413);
  const buf = Buffer.from(b64, 'base64');
  if (buf.length === 0 || buf.length > MAX_BYTES) throw httpError('Logo too large (max 1 MB)', 413);
  const ext = sniff(buf);
  if (!ext) throw httpError('The logo must be a PNG, JPEG or WebP image', 400);
  const name = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32)}.${ext}`;
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf, { mode: 0o644 });
  return name;
}

// { bytes, type } for a stored name, or null. The name pattern makes path
// traversal impossible even if a bad value ever reached the database.
function readLogo(name) {
  if (!name || !NAME_RE.test(name)) return null;
  try {
    return { bytes: fs.readFileSync(path.join(DIR, name)), type: TYPES[name.split('.').pop()] };
  } catch {
    return null;
  }
}

function removeLogo(name) {
  if (!name || !NAME_RE.test(name)) return;
  try {
    fs.unlinkSync(path.join(DIR, name));
  } catch {
    // already gone
  }
}

module.exports = { saveLogo, readLogo, removeLogo, NAME_RE };
