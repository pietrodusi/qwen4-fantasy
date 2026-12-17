// Zero-dependency static file server for local dev and the headless test harness.
//
// CLI:    node tools/serve.mjs [port]     (default 8123; env PORT overrides)
// API:    import { startServer } from './serve.mjs'
//         const { port, url, close } = await startServer({ port = 0, root = process.cwd() })
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export async function startServer({ port = 0, root = process.cwd() } = {}) {
  const rootAbs = resolve(root);
  const rootReal = realpathSync(rootAbs);

  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const rel = pathname === '/' ? '/index.html' : pathname;
      const filePath = resolve(join(rootAbs, normalize(rel)));
      // Path-traversal guard: the resolved path must stay inside root.
      if (filePath !== rootAbs && !filePath.startsWith(rootAbs + sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      // Symlink guard: a link inside root pointing outside must not be served
      // either (matters because the server binds all interfaces — see below).
      let real = null;
      try {
        real = realpathSync(filePath);
      } catch {
        /* missing file: readFile below yields the 404 */
      }
      if (real !== null && real !== rootReal && !real.startsWith(rootReal + sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      const data = await readFile(filePath);
      const type = MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });

  await new Promise((ok, fail) => {
    server.once('error', fail);
    // All interfaces, not just loopback: the README promises phones on the
    // same network can open the page (plan task-7 interface). Content is
    // static, read-only and traversal/symlink-guarded; accept the LAN
    // exposure on trusted networks or firewall the port yourself.
    server.listen(port, '0.0.0.0', ok);
  });

  return {
    port: server.address().port,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

// CLI mode (only when run directly, not when imported by tools/shot.mjs).
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  const arg = Number(process.argv[2]);
  const env = Number(process.env.PORT);
  const port = Number.isFinite(arg) ? Math.trunc(arg) : Number.isFinite(env) ? Math.trunc(env) : 8123;
  const s = await startServer({ port });
  console.log(`Serving ${process.cwd()} on ${s.url}`);
}