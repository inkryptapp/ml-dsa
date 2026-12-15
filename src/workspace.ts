export interface WorkspaceSlot {
  readonly name: string;
  /** Bytes from the first 16-byte boundary at or above `__heap_base`. */
  readonly offset: number;
  readonly capacity: number;
}

/**
 * Disjoint fixed slots for the largest parameter set and the maximum message, in address
 * order (spec #21, Implementation Decision 5). The message slot ends 1,061,039 bytes after
 * the workspace start, including 28 bytes of inter-slot padding.
 */
export const WORKSPACE = {
  seed: { offset: 0, capacity: 32 },
  "signing randomness": { offset: 32, capacity: 32 },
  "public key": { offset: 64, capacity: 2_592 },
  "expanded secret key": { offset: 2_656, capacity: 4_896 },
  signature: { offset: 7_552, capacity: 4_627 },
  "domain separation prefix": { offset: 12_192, capacity: 257 },
  message: { offset: 12_464, capacity: 1_048_575 },
} as const satisfies Record<string, Omit<WorkspaceSlot, "name">>;

/** The slots of `WORKSPACE` with their names, in the same order. */
export const WORKSPACE_SLOTS: readonly WorkspaceSlot[] = Object.entries(WORKSPACE).map(
  ([name, slot]) => ({ name, ...slot }),
);
