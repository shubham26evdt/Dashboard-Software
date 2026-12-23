// Builds the Windows installer:  npm run installer
//
//   installer/out/TallyDashboard-Setup.exe   one file to give to a client (it unpacks and runs Setup)
//   installer/out/TallyDashboard-Setup.zip   the same thing as a zip (unzip, then double-click Install.bat)
//
// The package holds the dashboard (built), a copy of Node.js so nothing has to be installed first,
// and the Windows scripts from installer/win. Run it on Windows.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../server/auth/passwords.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'installer', 'out');
const PKG = path.join(OUT, 'stage', 'TallyDashboard-Setup');
const step = (text) => console.log(`\n> ${text}`);
// npm is a .cmd file, so it needs a shell; the rest are run directly (the folder name has spaces).
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', shell: cmd === 'npm', ...options });

if (process.platform !== 'win32') throw new Error('The installer is built for Windows: run this on Windows.');

/** Text files get Windows line endings: .bat/.cmd/.vbs/.ps1 can misbehave without them. */
const WINDOWS_TEXT = /\.(bat|cmd|vbs|ps1|txt)$/i;
function copyDir(from, to, { crlf = false } = {}) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(source, target, { crlf });
    else if (crlf && WINDOWS_TEXT.test(entry.name)) fs.writeFileSync(target, fs.readFileSync(source, 'utf8').replace(/\r?\n/g, '\r\n'));
    else fs.copyFileSync(source, target);
  }
}

step('Cleaning the output folder');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(PKG, { recursive: true });

step('Building the dashboard');
run('npm', ['run', 'build'], { cwd: ROOT });

step('Collecting the app');
const APP = path.join(PKG, 'app');
copyDir(path.join(ROOT, 'server'), path.join(APP, 'server'));
copyDir(path.join(ROOT, 'client', 'dist'), path.join(APP, 'client', 'dist'));
fs.mkdirSync(path.join(APP, 'scripts'), { recursive: true });
for (const file of ['run-all.js', 'setup.js']) fs.copyFileSync(path.join(ROOT, 'scripts', file), path.join(APP, 'scripts', file));

// Only what runs on the client's PC (the screens are already built), at the exact versions tested here.
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
// xlsx (reads bank statements) is only published at its own address, not on the npm registry, so it keeps its address.
const RUNTIME = ['dotenv', 'express', 'fast-xml-parser', 'pg', '@electric-sql/pglite', '@electric-sql/pglite-socket', 'xlsx'];
const installed = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', name, 'package.json'), 'utf8')).version;
const version = (name) => (/^https?:/.test(rootPkg.dependencies?.[name] ?? '') ? rootPkg.dependencies[name] : installed(name));
fs.writeFileSync(
  path.join(APP, 'package.json'),
  JSON.stringify({ name: 'tally-dashboard-app', version: rootPkg.version, private: true, type: 'module', dependencies: Object.fromEntries(RUNTIME.map((n) => [n, version(n)])) }, null, 2),
);

// Optional: a setup that already carries the sign-in to hand to this client, so nothing has to be typed:
//   npm run installer -- --admin-user acme --admin-password Welcome-2026
// They must replace the password at their first sign-in. The password is inside the setup file: keep it private.
//
// Optional: your own super admin sign-in on the client's dashboard (you then set how many users they may add):
//   npm run installer -- --super-password "a long password of yours" [--super-user yourname]
// Only a hash of it goes into the setup file. Give it every time you build, or that setup has no super admin.
const flag = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const adminUser = flag('admin-user');
const adminPassword = flag('admin-password');
const preset = {};
if (adminUser || adminPassword) {
  if (!adminUser || !adminPassword) throw new Error('Give both --admin-user and --admin-password (or neither).');
  if (!/^[a-z0-9][a-z0-9._@-]{2,59}$/.test(adminUser.toLowerCase())) throw new Error('--admin-user: 3 to 60 characters, letters, numbers, dot, dash, underscore or @.');
  if (adminPassword.length < 8 || adminPassword.length > 200 || /['"`]/.test(adminPassword)) throw new Error('--admin-password: at least 8 characters, without quote marks.');
  Object.assign(preset, { adminUsername: adminUser.toLowerCase(), adminPassword });
  console.log(`  This setup carries the sign-in: username ${adminUser.toLowerCase()}`);
}
const superPassword = flag('super-password');
const superUser = (flag('super-user') ?? 'superadmin').toLowerCase();
if (superPassword) {
  if (!/^[a-z0-9][a-z0-9._@-]{2,59}$/.test(superUser)) throw new Error('--super-user: 3 to 60 characters, letters, numbers, dot, dash, underscore or @.');
  if (superUser === (preset.adminUsername ?? 'admin')) throw new Error('--super-user must differ from the admin\'s username.');
  if (superPassword.length < 12 || superPassword.length > 200) throw new Error('--super-password: at least 12 characters.');
  Object.assign(preset, { superUsername: superUser, superPasswordHash: await hashPassword(superPassword) });
  console.log(`  This setup carries your super admin sign-in: username ${superUser}`);
} else if (flag('super-user')) {
  throw new Error('--super-user needs --super-password.');
} else {
  console.log('  No super admin in this setup (give --super-password to add yours).');
}
if (Object.keys(preset).length) fs.writeFileSync(path.join(APP, 'preset.json'), JSON.stringify(preset, null, 2));

step('Installing the app\'s libraries');
run('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: APP });

step('Adding Node.js and the Windows scripts');
fs.mkdirSync(path.join(PKG, 'runtime'), { recursive: true });
fs.copyFileSync(process.execPath, path.join(PKG, 'runtime', 'node.exe'));
copyDir(path.join(ROOT, 'installer', 'win'), path.join(PKG, 'tools'), { crlf: true });
fs.writeFileSync(path.join(PKG, 'Install.bat'), fs.readFileSync(path.join(ROOT, 'installer', 'Install.bat'), 'utf8').replace(/\r?\n/g, '\r\n'));
fs.writeFileSync(path.join(PKG, 'README.txt'), fs.readFileSync(path.join(ROOT, 'installer', 'win', 'README.txt'), 'utf8').replace(/\r?\n/g, '\r\n'));

step('Making the zip');
const ZIP = path.join(OUT, 'TallyDashboard-Setup.zip');
// Windows' own tar (a different tar earlier on the PATH, such as Git's, reads "C:" as a remote host).
run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', ZIP, '-C', path.join(OUT, 'stage'), 'TallyDashboard-Setup']);

step('Making the single Setup.exe');
// A small C# program with the zip packed inside it, compiled with the compiler that ships with Windows.
const EXE = path.join(OUT, 'TallyDashboard-Setup.exe');
const csc = ['Framework64', 'Framework'].map((d) => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', d, 'v4.0.30319', 'csc.exe')).find((p) => fs.existsSync(p));
if (csc) {
  run(csc, [
    '/nologo', '/optimize+', '/target:exe', `/out:${EXE}`,
    `/resource:${ZIP},payload.zip`,
    '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
    path.join(ROOT, 'installer', 'SetupStub.cs'),
  ]);
} else {
  console.warn('The C# compiler was not found, so only the zip was made.');
}

const size = (file) => (fs.existsSync(file) ? `${(fs.statSync(file).size / 1048576).toFixed(0)} MB` : 'not built');
console.log(`\nReady:\n  ${EXE}  (${size(EXE)})\n  ${ZIP}  (${size(ZIP)})`);
