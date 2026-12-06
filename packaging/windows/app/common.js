// Shared paths and settings for the Windows desktop build's launcher scripts.
// These run under the bundled runtime\node.exe; nothing here is used by the
// Docker deployment.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..'); // C:\Program Files\Storely POS
const NODE = process.execPath; // ROOT\runtime\node.exe

// Machine-wide data, shared by every Windows user on the till and kept when
// the app is upgraded or uninstalled.
const HOME = process.env.STORELY_HOME || path.join(process.env.ProgramData || 'C:\\ProgramData', 'Storely POS');
const DATA_DIR = path.join(HOME, 'data');
const LOG_DIR = path.join(HOME, 'logs');
const RUN_DIR = path.join(HOME, 'run');
const BROWSER_DIR = path.join(HOME, 'browser');
const CONFIG_FILE = path.join(HOME, 'config.json');

const DEFAULTS = { webPort: 1994, apiPort: 4000 };

function readConfig() {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

function ensureDirs() {
  for (const d of [HOME, DATA_DIR, LOG_DIR, RUN_DIR, BROWSER_DIR]) fs.mkdirSync(d, { recursive: true });
  if (!fs.existsSync(CONFIG_FILE)) fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULTS, null, 2));
}

const pidFile = (name) => path.join(RUN_DIR, `${name}.pid`);

function readPid(name) {
  try {
    const pid = Number(fs.readFileSync(pidFile(name), 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// Resolves true when the web app answers and its /api proxy reaches the backend.
async function healthy(port, timeoutMs = 1500) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

module.exports = { ROOT, NODE, HOME, DATA_DIR, LOG_DIR, RUN_DIR, BROWSER_DIR, CONFIG_FILE, readConfig, ensureDirs, pidFile, readPid, isAlive, healthy };
