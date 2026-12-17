// Headless visual QA harness: renders the page in headless Chrome (SwiftShader
// WebGL2) and reports either image statistics (shot mode) or the page's
// in-page self-test verdict (selftest mode).
//
// Usage:
//   node tools/shot.mjs [--mode=shot|selftest] [--query=<params, no ?>]
//                       [--out=<png>] [--size=WxH] [--crop=WxH]
//                       [--budget=<virtual ms>] [--killafter=<real ms>]
//                       [--chrome=<path>]
//
// --crop=WxH keeps only the top-left WxH of the captured PNG before stats.
// Headless Chrome's --window-size screenshot is larger than the layout
// viewport (measured: 640x360 window → 624x265 viewport), leaving clear-color
// strips that pollute centering and quadrants; crop to the canvas area.
//
// Exit: shot mode → 0 on success (stats JSON on stdout); selftest mode → 0 on
// SELFTEST:PASS, 1 otherwise.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';
import { decodePNG, imageStats } from './pngstats.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

// ---- CLI parsing -----------------------------------------------------------
const args = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)=(.*)$/s.exec(a);
  if (m) args[m[1]] = m[2];
  else if (a.startsWith('--')) args[a.slice(2)] = 'true';
}

const mode = args.mode === 'selftest' ? 'selftest' : 'shot';
const query = args.query ?? '';
const outPath = resolve(repoRoot, args.out ?? join('tools', 'shots', 'shot.png'));
const sizeM = /^(\d+)x(\d+)$/.exec(args.size ?? '640x360');
if (!sizeM) {
  console.error(`bad --size "${args.size}" (want WxH)`);
  process.exit(2);
}
const [winW, winH] = [Number(sizeM[1]), Number(sizeM[2])];
// Budget floor of 10000 virtual ms: at 4000–8000 the DOM/screenshot is taken
// before the first requestAnimationFrame frame renders (task-1 ledger ruling).
// Garbage args (e.g. --budget=abc) become NaN, which would poison
// --virtual-time-budget (Chrome CLI error) or setTimeout (instant kill and a
// confusing "no-marker" FAIL); fall back to the defaults instead.
const budgetArg = Number(args.budget ?? 10000);
const killArg = Number(args.killafter ?? 180000);
const budget = Math.max(10000, Number.isFinite(budgetArg) ? budgetArg : 10000);
const killafter = Number.isFinite(killArg) ? killArg : 180000;

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const chromePath = args.chrome ?? CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chromePath || !existsSync(chromePath)) {
  console.error('no Chrome/Edge binary found (pass --chrome=<path>)');
  process.exit(2);
}

// ---- Run -------------------------------------------------------------------
mkdirSync(dirname(outPath), { recursive: true });

const server = await startServer({ port: 0, root: repoRoot });
const url = `${server.url}/index.html${query ? `?${query}` : ''}`;

const chromeArgs = [
  '--headless',
  '--disable-gpu',
  '--enable-unsafe-swiftshader',
  '--no-sandbox',
  `--window-size=${winW},${winH}`,
  `--virtual-time-budget=${budget}`,
];
if (mode === 'selftest') {
  chromeArgs.push('--dump-dom');
} else {
  chromeArgs.push(`--screenshot=${outPath}`);
}
chromeArgs.push(url);

let stdout = '';
const child = spawn(chromePath, chromeArgs, { cwd: repoRoot, windowsHide: true });
child.stdout.on('data', (d) => { stdout += d; });
child.stderr.on('data', () => {}); // SwiftShader perf noise — ignore

const killTimer = setTimeout(() => child.kill(), killafter);

const exitCode = await new Promise((done) => {
  child.on('exit', (code) => done(code ?? 1));
  child.on('error', (err) => {
    console.error(`failed to spawn chrome: ${err.message}`);
    done(2);
  });
});
clearTimeout(killTimer);
await server.close();

// Chrome's exit code is unreliable on Windows; judge by output artifacts.

if (mode === 'selftest') {
  const m = /SELFTEST:(PASS|FAIL)[^\n]*/.exec(stdout);
  if (m) {
    // The match is usually the <title> copy (head serializes first); drop the
    // tag (allowing for a trailing \r from CRLF line endings).
    console.log(m[0].replace(/<\/title>\s*$/, ''));
    process.exit(m[1] === 'PASS' ? 0 : 1);
  }
  console.error(`SELFTEST:FAIL no-marker (chrome exit ${exitCode}, stdout ${stdout.length} bytes)`);
  process.exit(1);
}

// Shot mode: decode the PNG Chrome wrote and print stats.
try {
  if (!existsSync(outPath)) throw new Error(`chrome produced no ${outPath}`);
  const buf = readFileSync(outPath);
  if (buf.length === 0) throw new Error(`${outPath} is empty`);
  let img = decodePNG(buf);
  const cropM = /^(\d+)x(\d+)$/.exec(args.crop ?? '');
  if (cropM) {
    const cw = Math.min(img.width, Number(cropM[1]));
    const ch = Math.min(img.height, Number(cropM[2]));
    if (cw < img.width || ch < img.height) {
      const rowBytes = cw * img.channels;
      const data = new Uint8Array(rowBytes * ch);
      for (let y = 0; y < ch; y++) {
        data.set(
          img.data.subarray(y * img.width * img.channels, y * img.width * img.channels + rowBytes),
          y * rowBytes
        );
      }
      img = { width: cw, height: ch, channels: img.channels, data };
    }
  }
  const stats = imageStats(img);
  console.log(JSON.stringify(stats));
  process.exit(0);
} catch (err) {
  console.error(`shot failed: ${err.message}`);
  process.exit(1);
}