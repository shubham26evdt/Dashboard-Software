// Shares the Windows setup from this PC:  npm run share
//
// Starts a tiny web server that offers ONLY the installer files, and prints the link to send.
// The link works for anyone on the same Wi-Fi / network while this window stays open.
// Close the window (or press Ctrl+C) to stop sharing.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'installer', 'out');
const PORT = Number(process.env.SHARE_PORT) || 8765;
const FILES = ['TallyDashboard-Setup.exe', 'TallyDashboard-Setup.zip'];

const main = FILES.find((name) => fs.existsSync(path.join(OUT, name)));
if (!main) {
  console.error('\n  The setup file has not been built yet. Run:  npm run installer\n');
  process.exit(1);
}

const mb = (name) => (fs.statSync(path.join(OUT, name)).size / 1048576).toFixed(0);
const available = FILES.filter((name) => fs.existsSync(path.join(OUT, name)));

const page = () => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tally Dashboard - Setup</title>
<body style="font-family:Segoe UI,Arial,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;color:#070d4b">
<h1 style="margin:0 0 6px">Tally Dashboard</h1>
<p style="color:#555;margin:0 0 22px">Download the setup, then double-click it.</p>
<a href="/${main}" style="display:inline-block;background:#e10a17;color:#fff;text-decoration:none;font-weight:600;padding:14px 22px;border-radius:8px">Download Setup (${mb(main)} MB)</a>
<p style="color:#555;font-size:14px;margin-top:22px">If Windows says <b>"Windows protected your PC"</b>, click <b>More info</b>, then <b>Run anyway</b>.</p>
${available.filter((n) => n !== main).map((n) => `<p style="font-size:13px"><a href="/${n}">${n}</a> (${mb(n)} MB) - use this if the .exe is blocked</p>`).join('')}
</body>`;

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
  if (url === '') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page());
  }
  if (!available.includes(url)) { res.writeHead(404); return res.end('Not found'); }
  const file = path.join(OUT, url);
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': fs.statSync(file).size,
    'Content-Disposition': `attachment; filename="${url}"`,
  });
  if (req.method === 'HEAD') return res.end();
  console.log(`  ${new Date().toLocaleTimeString()}  ${req.socket.remoteAddress?.replace('::ffff:', '')} is downloading ${url}`);
  fs.createReadStream(file).pipe(res);
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `\n  Port ${PORT} is already in use. Close the other share window, or run with SHARE_PORT=9000.\n` : error);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
  console.log('\n  Sharing the Tally Dashboard setup. Send this link:\n');
  for (const ip of addresses) console.log(`      http://${ip}:${PORT}`);
  if (!addresses.length) console.log(`      http://localhost:${PORT}   (this PC is not on a network)`);
  console.log('\n  Works for anyone on the same Wi-Fi / network, while this window stays open.');
  console.log('  If Windows asks about the firewall, click "Allow access".  Press Ctrl+C to stop.\n');
});
