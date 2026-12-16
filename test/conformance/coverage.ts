import { describe, expect, test } from "vitest";

import { perSet, suiteLabel } from "../inventory/inventory.ts";
import {
  type Boundary,
  formatLocation,
  PARAMETER_SETS,
  type ParameterSet,
  type VectorCase,
} from "../inventory/model.ts";

/** Record counts by `<suite label>, <boundary>` and parameter set. */
export type Coverage = Readonly<Record<string, Readonly<Record<ParameterSet, number>>>>;

interface Row {
  readonly suite: string;
  readonly set: ParameterSet;
  readonly expected: number;
  readonly executed: number;
}

/**
 * Compares the records whose complete expected answer was checked with the expected counts. A
 * problem names each record that was selected twice or not checked and each count that differs.
 */
export function compareCoverage(
  selected: readonly VectorCase[],
  checked: ReadonlySet<VectorCase>,
  expected: Coverage,
): { readonly rows: readonly Row[]; readonly problems: readonly string[] } {
  const executed: Record<string, Record<ParameterSet, number>> = {};
  for (const { location, boundary } of checked) {
    const suite = `${suiteLabel(location)}, ${boundary}`;
    (executed[suite] ??= perSet(0))[location.parameterSet] += 1;
  }
  const suites = [...new Set([...Object.keys(expected), ...Object.keys(executed)])];
  const rows = suites.flatMap((suite) =>
    PARAMETER_SETS.map((set) => ({
      suite,
      set,
      expected: expected[suite]?.[set] ?? 0,
      executed: executed[suite]?.[set] ?? 0,
    })),
  );
  const identities = selected.map(({ location }) => formatLocation(location));
  const problems = [
    ...identities
      .filter((identity, index) => identities.indexOf(identity) !== index)
      .map((identity) => `selected twice: ${identity}`),
    ...selected
      .filter((vector) => !checked.has(vector))
      .map(({ location }) => `not checked: ${formatLocation(location)}`),
    ...rows
      .filter((row) => row.expected !== row.executed)
      .map((row) => `${row.suite}, ${row.set}: expected ${row.expected}, executed ${row.executed}`),
  ];
  return { rows, problems };
}

/**
 * Declares one test per record, named by its full pinned identity, and a last one that reports and
 * requires the expected coverage. `check` throws on a wrong outcome and returns the boundary at
 * which it checked the complete expected answer.
 */
export function testVectors<Case extends VectorCase>(
  selected: readonly Case[],
  expected: Coverage,
  check: (vector: Case) => Boundary,
): void {
  const checked = new Set<VectorCase>();
  // The last test needs the results of the others.
  describe("pinned vectors", { shuffle: false }, () => {
    for (const vector of selected) {
      test(formatLocation(vector.location), () => {
        expect(check(vector)).toBe(vector.boundary);
        checked.add(vector);
      });
    }
    test("checks every applicable record once at its boundary", () => {
      const { rows, problems } = compareCoverage(selected, checked, expected);
      console.table(rows);
      expect(problems).toEqual([]);
    });
  });
}
