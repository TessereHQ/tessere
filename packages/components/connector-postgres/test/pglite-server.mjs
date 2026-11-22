// A PostgreSQL server for the connector's tests: PGlite, Postgres compiled to
// WebAssembly, served over Postgres's protocol, so that the driver connects
// to it as to any server. It runs in a process of its own, outside Jest, and
// writes the port it listens on as its first line of output.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 0, maxConnections: 32 });
await server.start();
process.stdout.write(`${JSON.stringify({ port: server.port })}\n`);

process.on('SIGTERM', () => {
  server
    .stop()
    .then(() => db.close())
    .finally(() => process.exit(0));
});
