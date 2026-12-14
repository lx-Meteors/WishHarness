import { APP_VERSION, DEFAULT_PORT } from './config.js';
import { createApp } from './app.js';

const { app, db, recoveredRuns } = createApp();
const host = process.env.WISHHARNESS_HOST || '127.0.0.1';

const server = app.listen(DEFAULT_PORT, host, () => {
  console.log(`WishHarness v${APP_VERSION} listening on http://${host}:${DEFAULT_PORT}`);
  console.log(`SQLite WAL database: ${db.dbPath}`);
  if (recoveredRuns > 0) {
    console.log(`Recovered ${recoveredRuns} interrupted run(s) from previous session.`);
  }
});

const shutdown = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
