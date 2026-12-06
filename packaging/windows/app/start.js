// Storely POS.exe runs this (hidden) with the bundled node.exe.
//
//   Storely POS.exe               start the servers if needed, open the app window
//   Storely POS.exe --background  start the servers only (used at Windows sign-in)
//   Storely POS.exe --stop        stop the servers
//
// The servers are detached child processes with their output in log files,
// so they keep running after this script exits and after the window closes —
// tablets and phones on the shop network can keep using the till.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const c = require('./common');

const args = new Set(process.argv.slice(2).map((a) => a.toLowerCase()));

function log(msg) {
  try {
    fs.appendFileSync(path.join(c.LOG_DIR, 'launcher.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch {
    // logging must never stop the app from starting
  }
}

function startServer(name, script, cwd, env) {
  const out = fs.openSync(path.join(c.LOG_DIR, `${name}.log`), 'a');
  const child = spawn(c.NODE, [script], {
    cwd,
    env: { ...process.env, NODE_ENV: 'production', ...env },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
  });
  fs.writeFileSync(c.pidFile(name), String(child.pid));
  child.unref();
  log(`started ${name} (pid ${child.pid})`);
}

async function startServers(cfg) {
  const backendDir = path.join(c.ROOT, 'backend');
  const env = {
    DATABASE_URL: `file:${path.join(c.DATA_DIR, 'pos.db')}`,
    DATA_DIR: c.DATA_DIR,
  };
  // Schema changes from this version, applied before the API starts.
  const { migrate } = require(path.join(backendDir, 'src', 'lib', 'migrate.js'));
  migrate({ databaseUrl: env.DATABASE_URL, log });

  if (!c.isAlive(c.readPid('backend'))) {
    startServer('backend', path.join(backendDir, 'src', 'server.js'), backendDir, {
      ...env,
      PORT: String(cfg.apiPort),
      HOST: '127.0.0.1', // only the local web server talks to the API
      FRONTEND_ORIGIN: `http://localhost:${cfg.webPort}`,
    });
  }
  // The web server comes up only once the API answers, so anything that sees
  // the web server (loading.html, tablets) also gets a working /api.
  if (!(await waitUrl(`http://127.0.0.1:${cfg.apiPort}/api/health`, 60))) {
    throw new Error(`The API server did not start. See ${path.join(c.LOG_DIR, 'backend.log')}`);
  }
  if (!c.isAlive(c.readPid('frontend'))) {
    const frontendDir = path.join(c.ROOT, 'frontend');
    startServer('frontend', path.join(frontendDir, 'server.js'), frontendDir, {
      PORT: String(cfg.webPort),
      HOSTNAME: '0.0.0.0', // reachable from tablets/phones on the shop network
    });
  }
}

function edgePath() {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

// Opens the POS in its own app-style window (Microsoft Edge "app" mode: no
// tabs or address bar), falling back to the default browser.
function openWindow(url) {
  const edge = edgePath();
  if (edge) {
    const child = spawn(edge, [`--app=${url}`, `--user-data-dir=${c.BROWSER_DIR}`, '--no-first-run', '--no-default-browser-check', '--window-size=1366,860'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return;
  }
  execFile('cmd.exe', ['/c', 'start', '""', url], { windowsHide: true });
}

function loadingUrl(cfg) {
  const page = path.join(__dirname, 'loading.html').replace(/\\/g, '/');
  return `file:///${encodeURI(page)}?port=${cfg.webPort}`;
}

function showError(message) {
  const ps = `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show(@'\n${message.replace(/'@/g, "'")}\n'@, 'Storely POS', 'OK', 'Error') | Out-Null`;
  execFile('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true });
}

async function waitUrl(url, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1500) })).ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function waitHealthy(port, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await c.healthy(port)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  c.ensureDirs();
  const cfg = c.readConfig();

  if (args.has('--stop')) {
    require('./stop').stopAll(log);
    return;
  }

  const background = args.has('--background');
  if (await c.healthy(cfg.webPort)) {
    if (!background) openWindow(`http://localhost:${cfg.webPort}`);
    return;
  }

  // Show the window straight away: loading.html waits for the server and
  // switches to the app as soon as it answers.
  if (!background) openWindow(loadingUrl(cfg));
  try {
    await startServers(cfg);
  } catch (err) {
    log(`start failed: ${err.stack || err.message}`);
    showError(`Storely POS could not start.\n\n${err.message}\n\nDetails: ${path.join(c.LOG_DIR, 'launcher.log')}`);
    process.exitCode = 1;
    return;
  }
  if (!(await waitHealthy(cfg.webPort, 90))) {
    log('servers did not answer within 90 seconds');
    showError(`Storely POS is taking too long to start.\n\nCheck the logs in:\n${c.LOG_DIR}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  log(`launcher crashed: ${err.stack || err.message}`);
  process.exitCode = 1;
});
