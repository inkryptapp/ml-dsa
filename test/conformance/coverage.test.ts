import { describe, expect, test } from "vitest";

import { perSet } from "../inventory/inventory.ts";
import type { VectorCase } from "../inventory/model.ts";
import { compareCoverage } from "./coverage.ts";

function record(caseId: number): VectorCase {
  return {
    kind: "wycheproof-verify",
    boundary: "public",
    location: {
      source: "Wycheproof",
      file: "verify.json",
      suite: "verify",
      revision: "testvectors_v1",
      parameterSet: "ML-DSA-65",
      group: "testGroups[0]",
      caseId,
    },
    comment: "",
    flags: [],
    result: "valid",
    msg: new Uint8Array(),
    ctx: undefined,
    sig: new Uint8Array(),
    publicKey: new Uint8Array(),
  };
}

const SUITE = "Wycheproof verify testvectors_v1, public";
const first = record(1);
const second = record(2);

describe("compareCoverage", () => {
  test("reports expected and executed counts by suite, boundary and set", () => {
    const { rows, problems } = compareCoverage([first, second], new Set([first, second]), {
      [SUITE]: perSet(0, 2, 0),
    });

    expect(problems).toEqual([]);
    expect(rows).toEqual([
      { suite: SUITE, set: "ML-DSA-44", expected: 0, executed: 0 },
      { suite: SUITE, set: "ML-DSA-65", expected: 2, executed: 2 },
      { suite: SUITE, set: "ML-DSA-87", expected: 0, executed: 0 },
    ]);
  });

  test("names a selected record that was not checked and the count it lowers", () => {
    const { problems } = compareCoverage([first, second], new Set([first]), {
      [SUITE]: perSet(0, 2, 0),
    });

    expect(problems).toEqual([
      "not checked: verify.json, Wycheproof verify testvectors_v1, ML-DSA-65, testGroups[0], tcId 2",
      `${SUITE}, ML-DSA-65: expected 2, executed 1`,
    ]);
  });

  test("names a record selected twice, which could hide a missing one", () => {
    const copy = record(1);
    const { problems } = compareCoverage([first, copy], new Set([first, copy]), {
      [SUITE]: perSet(0, 2, 0),
    });

    expect(problems).toEqual([
      "selected twice: verify.json, Wycheproof verify testvectors_v1, ML-DSA-65, testGroups[0], tcId 1",
    ]);
  });

  test("reports records of an unexpected suite or boundary", () => {
    const { problems } = compareCoverage([first], new Set([first]), {});

    expect(problems).toEqual([`${SUITE}, ML-DSA-65: expected 0, executed 1`]);
  });
});
