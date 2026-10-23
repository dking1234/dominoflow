// `npm run worker`: a process that only runs background jobs (needs REDIS_URL). Run the API with
// RUN_WORKER=false when you use it, so jobs are processed here instead.
import { migrate } from './db/migrator.js';
import { startJobs, jobsStatus } from './jobs/queue.js';
import { registerJobs, scheduleJobs } from './jobs/index.js';

await migrate({ quiet: true });
if (!process.env.REDIS_URL) {
  console.error('npm run worker needs REDIS_URL in server/.env (without Redis the API runs the jobs itself).');
  process.exit(1);
}
const s = await startJobs({ runWorker: true });
if (s.mode !== 'redis') {
  console.error(s.error);
  process.exit(1);
}
registerJobs();
await scheduleJobs();
console.log(`DominoFlow worker running (${jobsStatus().mode}).`);
