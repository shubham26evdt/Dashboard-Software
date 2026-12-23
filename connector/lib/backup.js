// Tally Backup: a zip of each added company's data folder, kept on a drive of this PC.
//
//   <drive>\TallyConnectorBackup\<company>\<company>_2026-12-23_1030.zip   (the newest KEEP are kept)
//
// The zip is made by Windows' own tar.exe (Windows 10 1803 and later), so nothing has to be installed.
// The folder is chosen with Windows' own folder dialog. Both are Windows only.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const KEEP = 7;
const ROOT_NAME = 'TallyConnectorBackup';
const windows = process.platform === 'win32';
const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

/** Where TallyPrime keeps company folders when nobody changed it, for the folder dialog to start in. */
const USUAL_DATA = ['C:\\Users\\Public\\TallyPrime\\data', 'C:\\TallyPrime\\data', 'C:\\Program Files\\TallyPrime\\data', 'C:\\Program Files\\Tally\\TallyPrime\\data'];

const safe = (name) => String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 80) || 'Company';
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;

export const companyFolder = (drive, company) => path.join(`${drive}\\`, ROOT_NAME, safe(company));
export const backupRoot = (drive) => path.join(`${drive}\\`, ROOT_NAME);

let drivesCache = { at: 0, list: [] };
/** The drives this PC has (C:, D: ...), for "Select Drive". */
export function listDrives() {
  if (!windows) return ['C:'];
  if (Date.now() - drivesCache.at < 30_000) return drivesCache.list;
  const list = [];
  for (let code = 67; code <= 90; code++) {
    const drive = `${String.fromCharCode(code)}:`;
    try {
      fs.accessSync(`${drive}\\`);
      list.push(drive);
    } catch {
      /* no such drive, or an empty card reader */
    }
  }
  drivesCache = { at: Date.now(), list };
  return list;
}

/** Does this look like a TallyPrime company folder? (It holds Company.900, Company.1800 ...) */
export function looksLikeCompany(folder) {
  try {
    return fs.readdirSync(folder).some((f) => /^company\.\d+$/i.test(f));
  } catch {
    return false;
  }
}

const run = (file, args, timeout) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr: String(stderr || '') }));
      else resolve(String(stdout || ''));
    });
  });

/** Opens Windows' folder dialog and returns the folder chosen, or '' when it was cancelled. */
export async function chooseFolder(company, current) {
  if (!windows) throw new Error('Choosing a folder works on Windows only.');
  const start = [current, ...USUAL_DATA].find((p) => p && fs.existsSync(p)) || '';
  const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    `$d.Description = ${quote(`Choose the TallyPrime data folder of ${company} (inside TallyPrime's "data" folder, usually a number such as 100000).`)}`,
    '$d.ShowNewFolderButton = $false',
    start ? `$d.SelectedPath = ${quote(start)}` : '',
    // An invisible window on top, so the dialog does not open behind the connector's window.
    '$o = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }',
    "if ($d.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }",
  ].filter(Boolean).join('; ');
  const out = await run(path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-STA', '-NonInteractive', '-Command', script], 10 * 60_000);
  return out.trim();
}

/** Zips one company's data folder onto the drive. Returns { file, bytes }. Throws with a message for the window. */
export async function backUp(company, drive) {
  if (!windows) throw new Error('Tally Backup works on Windows only.');
  if (!company.path) throw new Error(`Choose the data folder of ${company.name} first ("Choose Path" on My Companies).`);
  if (!fs.existsSync(company.path)) throw new Error(`The folder ${company.path} does not exist any more. Choose the path of ${company.name} again.`);
  try {
    fs.accessSync(`${drive}\\`);
  } catch {
    throw new Error(`Drive ${drive} is not there. Choose another drive in Settings > Select Drive.`);
  }
  const folder = companyFolder(drive, company.name);
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${safe(company.name)}_${stamp(new Date())}.zip`);
  const partial = `${file}.part`;
  try {
    // -a picks the format from the name, so the ".part" name would not be a zip: give the format plainly.
    await run(path.join(system32, 'tar.exe'), ['-c', '--format', 'zip', '-f', partial, '-C', company.path, '.'], 30 * 60_000);
    fs.renameSync(partial, file);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    const said = (err.stderr || err.message).split(/\r?\n/).find((l) => l.trim()) || err.message;
    if (/denied|being used|locked|sharing/i.test(said)) throw new Error(`TallyPrime is using the files of ${company.name}. Close that company in TallyPrime (or TallyPrime itself) and press Back up now again.`);
    if (err.code === 'ENOENT') throw new Error('This Windows has no tar.exe (it comes with Windows 10 from 2018 on), so the backup cannot be made.');
    throw new Error(`The backup of ${company.name} failed: ${said.trim()}`);
  }
  prune(folder);
  return { file, bytes: fs.statSync(file).size };
}

/** Keeps the newest KEEP zips of one company. */
function prune(folder) {
  const zips = listBackups(folder);
  for (const old of zips.slice(KEEP)) fs.rmSync(old.file, { force: true });
}

/** The zips in one company's backup folder, newest first: [{ file, name, bytes, at }]. */
export function listBackups(folder) {
  try {
    return fs
      .readdirSync(folder)
      .filter((f) => f.toLowerCase().endsWith('.zip'))
      .map((name) => {
        const file = path.join(folder, name);
        const st = fs.statSync(file);
        return { file, name, bytes: st.size, at: st.mtime.toISOString() };
      })
      .sort((a, b) => b.at.localeCompare(a.at));
  } catch {
    return [];
  }
}

/** Shows a folder in Windows Explorer. */
export function openFolder(folder) {
  if (!windows) return;
  fs.mkdirSync(folder, { recursive: true });
  execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [folder], { windowsHide: false }, () => {});
}
