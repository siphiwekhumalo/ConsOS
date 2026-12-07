// Runs every *.smoke.cjs in this folder against one API and database, one after another.
// Usage: node run-all.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret> [name-filter]
// The API must run with ENTITLEMENT_CACHE_SECONDS=0 and the database must be migrated.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2, 6);
const filter = process.argv[6];
if (args.length < 4) {
  console.error('Usage: node run-all.cjs <repoRoot> <apiBase> <ownerDbUrl> <jwtSecret> [name-filter]');
  process.exit(2);
}
const smokes = fs
  .readdirSync(__dirname)
  .filter((f) => f.endsWith('.smoke.cjs') && (!filter || f.includes(filter)))
  .sort();

const results = [];
for (const f of smokes) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, f), ...args], { encoding: 'utf8' });
  const ok = r.status === 0;
  results.push({ f, ok, s: ((Date.now() - started) / 1000).toFixed(1) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${f} (${results.at(-1).s}s)`);
  if (!ok) console.log((r.stdout + r.stderr).split('\n').filter((l) => /FAIL|Error|error/.test(l)).slice(0, 20).join('\n'));
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} smoke suites passed`);
process.exit(failed.length ? 1 : 0);
