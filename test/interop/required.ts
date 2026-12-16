/**
 * Major version of the active Node.js LTS line. Later lines must have native support too, so the
 * requirement still holds in CI's `lts/*` job before this number is raised for a new line.
 */
const ACTIVE_LTS = 26;

/** Whether the native checks must pass on this Node.js version instead of skipping. */
export function requiresNative(version: string): boolean {
  return Number.parseInt(version, 10) >= ACTIVE_LTS;
}
