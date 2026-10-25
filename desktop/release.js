// Publish the built desktop app to your DominoFlow server, so every desktop app updates itself:
//   npm run dist:portable          (or dist:win)
//   npm run release -- --notes "What changed"
// Copies dist/DominoFlow-<version>-portable.exe to server/desktop-releases/ and writes latest.json.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { version } = require('./package.json');
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : null;
};
const file = `DominoFlow-${version}-portable.exe`;
const src = path.join(__dirname, 'dist', file);
const outDir = path.resolve(arg('out') || path.join(__dirname, '..', 'server', 'desktop-releases'));
if (!fs.existsSync(src)) {
  console.error(`Build it first: ${src} is missing (npm run dist:portable).`);
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(src, path.join(outDir, file));
const buf = fs.readFileSync(src);
const latest = {
  version,
  file,
  size: buf.length,
  sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  notes: arg('notes') || '',
  required: process.argv.includes('--required'),
  date: new Date().toISOString(),
};
// macOS zips (npm run dist:mac-zip), when built: one per chip.
for (const arch of ['arm64', 'x64']) {
  const mz = `DominoFlow-${version}-mac-${arch}.zip`;
  const mp = path.join(__dirname, 'dist', mz);
  if (!fs.existsSync(mp)) continue;
  const mb = fs.readFileSync(mp);
  fs.copyFileSync(mp, path.join(outDir, mz));
  latest.mac = latest.mac || { version };
  latest.mac[arch] = { file: mz, size: mb.length, sha256: crypto.createHash('sha256').update(mb).digest('hex') };
  console.log(`  + macOS ${arch}: ${mz} (${(mb.length / 1e6).toFixed(1)} MB)`);
}
fs.writeFileSync(path.join(outDir, 'latest.json'), JSON.stringify(latest, null, 2));
// Keep the two newest builds.
const keep = new Set([file, latest.mac?.arm64?.file, latest.mac?.x64?.file]);
const old = fs.readdirSync(outDir).filter((f) => /^DominoFlow-.*\.(exe|zip)$/.test(f) && !keep.has(f) && !f.includes(`-${version}-`));
for (const f of old) fs.rmSync(path.join(outDir, f), { force: true });
console.log(`Published DominoFlow ${version} (${(buf.length / 1e6).toFixed(1)} MB) to ${outDir}`);
console.log('Desktop apps connected to this server will offer the update within a few hours (or Help → Check for updates).');
