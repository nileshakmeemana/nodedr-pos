// Stops the Storely POS servers started by start.js. Used by the
// "Stop Storely POS" shortcut, the installer (before upgrading files) and
// the uninstaller.
const { execFileSync } = require('child_process');
const fs = require('fs');
const c = require('./common');

function stopAll(log = () => {}) {
  for (const name of ['frontend', 'backend']) {
    const pid = c.readPid(name);
    if (pid && c.isAlive(pid)) {
      try {
        // /T also ends anything the server started; /F because there is no
        // console to send a polite Ctrl+C to.
        execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        log(`stopped ${name} (pid ${pid})`);
      } catch {
        try {
          process.kill(pid);
        } catch {
          // already gone
        }
      }
    }
    try {
      fs.unlinkSync(c.pidFile(name));
    } catch {
      // no pid file
    }
  }
}

module.exports = { stopAll };

if (require.main === module) stopAll((m) => console.log(m));
