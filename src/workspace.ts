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
export const WORKSPACE_SLOTS = [
  { name: "seed", offset: 0, capacity: 32 },
  { name: "signing randomness", offset: 32, capacity: 32 },
  { name: "public key", offset: 64, capacity: 2_592 },
  { name: "expanded secret key", offset: 2_656, capacity: 4_896 },
  { name: "signature", offset: 7_552, capacity: 4_627 },
  { name: "domain separation prefix", offset: 12_192, capacity: 257 },
  { name: "message", offset: 12_464, capacity: 1_048_575 },
] as const satisfies readonly WorkspaceSlot[];

/** Returns the slot called `name`, so callers never depend on its position in the table. */
export function workspaceSlot(name: (typeof WORKSPACE_SLOTS)[number]["name"]): WorkspaceSlot {
  const slot = WORKSPACE_SLOTS.find((candidate) => candidate.name === name);
  if (slot === undefined) {
    throw new Error(`missing workspace slot ${name}`);
  }
  return slot;
}
