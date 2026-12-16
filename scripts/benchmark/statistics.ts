import type { Batch, Warmup } from "./model.ts";

export interface Summary {
  readonly p25: number;
  readonly median: number;
  readonly p75: number;
}

/** Quartiles with linear interpolation between the sorted values at rank (n − 1)p. */
export function summarize(values: readonly number[]): Summary {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (fraction: number): number => {
    const rank = (sorted.length - 1) * fraction;
    const low = sorted[Math.floor(rank)];
    const high = sorted[Math.ceil(rank)];
    if (low === undefined || high === undefined) {
      throw new RangeError("no values to summarize");
    }
    return low + (high - low) * (rank - Math.floor(rank));
  };
  return { p25: at(0.25), median: at(0.5), p75: at(0.75) };
}

/** Statistics of the batch averages, in milliseconds per operation. */
export function batchStatistics(
  batches: readonly Batch[],
): Summary & { readonly operationsPerSecond: number } {
  const summary = summarize(batches.map(({ elapsedMs, operations }) => elapsedMs / operations));
  return { ...summary, operationsPerSecond: 1000 / summary.median };
}

/**
 * Whether the slowest batch took at least twice the time per operation of the fastest batch or of
 * the warm-up. The median may then describe only one of two speeds.
 */
export function changedSpeed(warmup: Warmup, batches: readonly Batch[]): boolean {
  const averages = batches.map(({ elapsedMs, operations }) => elapsedMs / operations);
  return Math.max(...averages) >= 2 * Math.min(warmup.elapsedMs / warmup.operations, ...averages);
}
