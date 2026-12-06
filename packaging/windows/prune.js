// Removes the Prisma CLI (and everything only it needs, e.g. Prisma Studio)
// from the Windows build's backend/node_modules.
//
// npm installs `prisma` because @prisma/client lists it as a peer, but the
// desktop app never runs the CLI: it migrates with src/lib/migrate.js. This
// walks the real dependency graph from package.json without following any
// edge into `prisma`, and deletes installed packages that are not reachable.
//
// Usage: node prune.js <backend dir>
const fs = require('fs');
const path = require('path');

const root = path.resolve(process.argv[2] || '.');
const nm = path.join(root, 'node_modules');
const SKIP = new Set(['prisma']);

// Every installed package directory, keyed by its path relative to root.
function installed(dir, out = new Map()) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    if (e.name.startsWith('@')) {
      installed(path.join(dir, e.name), out);
      continue;
    }
    const pkgDir = path.join(dir, e.name);
    const pj = path.join(pkgDir, 'package.json');
    if (fs.existsSync(pj)) {
      out.set(pkgDir, JSON.parse(fs.readFileSync(pj, 'utf8')));
      installed(path.join(pkgDir, 'node_modules'), out);
    }
  }
  return out;
}

// Node's resolution: nearest node_modules/<name> walking up from `from`.
function resolveDep(from, name) {
  let dir = from;
  for (;;) {
    const cand = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(cand, 'package.json'))) return cand;
    if (dir === root) return null;
    dir = path.dirname(dir);
  }
}

const all = installed(nm);
const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const keep = new Set();
const queue = [];
const visit = (from, deps) => {
  for (const name of Object.keys(deps || {})) {
    if (SKIP.has(name)) continue;
    const dir = resolveDep(from, name);
    if (dir && !keep.has(dir)) {
      keep.add(dir);
      queue.push(dir);
    }
  }
};
visit(root, { ...rootPkg.dependencies, ...rootPkg.optionalDependencies });
while (queue.length) {
  const dir = queue.pop();
  const pkg = all.get(dir) || {};
  visit(dir, { ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
}

let removed = 0;
for (const dir of all.keys()) {
  if (keep.has(dir)) continue;
  // A kept ancestor directory (nested node_modules) is handled per package.
  if (!fs.existsSync(dir)) continue;
  fs.rmSync(dir, { recursive: true, force: true });
  removed++;
}
console.log(`pruned ${removed} packages not needed at runtime (kept ${keep.size})`);
