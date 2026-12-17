import { expect, test } from "vitest";

import { batchStatistics, summarize } from "../../scripts/benchmark/statistics.ts";

test("quartiles interpolate linearly between the sorted values", () => {
  // Sorted: 10 20 30 40. Ranks 0.75, 1.5 and 2.25 lie between them.
  expect(summarize([40, 10, 30, 20])).toEqual({ p25: 17.5, median: 25, p75: 32.5 });
  expect(summarize([9, 1, 5, 3, 7])).toEqual({ p25: 3, median: 5, p75: 7 });
  expect(summarize([2])).toEqual({ p25: 2, median: 2, p75: 2 });
  expect(() => summarize([])).toThrow(RangeError);
});

test("every batch counts once, as its elapsed time divided by its operations", () => {
  // Batch averages 1, 2 and 4 ms. Pooling the operations would give 400 ms / 175 = 2.29 ms.
  const batches = [
    { operations: 100, elapsedMs: 100, correct: true },
    { operations: 50, elapsedMs: 100, correct: true },
    { operations: 25, elapsedMs: 100, correct: true },
  ];

  expect(batchStatistics(batches)).toEqual({
    p25: 1.5,
    median: 2,
    p75: 3,
    operationsPerSecond: 500,
  });
});
