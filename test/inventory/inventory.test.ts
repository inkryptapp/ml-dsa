import { describe, expect, test } from "vitest";
import {
  checkInventoryCounts,
  countInventory,
  formatInventoryReport,
  type InventoryCounts,
  loadPinnedInventory,
  perSet,
} from "./inventory.ts";
import type { CaseLocation, Inventory } from "./model.ts";

describe("pinned inventory", () => {
  const inventory = loadPinnedInventory();
  const counts = countInventory(inventory);
  const sum = (bySet: Record<string, number> | undefined) =>
    Object.values(bySet ?? {}).reduce((total, count) => total + count, 0);

  test("accounts for 606 / 655 / 677 applicable records, 1,938 in all", () => {
    const bySet = perSet(0);
    for (const record of inventory.applicable) {
      bySet[record.location.parameterSet] += 1;
    }

    expect(bySet).toEqual(perSet(606, 655, 677));
    expect(inventory.applicable).toHaveLength(1938);
  });

  test("splits the records across the six boundaries of spec #21", () => {
    expect(counts.byBoundary).toEqual({
      public: perSet(215, 245, 276),
      keygen: perSet(25),
      "private-deterministic-seed": perSet(88, 98, 89),
      "private-expanded-key": perSet(60),
      "private-formatted-message": perSet(105),
      "private-mu": perSet(113, 122, 122),
    });
    expect(Object.values(counts.byBoundary).map(sum)).toEqual([736, 75, 275, 180, 315, 357]);
  });

  test("keeps 1,020 of the 1,335 ACVP records and excludes only the 315 HashML-DSA cases", () => {
    expect(counts.applicableBySuite["ACVP ML-DSA keyGen FIPS204"]).toEqual(perSet(25));
    expect(counts.applicableBySuite["ACVP ML-DSA sigGen FIPS204"]).toEqual(perSet(90));
    expect(counts.applicableBySuite["ACVP ML-DSA sigGen FIPS204-tr1"]).toEqual(perSet(180));
    expect(counts.applicableBySuite["ACVP ML-DSA sigVer FIPS204"]).toEqual(perSet(45));
    const acvp = inventory.excluded.filter((c) => c.location.source === "ACVP");
    expect(acvp).toHaveLength(315);
    expect(new Set(acvp.map((c) => c.reason))).toEqual(new Set(["hashml-dsa"]));
    const acvpApplicable = inventory.applicable.filter((c) => c.location.source === "ACVP");
    expect(acvpApplicable.length + acvp.length).toBe(1335);
  });

  test("splits each applicable ACVP cell into 15 deterministic and 15 randomized signings or 3 passing and 12 failing verifications", () => {
    const cells: Record<string, number> = {};
    for (const record of inventory.applicable) {
      if (record.kind !== "acvp-siggen" && record.kind !== "acvp-sigver") {
        continue;
      }
      const { revision, parameterSet } = record.location;
      const { input } = record;
      const mode =
        input.signatureInterface === "external"
          ? "external pure"
          : `internal externalMu=${input.externalMu}`;
      const outcome =
        record.kind === "acvp-siggen"
          ? `${record.key.format} deterministic=${record.deterministic}`
          : `testPassed=${record.testPassed}`;
      const key = `${record.kind} ${revision} ${parameterSet} ${mode} ${outcome}`;
      cells[key] = (cells[key] ?? 0) + 1;
    }
    // The applicable cells of spec #21: sigGen FIPS204 signs with `sk`, FIPS204-tr1 with a seed
    // or `sk`; sigVer has one cell per interface. Each cell covers all three sets.
    const expected: Record<string, number> = {};
    const modes = ["external pure", "internal externalMu=false", "internal externalMu=true"];
    for (const set of ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"]) {
      for (const mode of modes) {
        for (const deterministic of [true, false]) {
          for (const [revision, key] of [
            ["FIPS204", "expanded"],
            ["FIPS204-tr1", "seed"],
            ["FIPS204-tr1", "expanded"],
          ]) {
            expected[
              `acvp-siggen ${revision} ${set} ${mode} ${key} deterministic=${deterministic}`
            ] = 15;
          }
        }
        expected[`acvp-sigver FIPS204 ${set} ${mode} testPassed=true`] = 3;
        expected[`acvp-sigver FIPS204 ${set} ${mode} testPassed=false`] = 12;
      }
    }

    expect(cells).toEqual(expected);
  });

  test("keeps 287 sign_seed and 631 verify cases and excludes only the 220 sign_noseed cases", () => {
    expect(counts.applicableBySuite["Wycheproof sign_seed testvectors_v1"]).toEqual(
      perSet(86, 105, 96),
    );
    expect(sum(counts.applicableBySuite["Wycheproof verify testvectors_v1"])).toBe(631);
    const verifyResults: Record<string, number> = {};
    for (const record of inventory.applicable) {
      if (record.kind === "wycheproof-verify") {
        const key = `${record.location.parameterSet} ${record.result}`;
        verifyResults[key] = (verifyResults[key] ?? 0) + 1;
      }
    }
    expect(verifyResults).toEqual({
      "ML-DSA-44 valid": 77,
      "ML-DSA-44 invalid": 103,
      "ML-DSA-65 valid": 79,
      "ML-DSA-65 invalid": 131,
      "ML-DSA-87 valid": 71,
      "ML-DSA-87 invalid": 170,
    });
    const wycheproof = inventory.excluded.filter((c) => c.location.source === "Wycheproof");
    expect(wycheproof).toHaveLength(220);
    expect(new Set(wycheproof.map((c) => `${c.location.suite} ${c.reason}`))).toEqual(
      new Set(["sign_noseed private-key-import"]),
    );
  });

  test("routes the Wycheproof cases that spec #21 names by ID", () => {
    const find = (set: string, suite: string, caseId: number) =>
      inventory.applicable.find(
        (c) =>
          c.location.parameterSet === set &&
          c.location.suite === suite &&
          c.location.caseId === caseId,
      );

    for (const [set, rndId] of [
      ["ML-DSA-44", 90],
      ["ML-DSA-65", 109],
      ["ML-DSA-87", 100],
    ] as const) {
      expect(find(set, "sign_seed", rndId)).toMatchObject({ boundary: "public", result: "valid" });
      expect(find(set, "sign_seed", 5)).toMatchObject({ boundary: "public", result: "invalid" });
      const longContext = find(set, "sign_seed", 5);
      expect(longContext?.kind === "wycheproof-sign-seed" && longContext.ctx?.length).toBe(256);
    }
    expect(find("ML-DSA-87", "verify", 240)).toMatchObject({
      result: "valid",
      flags: ["MissingReduction"],
    });
    expect(find("ML-DSA-87", "verify", 241)).toMatchObject({
      result: "invalid",
      flags: ["MissingReduction"],
    });
  });

  test("reports counts by suite, set and boundary as fixture counts, not execution results", () => {
    const report = formatInventoryReport(counts);

    expect(report).toMatch(/not execution results/);
    expect(report).toMatch(/Wycheproof verify testvectors_v1 +180 +210 +241 +631/);
    expect(report).toMatch(/Applicable total +606 +655 +677 +1938/);
    expect(report).toMatch(/Wycheproof sign_noseed testvectors_v1 +73 +78 +69 +220/);
    expect(report).toMatch(/Excluded total +178 +183 +174 +535/);
    expect(report).toMatch(/private-mu +113 +122 +122 +357/);
    console.info(report);
  });
});

describe("count check", () => {
  const location = (parameterSet: CaseLocation["parameterSet"], caseId: number): CaseLocation => ({
    source: "Wycheproof",
    file: "v.json",
    suite: "verify",
    revision: "testvectors_v1",
    parameterSet,
    group: "testGroups[0]",
    caseId,
  });
  const record = (parameterSet: CaseLocation["parameterSet"], caseId: number) => ({
    kind: "wycheproof-verify" as const,
    boundary: "public" as const,
    location: location(parameterSet, caseId),
    comment: "",
    flags: [],
    result: "valid" as const,
    msg: new Uint8Array(),
    ctx: undefined,
    sig: new Uint8Array(),
    publicKey: new Uint8Array(),
  });
  const expected: InventoryCounts = {
    applicableBySuite: {
      "Wycheproof verify testvectors_v1": perSet(2, 0, 0),
    },
    excludedBySuite: {},
    byBoundary: {
      public: perSet(2, 0, 0),
      keygen: perSet(0),
      "private-deterministic-seed": perSet(0),
      "private-expanded-key": perSet(0),
      "private-formatted-message": perSet(0),
      "private-mu": perSet(0),
    },
  };

  test("accepts counts that match", () => {
    const inventory: Inventory = {
      applicable: [record("ML-DSA-44", 1), record("ML-DSA-44", 2)],
      excluded: [],
    };

    expect(() => checkInventoryCounts(countInventory(inventory), expected)).not.toThrow();
  });

  test("names every suite, boundary and set with a missing or unexpected record", () => {
    const inventory: Inventory = {
      applicable: [record("ML-DSA-44", 1), record("ML-DSA-87", 2)],
      excluded: [
        {
          location: { ...location("ML-DSA-65", 3), suite: "sign_noseed" },
          reason: "private-key-import",
        },
      ],
    };

    expect(() => checkInventoryCounts(countInventory(inventory), expected)).toThrow(
      [
        "inventory counts differ from spec #21:",
        "  applicable Wycheproof verify testvectors_v1 ML-DSA-44: expected 2, found 1",
        "  applicable Wycheproof verify testvectors_v1 ML-DSA-87: expected 0, found 1",
        "  excluded Wycheproof sign_noseed testvectors_v1 ML-DSA-65: expected 0, found 1",
        "  boundary public ML-DSA-44: expected 2, found 1",
        "  boundary public ML-DSA-87: expected 0, found 1",
      ].join("\n"),
    );
  });
});
