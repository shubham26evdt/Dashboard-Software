// Setup for the installed app (Windows). Run by Install.bat after the files are copied.
// It asks a few questions, checks that TallyPrime answers, writes .env, makes the Desktop and
// Startup shortcuts, starts the dashboard and opens it.
//
// To run without questions (IT staff, tests), set these environment variables first:
//   TD_NONINTERACTIVE=1  TD_TALLY_URL  TD_COMPANY  TD_MANAGERS  TD_PORT  TD_DB_PORT
//   TD_NO_SHORTCUTS=1 (no Desktop/Startup shortcuts)  TD_NO_BROWSER=1  TD_NO_START=1
//   TD_ADMIN_USERNAME  TD_ADMIN_PASSWORD   a different starting sign-in than the default in DEFAULT_SIGN_IN below (a setup
//                                           built with `npm run installer -- --admin-user X --admin-password Y` has them inside)
// A setup built with `--super-password` also carries the super admin's sign-in (as a password hash, never the password).

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = path.resolve(APP, '..');
const ENV_FILE = path.join(APP, '.env');
const PRESET_FILE = path.join(APP, 'preset.json');

/**
 * The sign-in every new installation starts with. The user is made to choose their own password at their first
 * sign-in, and this one stops working. To use other defaults, change them here and build the installer again.
 */
const DEFAULT_SIGN_IN = { username: 'admin', password: 'Welcome@123' };
const env = process.env;
const interactive = !env.TD_NONINTERACTIVE && process.stdin.isTTY;
const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;

const say = (text = '') => console.log(text);
const ask = async (question, fallback = '') => {
  if (!rl) return fallback;
  const answer = (await rl.question(`  ${question}${fallback ? ` [${fallback}]` : ''}: `)).trim();
  return answer || fallback;
};
const yes = async (question, fallback = true) => {
  const answer = (await ask(`${question} (${fallback ? 'Y/n' : 'y/N'})`, '')).toLowerCase();
  return answer ? answer.startsWith('y') : fallback;
};

/** "192.168.1.5" -> "http://192.168.1.5:9000" */
function tallyUrl(text) {
  let url = text.trim() || 'http://localhost:9000';
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  if (!/:\d+(\/|$)/.test(url.replace(/^https?:\/\//i, ''))) url = `${url.replace(/\/+$/, '')}:9000`;
  return url.replace(/\/+$/, '');
}

async function checkTally(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const text = (await res.text()).replace(/<[^>]+>/g, '').trim();
    return /running/i.test(text) ? { ok: true } : { ok: false, why: `The address answered, but not like TallyPrime ("${text.slice(0, 60)}")` };
  } catch (err) {
    const code = err.cause?.code ?? err.name;
    return { ok: false, why: code === 'ECONNREFUSED' ? 'Nothing is listening there' : code === 'TimeoutError' ? 'No answer within 5 seconds' : `Could not connect (${code})` };
  }
}

/** The companies TallyPrime has open, or [] if it cannot say. */
async function companies(url) {
  try {
    env.TALLY_URL = url;
    const { tallyRequest } = await import(pathToFileURL(path.join(APP, 'server/tally/client.js')).href);
    const { requests } = await import(pathToFileURL(path.join(APP, 'server/tally/requests.js')).href);
    const { parseCompanies } = await import(pathToFileURL(path.join(APP, 'server/tally/parse.js')).href);
    return parseCompanies(await tallyRequest(requests.companies({}), { url, timeoutMs: 15000 }));
  } catch {
    return [];
  }
}

/** A value for .env that survives spaces, # and quotes. */
const quote = (v) => (!v ? '' : !v.includes("'") ? `'${v}'` : !v.includes('`') ? `\`${v}\`` : v.replace(/['"`]/g, ''));

const readEnv = () => Object.fromEntries(fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Z_]+)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].replace(/^['"`]|['"`]$/g, '')]));

const ps = (text) => String(text).replace(/'/g, "''");

/** What is wrong with a starting sign-in, in words, or '' when it is fine (the same rules the dashboard applies). */
function signInProblem(username, password) {
  if (!/^[a-z0-9][a-z0-9._@-]{2,59}$/.test(username)) return 'A username is 3 to 60 characters: letters, numbers, dot, dash, underscore or @.';
  if (password && (password.length < 8 || password.length > 200)) return 'A password is at least 8 characters.';
  if (/['"`]/.test(password)) return 'Please leave quote marks out of the password.';
  return '';
}

function shortcut(folder, name, target, args, description) {
  const script = `
    $dir = [Environment]::GetFolderPath('${folder}')
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $dir '${name}.lnk'))
    $s.TargetPath = '${ps(target)}'
    $s.Arguments = '${ps(args)}'
    $s.WorkingDirectory = '${ps(HOME)}'
    $s.Description = '${ps(description)}'
    $s.IconLocation = '${ps(path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'shell32.dll'))},13'
    $s.WindowStyle = 7
    $s.Save()`;
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { stdio: 'ignore' });
}

async function waitForDashboard(port) {
  for (let i = 0; i < 90; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    if (i % 5 === 4) process.stdout.write('.');
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** Puts the supplier's own sign-in into .env: on a new installation and on an update that keeps the settings. */
function writeSuperAdmin({ superUsername, superPasswordHash }) {
  const lines = fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/).filter((l) => !/^\s*SUPER_ADMIN_(USERNAME|PASSWORD_HASH)\s*=/.test(l) && l !== SUPER_NOTE);
  while (lines.at(-1) === '') lines.pop();
  lines.push('', SUPER_NOTE, `SUPER_ADMIN_USERNAME=${superUsername}`, `SUPER_ADMIN_PASSWORD_HASH=${quote(superPasswordHash)}`, '');
  fs.writeFileSync(ENV_FILE, lines.join('\r\n'));
}
const SUPER_NOTE = '# The super admin (support) sign-in of whoever supplied this dashboard. Only a hash of the password is kept.';

// ------------------------------------------------------------------ steps

say();
say('  Setup will ask a few short questions. Press Enter to accept the answer in [brackets].');
say();

// What the setup was built with, if anything: a different first sign-in, and the super admin.
let preset = {};
try {
  preset = JSON.parse(fs.readFileSync(PRESET_FILE, 'utf8'));
} catch {
  /* no preset */
}

let settings;
let startedWith = null; // the sign-in this run set up, to show at the end
if (fs.existsSync(ENV_FILE) && interactive && (await yes('Settings from the earlier installation were found. Keep them?', true))) {
  settings = readEnv();
  say('  Keeping your settings.');
} else if (fs.existsSync(ENV_FILE) && !interactive) {
  settings = readEnv();
} else {
  say('  1. Where is TallyPrime?');
  say('     Press Enter if TallyPrime is on THIS computer. Otherwise type the other computer\'s address, e.g. 192.168.1.25');
  let url = tallyUrl(await ask('TallyPrime address', env.TD_TALLY_URL ?? ''));
  say();
  say(`  Checking TallyPrime at ${url} ...`);
  let check = await checkTally(url);
  while (!check.ok) {
    say();
    say(`  TallyPrime did not answer: ${check.why}.`);
    say('  Please do this in Tally on that computer, then try again:');
    say('     a) Open Tally and open the company.');
    say('     b) TallyPrime:   press F1 (Help) > Settings > Connectivity > Client/Server configuration.');
    say('        Tally.ERP 9:  Gateway of Tally > F12 (Configure) > Advanced Configuration.');
    say('     c) Set "TallyPrime acts as" (Tally.ERP 9: "Tally.ERP 9 is acting as") to Both, and Port to 9000. Save.');
    if (!interactive || !(await yes('Check again?', true))) break;
    const again = await ask('TallyPrime address', url);
    url = tallyUrl(again);
    check = await checkTally(url);
  }
  say(check.ok ? '  TallyPrime answered. Connected.' : '  Continuing without a connection. The dashboard will keep trying.');

  let company = env.TD_COMPANY ?? '';
  if (check.ok && !company) {
    const list = await companies(url);
    if (list.length > 1) {
      say();
      say('  2. Which company should the dashboard show?');
      list.forEach((c, i) => say(`     ${i + 1}) ${c}`));
      const pick = Number(await ask('Number (Enter = the company that is open in TallyPrime)', ''));
      company = list[pick - 1] ?? '';
    } else if (list.length === 1) {
      say(`  Company: ${list[0]}`);
    }
  }

  say();
  say('  3. Who follows up payments in your team? (optional)');
  const managers = await ask('Names separated by commas, or Enter to skip', env.TD_MANAGERS ?? '');

  // The first sign-in: the default above, unless another was given in advance (environment or a file inside the setup).
  const adminUser = (env.TD_ADMIN_USERNAME || preset.adminUsername || DEFAULT_SIGN_IN.username).trim().toLowerCase();
  const adminPass = env.TD_ADMIN_PASSWORD || preset.adminPassword || DEFAULT_SIGN_IN.password;
  const signInIssue = signInProblem(adminUser, adminPass);
  if (signInIssue) {
    say(`  The sign-in given to Setup cannot be used: ${signInIssue}`);
    process.exit(1);
  }
  startedWith = { username: adminUser, password: adminPass };

  const port = Number(env.TD_PORT) || 4000;
  const dbPort = Number(env.TD_DB_PORT) || 54329;
  const lines = [
    '# Tally Dashboard settings, written by Setup.',
    '# To change one: edit it here, then double-click "restart.cmd" in the Tally Dashboard folder.',
    '',
    `TALLY_URL=${url}`,
    `TALLY_COMPANY=${quote(company)}`,
    `ACCOUNT_MANAGERS=${quote(managers)}`,
    '',
    `PORT=${port}`,
    `DEV_DB_PORT=${dbPort}`,
    `DATA_DIR=${path.join(HOME, 'data').replace(/\\/g, '/')}`,
    `STOP_FILE=${path.join(HOME, 'stop.signal').replace(/\\/g, '/')}`,
    '',
    '# This is a real company: no demo data.',
    'DEMO_DATA=off',
    '',
    '# Entries made in the dashboard are sent into TallyPrime as vouchers and masters.',
    '# Change this to off to make the dashboard read-only.',
    'TALLY_WRITE=on',
    '',
    '# Sign-in. The starting password works until the user chooses their own at the first sign-in; after that it does nothing.',
    `ADMIN_USERNAME=${adminUser}`,
    `ADMIN_START_PASSWORD=${quote(adminPass)}`,
    '',
    '# Sending WhatsApp reminders through the WhatsApp Business API needs a Meta account; see the user guide.',
    '# WHATSAPP_ACCESS_TOKEN=',
    '# WHATSAPP_PHONE_NUMBER_ID=',
    '',
  ];
  fs.writeFileSync(ENV_FILE, lines.join('\r\n'));
  settings = readEnv();
}

if (preset.superPasswordHash) writeSuperAdmin(preset);
fs.rmSync(PRESET_FILE, { force: true }); // it held the starting password; the settings now carry it
fs.mkdirSync(path.join(HOME, 'logs'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'data'), { recursive: true });
const port = Number(settings.PORT) || 4000;

if (!env.TD_NO_SHORTCUTS) {
  try {
    shortcut('Desktop', 'Tally Dashboard', 'powershell.exe', `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${path.join(HOME, 'open-dashboard.ps1')}"`, 'Open the Tally Dashboard');
    shortcut('Startup', 'Tally Dashboard', 'wscript.exe', `"${path.join(HOME, 'start-hidden.vbs')}"`, 'Starts the Tally Dashboard in the background');
    say();
    say('  Added a "Tally Dashboard" icon to the Desktop. It also starts by itself when this computer starts.');
  } catch {
    say('  (Could not create the shortcuts. You can open the dashboard from the file "open-dashboard.ps1" in the Tally Dashboard folder.)');
  }
}

if (!env.TD_NO_START) {
  say();
  process.stdout.write('  Starting the dashboard (the first start takes up to a minute) ');
  spawn('wscript.exe', [path.join(HOME, 'start-hidden.vbs')], { detached: true, stdio: 'ignore' }).unref();
  const up = await waitForDashboard(port);
  say();
  if (up) {
    say();
    say('  ==============================================');
    say('   Done. The dashboard is running.');
    say(`   Address:  http://localhost:${port}`);
    // The first sign-in: the dashboard leaves it here until its password is changed.
    const login = path.join(settings.DATA_DIR || path.join(HOME, 'data'), 'admin-login.txt');
    if (startedWith) {
      say(`   Username: ${startedWith.username}`);
      say(`   Password: ${startedWith.password}   (the starting password)`);
      say('   They choose their own password when they first sign in.');
    } else if (fs.existsSync(login)) {
      const left = fs.readFileSync(login, 'utf8');
      say(`   Username: ${left.match(/Username: (\S+)/)?.[1] ?? 'admin'}`);
      say(`   Password: ${left.match(/Password: (\S+)/)?.[1] ?? '(see data\\admin-login.txt)'}`);
      say('   You choose your own password when you first sign in.');
    }
    say('   Keep TallyPrime open with the company loaded.');
    say('  ==============================================');
    if (!env.TD_NO_BROWSER) spawn('cmd', ['/c', 'start', '', `http://localhost:${port}`], { detached: true, stdio: 'ignore' }).unref();
  } else {
    say('  The dashboard did not start in time. Look at the file  logs\\app.log  in the Tally Dashboard folder.');
    process.exitCode = 1;
  }
}
rl?.close();
