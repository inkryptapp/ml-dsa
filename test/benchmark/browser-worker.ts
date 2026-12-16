// The worker side of browser.ts. A batch must be the only one in its event loop turn, because
// libraries may leave cleanup to tasks, as mldsa-wasm does with its FinalizationRegistry. This
// fails a measurement whose clock readings in one turn span more than one batch.
import { parentPort, workerData } from "node:worker_threads";

let batchMs = Number.POSITIVE_INFINITY;
let problem: string | undefined;
let turn: { first: number; last: number; longestGap: number } | undefined;

const now = performance.now.bind(performance);
performance.now = () => {
  const reading = now();
  if (turn === undefined) {
    turn = { first: reading, last: reading, longestGap: 0 };
    setImmediate(() => {
      turn = undefined;
    });
  }
  turn.longestGap = Math.max(turn.longestGap, reading - turn.last);
  turn.last = reading;
  // A batch ends with the first operation that reaches the minimum.
  if (turn.last - turn.first > batchMs + turn.longestGap) {
    problem = "several batches ran without a turn of the event loop between them";
  }
  return reading;
};

Object.assign(globalThis, {
  crossOriginIsolated: true,
  postMessage: (data: unknown) =>
    parentPort?.postMessage(problem === undefined ? data : { error: problem }),
  addEventListener: (_type: "message", listener: (event: { data: unknown }) => void) =>
    parentPort?.on("message", (data) => {
      batchMs = data.settings?.batchMs ?? batchMs;
      listener({ data });
    }),
});
await import(workerData);
