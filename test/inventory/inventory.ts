import { join, relative } from "node:path";
import { inventoryAcvpSuite } from "./acvp.ts";
import {
  type Boundary,
  type CaseLocation,
  type Inventory,
  PARAMETER_SETS,
  type ParameterSet,
  type ParsedFile,
} from "./model.ts";
import { readPinnedFiles } from "./pinned-files.ts";
import { inventoryWycheproofFile } from "./wycheproof.ts";

type PerSet = Readonly<Record<ParameterSet, number>>;

/** Record counts by suite and by boundary. They count fixture records, not executed tests. */
export interface InventoryCounts {
  readonly applicableBySuite: Readonly<Record<string, PerSet>>;
  readonly excludedBySuite: Readonly<Record<string, PerSet>>;
  readonly byBoundary: Readonly<Record<Boundary, PerSet>>;
}

const each = (count: number): PerSet => ({
  "ML-DSA-44": count,
  "ML-DSA-65": count,
  "ML-DSA-87": count,
});
const sets = (a: number, b: number, c: number): PerSet => ({
  "ML-DSA-44": a,
  "ML-DSA-65": b,
  "ML-DSA-87": c,
});

/** The applicable and excluded records of spec #21, Testing Decision 2, at the pinned commits. */
export const EXPECTED_COUNTS: InventoryCounts = {
  applicableBySuite: {
    "ACVP ML-DSA keyGen FIPS204": each(25),
    "ACVP ML-DSA sigGen FIPS204": each(90),
    "ACVP ML-DSA sigGen FIPS204-tr1": each(180),
    "ACVP ML-DSA sigVer FIPS204": each(45),
    "Wycheproof sign_seed testvectors_v1": sets(86, 105, 96),
    "Wycheproof verify testvectors_v1": sets(180, 210, 241),
  },
  excludedBySuite: {
    "ACVP ML-DSA sigGen FIPS204": each(30),
    "ACVP ML-DSA sigGen FIPS204-tr1": each(60),
    "ACVP ML-DSA sigVer FIPS204": each(15),
    "Wycheproof sign_noseed testvectors_v1": sets(73, 78, 69),
  },
  byBoundary: {
    public: sets(215, 245, 276),
    keygen: each(25),
    "private-deterministic-seed": sets(88, 98, 89),
    "private-expanded-key": each(60),
    "private-formatted-message": each(105),
    "private-mu": sets(113, 122, 122),
  },
};

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..");
const VECTORS = join(REPOSITORY_ROOT, "test", "vectors");

/**
 * Verifies, parses, joins and classifies every pinned vector, then checks the counts against
 * spec #21. Throws before any cryptographic test runs if a record is missing, duplicated,
 * unmatched, unexpected or in an unknown mode.
 */
export function loadPinnedInventory(): Inventory {
  const acvp = parsePinned("acvp");
  const directories = [
    ...new Set(acvp.map((file) => file.path.slice(0, file.path.lastIndexOf("/")))),
  ];
  const parts = directories.map((directory) => {
    const pick = (name: string) => acvp.find((file) => file.path === `${directory}/${name}`);
    const prompt = pick("prompt.json");
    const expected = pick("expectedResults.json");
    if (prompt === undefined || expected === undefined) {
      throw new Error(`${directory}: needs prompt.json and expectedResults.json`);
    }
    const projection = pick("internalProjection.json");
    return inventoryAcvpSuite(
      projection === undefined ? { prompt, expected } : { prompt, expected, projection },
    );
  });
  for (const file of parsePinned("wycheproof")) {
    parts.push(inventoryWycheproofFile(file));
  }
  const inventory: Inventory = {
    applicable: parts.flatMap((part) => part.applicable),
    excluded: parts.flatMap((part) => part.excluded),
  };
  checkInventoryCounts(countInventory(inventory), EXPECTED_COUNTS);
  return inventory;
}

function parsePinned(source: string): ParsedFile[] {
  const directory = join(VECTORS, source);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return readPinnedFiles(directory)
    .files.filter((file) => file.path.endsWith(".json"))
    .map((file) => {
      const path = relative(REPOSITORY_ROOT, join(directory, file.path)).replaceAll("\\", "/");
      return { path, json: JSON.parse(decoder.decode(file.bytes)) };
    });
}

export function suiteLabel(location: CaseLocation): string {
  return `${location.source} ${location.suite} ${location.revision}`;
}

export function countInventory(inventory: Inventory): InventoryCounts {
  const zero = (): Record<ParameterSet, number> => ({
    "ML-DSA-44": 0,
    "ML-DSA-65": 0,
    "ML-DSA-87": 0,
  });
  const applicableBySuite: Record<string, Record<ParameterSet, number>> = {};
  const excludedBySuite: Record<string, Record<ParameterSet, number>> = {};
  const byBoundary: Record<Boundary, Record<ParameterSet, number>> = {
    public: zero(),
    keygen: zero(),
    "private-deterministic-seed": zero(),
    "private-expanded-key": zero(),
    "private-formatted-message": zero(),
    "private-mu": zero(),
  };
  for (const { location, boundary } of inventory.applicable) {
    (applicableBySuite[suiteLabel(location)] ??= zero())[location.parameterSet] += 1;
    byBoundary[boundary][location.parameterSet] += 1;
  }
  for (const { location } of inventory.excluded) {
    (excludedBySuite[suiteLabel(location)] ??= zero())[location.parameterSet] += 1;
  }
  return { applicableBySuite, excludedBySuite, byBoundary };
}

/** Throws with one line per suite, boundary and set whose count differs from `expected`. */
export function checkInventoryCounts(actual: InventoryCounts, expected: InventoryCounts): void {
  const differences: string[] = [];
  const compare = (
    label: string,
    found: Readonly<Record<string, PerSet>>,
    wanted: Readonly<Record<string, PerSet>>,
  ) => {
    for (const key of [...new Set([...Object.keys(wanted), ...Object.keys(found)])].sort()) {
      for (const set of PARAMETER_SETS) {
        const want = wanted[key]?.[set] ?? 0;
        const have = found[key]?.[set] ?? 0;
        if (want !== have) {
          differences.push(`  ${label} ${key} ${set}: expected ${want}, found ${have}`);
        }
      }
    }
  };
  compare("applicable", actual.applicableBySuite, expected.applicableBySuite);
  compare("excluded", actual.excludedBySuite, expected.excludedBySuite);
  compare("boundary", actual.byBoundary, expected.byBoundary);
  if (differences.length > 0) {
    throw new Error(["inventory counts differ from spec #21:", ...differences].join("\n"));
  }
}

/** Formats the counts as plain-text tables by suite and by boundary. */
export function formatInventoryReport(counts: InventoryCounts): string {
  const table = (title: string, rows: Readonly<Record<string, PerSet>>, totalLabel?: string) => {
    const line = (label: string, values: readonly (string | number)[]) =>
      [label.padEnd(40), ...values.map((value) => String(value).padStart(9))].join(" ");
    const cells = (row: PerSet) => {
      const values = PARAMETER_SETS.map((set) => row[set]);
      return [...values, values.reduce((sum, value) => sum + value, 0)];
    };
    const total = { ...each(0) };
    for (const row of Object.values(rows)) {
      for (const set of PARAMETER_SETS) {
        total[set] += row[set];
      }
    }
    return [
      line(title, [...PARAMETER_SETS, "Total"]),
      ...Object.entries(rows).map(([label, row]) => line(label, cells(row))),
      ...(totalLabel === undefined ? [] : [line(totalLabel, cells(total))]),
    ];
  };
  const sorted = (rows: Readonly<Record<string, PerSet>>) =>
    Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a.localeCompare(b)));

  return [
    "Pinned conformance vector inventory",
    "Fixture records classified for the conformance tests. These counts are not execution results.",
    "",
    ...table("Applicable by suite", sorted(counts.applicableBySuite), "Applicable total"),
    "",
    ...table("Excluded by suite", sorted(counts.excludedBySuite), "Excluded total"),
    "",
    ...table("Applicable by boundary", counts.byBoundary),
  ].join("\n");
}
