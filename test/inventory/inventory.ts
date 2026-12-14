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

type SetCounts = Readonly<Record<ParameterSet, number>>;

/** Record counts by suite and by boundary. They count fixture records, not executed tests. */
export interface InventoryCounts {
  readonly applicableBySuite: Readonly<Record<string, SetCounts>>;
  readonly excludedBySuite: Readonly<Record<string, SetCounts>>;
  readonly byBoundary: Readonly<Record<Boundary, SetCounts>>;
}

/** A new count per parameter set: one value for all three sets, or one each for 44, 65, 87. */
export function perSet(ml44: number, ml65 = ml44, ml87 = ml44): Record<ParameterSet, number> {
  return { "ML-DSA-44": ml44, "ML-DSA-65": ml65, "ML-DSA-87": ml87 };
}

/** The applicable and excluded records of spec #21, Testing Decision 2, at the pinned commits. */
export const EXPECTED_COUNTS: InventoryCounts = {
  applicableBySuite: {
    "ACVP ML-DSA keyGen FIPS204": perSet(25),
    "ACVP ML-DSA sigGen FIPS204": perSet(90),
    "ACVP ML-DSA sigGen FIPS204-tr1": perSet(180),
    "ACVP ML-DSA sigVer FIPS204": perSet(45),
    "Wycheproof sign_seed testvectors_v1": perSet(86, 105, 96),
    "Wycheproof verify testvectors_v1": perSet(180, 210, 241),
  },
  excludedBySuite: {
    "ACVP ML-DSA sigGen FIPS204": perSet(30),
    "ACVP ML-DSA sigGen FIPS204-tr1": perSet(60),
    "ACVP ML-DSA sigVer FIPS204": perSet(15),
    "Wycheproof sign_noseed testvectors_v1": perSet(73, 78, 69),
  },
  byBoundary: {
    public: perSet(215, 245, 276),
    keygen: perSet(25),
    "private-deterministic-seed": perSet(88, 98, 89),
    "private-expanded-key": perSet(60),
    "private-formatted-message": perSet(105),
    "private-mu": perSet(113, 122, 122),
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
  const applicableBySuite: Record<string, Record<ParameterSet, number>> = {};
  const excludedBySuite: Record<string, Record<ParameterSet, number>> = {};
  const byBoundary: Record<Boundary, Record<ParameterSet, number>> = {
    public: perSet(0),
    keygen: perSet(0),
    "private-deterministic-seed": perSet(0),
    "private-expanded-key": perSet(0),
    "private-formatted-message": perSet(0),
    "private-mu": perSet(0),
  };
  for (const { location, boundary } of inventory.applicable) {
    (applicableBySuite[suiteLabel(location)] ??= perSet(0))[location.parameterSet] += 1;
    byBoundary[boundary][location.parameterSet] += 1;
  }
  for (const { location } of inventory.excluded) {
    (excludedBySuite[suiteLabel(location)] ??= perSet(0))[location.parameterSet] += 1;
  }
  return { applicableBySuite, excludedBySuite, byBoundary };
}

/** Throws with one line per suite, boundary and set whose count differs from `expected`. */
export function checkInventoryCounts(actual: InventoryCounts, expected: InventoryCounts): void {
  const differences: string[] = [];
  const compare = (
    label: string,
    found: Readonly<Record<string, SetCounts>>,
    wanted: Readonly<Record<string, SetCounts>>,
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
  const table = (title: string, rows: Readonly<Record<string, SetCounts>>, totalLabel?: string) => {
    const line = (label: string, values: readonly (string | number)[]) =>
      [label.padEnd(40), ...values.map((value) => String(value).padStart(9))].join(" ");
    const cells = (row: SetCounts) => {
      const values = PARAMETER_SETS.map((set) => row[set]);
      return [...values, values.reduce((sum, value) => sum + value, 0)];
    };
    const total = perSet(0);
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
  const sorted = (rows: Readonly<Record<string, SetCounts>>) =>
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
