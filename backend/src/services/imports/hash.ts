/**
 * Password hashing for imports, on worker threads.
 *
 * bcryptjs takes about 80 ms a hash at the cost sign-in uses (10). For a list
 * of 5,000 students that is seven minutes on one thread, with the API slowed
 * for everyone meanwhile. A few workers share the work and leave the main
 * thread free; they stop once idle.
 */

import { availableParallelism } from "node:os";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";

/** The same cost as passwords set anywhere else (user resolvers). */
export const HASH_COST = 10;
const IDLE_MS = 30_000;

const bcryptPath = createRequire(import.meta.url).resolve("bcryptjs");

// A worker from source: the same code under tsx in development and once built.
const SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const bcrypt = require(workerData.bcryptPath);
parentPort.on("message", ({ id, password, cost }) => {
  parentPort.postMessage({ id, hash: bcrypt.hashSync(password, cost) });
});
`;

interface Job {
  password: string;
  resolve: (hash: string) => void;
  reject: (err: Error) => void;
}

const size = Math.max(1, Math.min(4, availableParallelism() - 1));
const idle: Worker[] = [];
const busy = new Map<Worker, Job>();
const queue: Job[] = [];
let all: Worker[] = [];
let idleTimer: NodeJS.Timeout | null = null;

function spawn(): Worker {
  const worker = new Worker(SOURCE, { eval: true, workerData: { bcryptPath } });
  worker.unref();
  worker.on("message", ({ hash }: { hash: string }) => {
    busy.get(worker)?.resolve(hash);
    busy.delete(worker);
    idle.push(worker);
    pump();
  });
  worker.on("error", (err) => {
    busy.get(worker)?.reject(err);
    busy.delete(worker);
    all = all.filter((w) => w !== worker);
    pump();
  });
  all.push(worker);
  return worker;
}

function pump(): void {
  while (queue.length) {
    const worker = idle.pop() ?? (all.length < size ? spawn() : null);
    if (!worker) return;
    const job = queue.shift()!;
    busy.set(worker, job);
    worker.postMessage({ id: 0, password: job.password, cost: HASH_COST });
  }
  if (busy.size === 0) {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (busy.size || queue.length) return;
      for (const worker of all) void worker.terminate();
      all = [];
      idle.length = 0;
    }, IDLE_MS);
    idleTimer.unref();
  }
}

/** Hashes each password, in order, spread over the workers. */
export function hashPasswords(passwords: string[]): Promise<string[]> {
  return Promise.all(
    passwords.map(
      (password) =>
        new Promise<string>((resolve, reject) => {
          queue.push({ password, resolve, reject });
          pump();
        }),
    ),
  );
}
