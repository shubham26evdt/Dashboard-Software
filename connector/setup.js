// Setup for the installed Tally Connector (Windows). Run by Install.bat after the files are copied.
// It fills in the dashboard address and key if this setup came with them, checks that TallyPrime
// answers, makes the Desktop and Startup shortcuts, starts the connector and opens its window.
// There are no questions: whatever is missing is asked in the connector's own window.
//
// For IT staff and tests, set these environment variables first:
//   TC_DASHBOARD_URL, TC_KEY   fill in the dashboard address and key
//   TC_NO_SHORTCUTS=1  TC_NO_START=1  TC_NO_BROWSER=1

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, VERSION, createStore } from './lib/config.js';
import { ping } from './lib/tally.js';

const APP = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const say = (text = '') => console.log(text);
const ps = (text) => String(text).replace(/'/g, "''");

fs.mkdirSync(path.join(HOME, 'logs'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'data'), { recursive: true });

say();
say(`  Tally Connector ${VERSION}`);
say();

// ----------------------------------------------- the dashboard address and key
const store = createStore();
let preset = {};
try {
  preset = JSON.parse(fs.readFileSync(path.join(APP, 'preset.json'), 'utf8'));
} catch {
  /* this setup came without them */
}
const fill = {};
const url = env.TC_DASHBOARD_URL || (!store.get().dashboardUrl && preset.dashboardUrl) || '';
const key = env.TC_KEY || (!store.get().key && preset.key) || '';
if (url) fill.dashboardUrl = url;
if (key) fill.key = key;
if (Object.keys(fill).length) store.set(fill);
const linked = Boolean(store.get().dashboardUrl && store.get().key);
say(linked ? `  Dashboard: ${store.get().dashboardUrl}` : store.get().dashboardUrl ? `  Dashboard: ${store.get().dashboardUrl}. Your username and password are asked for in the window that opens next.` : '  The dashboard address, username and password are asked for in the window that opens next.');

// ------------------------------------------------------------------- TallyPrime
const tallyUrl = store.tallyUrl();
say();
say(`  Checking TallyPrime at ${tallyUrl} ...`);
const tally = await ping(tallyUrl);
if (tally.ok) {
  say('  TallyPrime answered.');
} else {
  say(`  TallyPrime did not answer yet: ${tally.error}`);
  say('  That is fine for now. Before the dashboard can read it:');
  say('     a) Open TallyPrime and load your company.');
  say('     b) Press F1 (Help) > Settings > Connectivity > Client/Server configuration.');
  say('        (Tally.ERP 9: Gateway of Tally > F12 > Advanced Configuration.)');
  say('     c) Set "TallyPrime acts as" to Both and the Port to 9000. Save.');
  say('  The Tally Connector window shows when it works.');
}

// -------------------------------------------------------------------- shortcuts
// The icon is the connector's own logo (app\ui\connector.ico); a stock Windows icon if that file is missing.
const logo = path.join(APP, 'ui', 'connector.ico');
const icon = fs.existsSync(logo) ? logo : `${path.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'shell32.dll')},13`;

function shortcut(folder, target, args, description) {
  const script = `
    $dir = [Environment]::GetFolderPath('${folder}')
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $dir 'Tally Connector.lnk'))
    $s.TargetPath = '${ps(target)}'
    $s.Arguments = '${ps(args)}'
    $s.WorkingDirectory = '${ps(HOME)}'
    $s.Description = '${ps(description)}'
    $s.IconLocation = '${ps(icon)}'
    $s.WindowStyle = 7
    $s.Save()`;
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { stdio: 'ignore' });
}

if (!env.TC_NO_SHORTCUTS) {
  try {
    const open = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${path.join(HOME, 'open-connector.ps1')}"`;
    shortcut('Desktop', 'powershell.exe', open, 'Open the Tally Connector');
    // 'Programs' is the Start menu, so pressing the Windows key and typing "Tally Connector" finds it.
    shortcut('Programs', 'powershell.exe', open, 'Open the Tally Connector');
    shortcut('Startup', 'wscript.exe', `"${path.join(HOME, 'start-hidden.vbs')}"`, 'Starts the Tally Connector in the background');
    say();
    say('  Added a "Tally Connector" icon to the Desktop and the Start menu. It also starts by itself when this computer starts.');
  } catch {
    say('  (Could not create the shortcuts. Open the connector with the file "open-connector.ps1" in the Tally Connector folder.)');
  }
}

// ------------------------------------------------------------------------ start
async function get(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return res.ok ? res : null;
  } catch {
    return null;
  }
}

if (!env.TC_NO_START) {
  const port = Number(env.TC_UI_PORT) || store.get().uiPort;
  say();
  process.stdout.write('  Starting the connector ');
  spawn('wscript.exe', [path.join(HOME, 'start-hidden.vbs')], { detached: true, stdio: 'ignore' }).unref();
  let up = false;
  for (let i = 0; i < 30 && !up; i++) {
    up = Boolean(await get(`http://127.0.0.1:${port}/ui/logo.svg`));
    if (!up) {
      process.stdout.write('.');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  say();

  if (!up) {
    say('  The connector did not start in time. Look at the file  logs\\app.log  in the Tally Connector folder.');
    process.exitCode = 1;
  } else {
    say('  The connector is running.');
    if (!env.TC_NO_BROWSER) {
      spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(HOME, 'open-connector.ps1')], { detached: true, stdio: 'ignore' }).unref();
    }
    say();
    say('  ==============================================');
    say(linked ? '   Done. It is connecting to your dashboard now.' : '   Almost done. Type the dashboard address and key in the window.');
    say('   Keep TallyPrime open with the company loaded.');
    say('  ==============================================');
  }
}
