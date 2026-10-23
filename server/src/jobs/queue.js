// Background jobs. With REDIS_URL set they run on a BullMQ queue (they survive restarts, retry with
// backoff, and repeat on a schedule without duplicates across processes). Without Redis the same
// handlers run in-process on timers, exactly like before Phase 5.
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';

const QUEUE = 'dominoflow';
export const RETRY = { attempts: 5, backoff: { type: 'exponential', delay: 30_000 } };

const handlers = new Map(); // job name -> async (data, info) => void
const intervals = new Map(); // job name -> timer (inline mode)
const inlinePending = new Set(); // jobIds waiting to run (inline mode), for de-duplication
let state = { mode: 'inline', error: null, worker: false };
let queue = null;
let worker = null;
let connection = null;
let workerConnection = null;
let onFailed = null;

/** Register what a job does. `info` = { attempt, final } so a handler knows if this is the last try. */
export function defineJob(name, fn) {
  handlers.set(name, fn);
}

export const jobsStatus = () => ({ ...state });

/** Called when a job has failed its last attempt. */
export function onJobFailed(fn) {
  onFailed = fn;
}

async function run(name, data, info) {
  const fn = handlers.get(name);
  if (!fn) throw new Error(`no handler for job "${name}"`);
  return fn(data, info);
}

/** Queue one job. `jobId` makes it unique while it waits (a second add with the same id is ignored). */
export async function enqueue(name, data = {}, { delay = 0, jobId, attempts = RETRY.attempts } = {}) {
  if (queue) {
    return queue.add(name, data, {
      ...RETRY,
      attempts,
      delay: Math.max(0, Math.round(delay)),
      ...(jobId ? { jobId: jobId.replace(/:/g, '_') } : {}),
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }
  if (jobId && inlinePending.has(jobId)) return null;
  if (jobId) inlinePending.add(jobId);
  const attempt = (n) => {
    const t = setTimeout(async () => {
      if (n === 1 && jobId) inlinePending.delete(jobId); // later events start a new bundle
      try {
        await run(name, data, { attempt: n, final: n >= attempts });
      } catch (err) {
        if (n < attempts) attempt(n + 1);
        else {
          console.error(`job ${name} failed: ${err.message}`);
          onFailed?.(name, data, err);
        }
      }
    }, n === 1 ? Math.max(0, delay) : RETRY.backoff.delay * 2 ** (n - 2));
    t.unref?.();
  };
  attempt(1);
  return null;
}

/** Run a job every `ms` (one copy across all processes when on Redis). */
export async function every(name, ms, data = {}, { firstDelay = 5000 } = {}) {
  if (queue) {
    await queue.upsertJobScheduler(`every-${name}`, { every: ms }, { name, data, opts: { removeOnComplete: 100, removeOnFail: 200, attempts: 1 } });
    return;
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await run(name, data, { attempt: 1, final: true });
    } catch (err) {
      console.error(`${name} failed:`, err.message);
    } finally {
      running = false;
    }
  };
  clearInterval(intervals.get(name));
  const first = setTimeout(tick, firstDelay);
  const timer = setInterval(tick, ms);
  first.unref?.();
  timer.unref?.();
  intervals.set(name, timer);
}

/**
 * Connect to Redis when REDIS_URL is set; fall back to in-process if it can't be reached.
 * `runWorker` = process jobs here (the API does by default; `npm run worker` runs a dedicated one).
 */
export async function startJobs({ redisUrl = process.env.REDIS_URL, runWorker = process.env.RUN_WORKER !== 'false', log = console.log } = {}) {
  if (!redisUrl) {
    state = { mode: 'inline', error: null, worker: true };
    return state;
  }
  const probe = new Redis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 3000, lazyConnect: true, enableOfflineQueue: false, retryStrategy: () => null });
  probe.on('error', () => {});
  try {
    await probe.connect();
    await probe.ping();
    await probe.quit();
  } catch (err) {
    probe.disconnect();
    state = { mode: 'inline', error: `Redis at ${redisUrl} is not reachable (${err.code || err.message}); jobs run in-process`, worker: true };
    log?.(state.error);
    return state;
  }
  connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
  queue = new Queue(QUEUE, { connection });
  if (runWorker) {
    worker = new Worker(
      QUEUE,
      async (job) => run(job.name, job.data, { attempt: job.attemptsMade + 1, final: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) }),
      { connection: (workerConnection = new Redis(redisUrl, { maxRetriesPerRequest: null })), concurrency: 5 },
    );
    worker.on('failed', (job, err) => {
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
        console.error(`job ${job.name} failed: ${err.message}`);
        onFailed?.(job.name, job.data, err);
      }
    });
  }
  state = { mode: 'redis', error: null, worker: Boolean(runWorker) };
  return state;
}

/** For tests and shutdown. */
export async function stopJobs() {
  for (const t of intervals.values()) clearInterval(t);
  intervals.clear();
  inlinePending.clear();
  await worker?.close();
  await queue?.close();
  await connection?.quit().catch(() => {});
  await workerConnection?.quit().catch(() => {});
  workerConnection = null;
  worker = null;
  queue = null;
  connection = null;
  state = { mode: 'inline', error: null, worker: false };
}

/** Jobs waiting / failed (Redis only), for the admin page. */
export async function queueCounts() {
  if (!queue) return null;
  return queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
}
