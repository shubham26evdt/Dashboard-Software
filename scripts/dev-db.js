// Development database for `npm run dev`: a real Postgres engine (PGlite, which
// is Postgres compiled to WebAssembly) served on a local port, so the demo runs
// without installing anything. Its files live in data/pgdata and persist
// between runs.
//
// It starts only when DATABASE_URL is not set. With DATABASE_URL set, the
// connector uses that Postgres server and this script does nothing.

import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.DATABASE_URL) {
  console.log('[db] DATABASE_URL is set, so the built-in development database is not started.');
  process.exit(0);
}

const PORT = Number(process.env.DEV_DB_PORT) || 54329;
const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'pgdata');

const { PGlite } = await import('@electric-sql/pglite');
const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');

const db = await PGlite.create(dataDir);
const server = new PGLiteSocketServer({ db, port: PORT, host: '127.0.0.1', maxConnections: 10 });
await server.start();
console.log(`[db] Development Postgres listening on 127.0.0.1:${PORT} (files in ${path.relative(process.cwd(), dataDir)})`);

async function stop() {
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
