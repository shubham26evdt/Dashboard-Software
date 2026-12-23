// The installed app in ONE process: the built-in database (PGlite, which is Postgres) and the dashboard.
// `npm run db` + `npm start` do the same in two terminals; the Windows installer runs this instead.
//
// Settings come from .env in the app folder (written by Setup). Useful ones:
//   DATA_DIR     where the database files live (default: <app>/data)
//   DEV_DB_PORT  port of the built-in database (default 54329)
//   DATABASE_URL set it to use your own Postgres server instead of the built-in one

import 'dotenv/config';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = (msg) => console.log(`${new Date().toISOString()} [app] ${msg}`);

const listening = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

// Started by the main dashboard as one client's dashboard: stop gently when it says so, or when it goes away.
// (Listening starts here, so that a request to stop while the database is still opening is not missed.)
let stopAsked = false;
let onStopAsked = () => {};
if (process.env.HUB_SECRET && process.send) {
  const ask = () => {
    if (stopAsked) return;
    stopAsked = true;
    log('Stopping: the main dashboard asked, or is gone');
    onStopAsked();
  };
  process.on('message', (message) => message === 'stop' && ask());
  process.once('disconnect', ask);
}

let db = null;
let dbServer = null;
let lock = null;

/**
 * Only one copy may run: two programs on the same database files would damage them. Taking a port is
 * atomic (the second copy is refused at once) and the system gives it back when the program ends,
 * so no stale lock file can ever block a restart.
 */
function takeLock(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        log(`The dashboard is already running (or port ${port} is used by another program). Nothing to do.`);
        process.exit(0);
      }
      resolve(null); // some other problem with the lock port: carry on without it
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (!process.env.DATABASE_URL) {
  const port = Number(process.env.DEV_DB_PORT) || 54329;

  lock = await takeLock(Number(process.env.APP_LOCK_PORT) || port + 1);
  if (await listening(port)) {
    log(`The dashboard is already running (its database is on port ${port}). Nothing to do.`);
    process.exit(0);
  }

  const dataDir = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'), 'pgdata');
  fs.mkdirSync(dataDir, { recursive: true });
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  db = await PGlite.create(dataDir);
  dbServer = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 10 });
  await dbServer.start();
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  log(`Database ready (files in ${dataDir})`);
}

async function stopDatabase() {
  await dbServer?.stop().catch(() => {});
  await db?.close().catch(() => {});
  if (db) log('Database closed');
}
const { beforeExit } = await import('../server/index.js');
beforeExit.push(stopDatabase); // the database is closed properly when the dashboard stops
onStopAsked = () => process.emit('SIGTERM');
if (stopAsked) onStopAsked();

// "Stop" (stop.ps1) leaves a file for us: that is a gentle shutdown, unlike killing the process.
if (process.env.STOP_FILE) {
  const stopFile = path.resolve(process.env.STOP_FILE);
  setInterval(() => {
    if (!fs.existsSync(stopFile)) return;
    try {
      fs.unlinkSync(stopFile);
    } catch {
      /* already gone */
    }
    log('Stopping');
    process.emit('SIGTERM');
  }, 1000).unref();
}
