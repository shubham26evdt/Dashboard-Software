// Builds the Tally Connector's Windows installer:  npm run connector-installer
//
//   installer/out-connector/TallyConnector-Setup.exe   one file to put on the Tally PC (it unpacks and runs Setup)
//   installer/out-connector/TallyConnector-Setup.zip   the same thing as a zip (unzip, then double-click Install.bat)
//
// The one setup for everybody: it knows the dashboard's address, and each person types the username and password
// they use on the dashboard:
//   npm run connector-installer -- --url https://dashboard.example.com
// Optional, to make one that is already connected to a single Tally (nobody types anything):
//   npm run connector-installer -- --url https://dashboard.example.com --key K7QM-X2PD-9TWA-HF4C
// The key is then inside the setup file: treat that file like a password.
//
// The package holds the connector, a copy of Node.js (nothing has to be installed first; the connector
// needs no libraries of its own) and the Windows scripts from installer/connector-win. Run it on Windows.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'installer', 'out-connector');
const NAME = 'TallyConnector-Setup';
const PKG = path.join(OUT, 'stage', NAME);
const step = (text) => console.log(`\n> ${text}`);
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...options });

if (process.platform !== 'win32') throw new Error('The installer is built for Windows: run this on Windows.');

const flag = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
};

/** Text files get Windows line endings: .bat/.cmd/.vbs/.ps1 can misbehave without them. */
const WINDOWS_TEXT = /\.(bat|cmd|vbs|ps1|txt)$/i;
function copyDir(from, to, { crlf = false, skip = [] } = {}) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.includes(entry.name)) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(source, target, { crlf, skip });
    else if (crlf && WINDOWS_TEXT.test(entry.name)) fs.writeFileSync(target, fs.readFileSync(source, 'utf8').replace(/\r?\n/g, '\r\n'));
    else fs.copyFileSync(source, target);
  }
}

step('Cleaning the output folder');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(PKG, { recursive: true });

step('Collecting the connector');
const APP = path.join(PKG, 'app');
copyDir(path.join(ROOT, 'connector'), APP);

const url = flag('url');
const key = flag('key');
if (url || key) {
  if (!url) throw new Error('Give --url (the dashboard address) with --key.');
  fs.writeFileSync(path.join(APP, 'preset.json'), JSON.stringify(key ? { dashboardUrl: url, key } : { dashboardUrl: url }, null, 2));
  console.log(key ? `  This setup is already connected to ${url}` : `  This setup knows the dashboard address ${url}: each person only types their username and password.`);
}

step('Adding Node.js and the Windows scripts');
fs.mkdirSync(path.join(PKG, 'runtime'), { recursive: true });
fs.copyFileSync(process.execPath, path.join(PKG, 'runtime', 'node.exe'));
// Install.bat belongs at the top of the package, not in the install folder.
copyDir(path.join(ROOT, 'installer', 'connector-win'), path.join(PKG, 'tools'), { crlf: true, skip: ['Install.bat'] });
for (const file of ['Install.bat', 'README.txt']) {
  fs.writeFileSync(path.join(PKG, file), fs.readFileSync(path.join(ROOT, 'installer', 'connector-win', file), 'utf8').replace(/\r?\n/g, '\r\n'));
}

step('Making the zip');
const ZIP = path.join(OUT, `${NAME}.zip`);
// Windows' own tar (a different tar earlier on the PATH, such as Git's, reads "C:" as a remote host).
run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', ZIP, '-C', path.join(OUT, 'stage'), NAME]);

step('Making the single Setup.exe');
// The same small C# program as the dashboard's setup, with this zip packed inside it and a note saying which package it is.
const EXE = path.join(OUT, `${NAME}.exe`);
const INFO = path.join(OUT, 'package.txt');
fs.writeFileSync(INFO, `${NAME}|Tally Connector - Setup`);
const csc = ['Framework64', 'Framework'].map((d) => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', d, 'v4.0.30319', 'csc.exe')).find((p) => fs.existsSync(p));
if (csc) {
  run(csc, [
    '/nologo', '/optimize+', '/target:exe', `/out:${EXE}`,
    `/resource:${ZIP},payload.zip`, `/resource:${INFO},package.txt`,
    '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
    path.join(ROOT, 'installer', 'SetupStub.cs'),
  ]);
} else {
  console.warn('The C# compiler was not found, so only the zip was made.');
}

const size = (file) => (fs.existsSync(file) ? `${(fs.statSync(file).size / 1048576).toFixed(0)} MB` : 'not built');
console.log(`\nReady:\n  ${EXE}  (${size(EXE)})\n  ${ZIP}  (${size(ZIP)})`);
