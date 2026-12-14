import { describe, expect, test } from "vitest";
import { inventoryAcvpSuite } from "./acvp.ts";

type Json = Record<string, unknown>;

interface GroupSpec {
  /** Group fields as they appear in prompt.json. */
  readonly prompt: Json;
  /** Extra group fields that only internalProjection.json carries. */
  readonly projection?: Json;
  readonly tests: readonly { prompt: Json; expected: Json; projection?: Json }[];
}

const DIR = "test/vectors/acvp";

/** Builds the prompt, expected-result and projection files of one synthetic ACVP suite. */
function suite(mode: string, revision: string, groups: readonly GroupSpec[], header: Json = {}) {
  const top = { vsId: 42, algorithm: "ML-DSA", mode, revision, isSample: false, ...header };
  const file = (
    name: string,
    pick: (spec: GroupSpec, index: number) => { group: Json; tests: Json[] },
  ) => ({
    path: `${DIR}/ML-DSA-${mode}-${revision}/${name}`,
    json: JSON.parse(
      JSON.stringify({
        ...top,
        testGroups: groups.map((spec, index) => {
          const { group, tests } = pick(spec, index);
          return { tgId: index + 1, ...group, tests };
        }),
      }),
    ),
  });
  return {
    prompt: file("prompt.json", (spec) => ({
      group: spec.prompt,
      tests: spec.tests.map((t) => t.prompt),
    })),
    expected: file("expectedResults.json", (spec) => ({
      group: {},
      tests: spec.tests.map((t) => ({ tcId: t.prompt["tcId"], ...t.expected })),
    })),
    projection: file("internalProjection.json", (spec) => ({
      group: { ...spec.prompt, ...spec.projection },
      tests: spec.tests.map((t) => ({ ...t.prompt, ...t.expected, ...t.projection })),
    })),
  };
}

const SIG = { signature: "5151" };
const PK = { pk: "0b0c" };

function tr1Group(group: Json, test: Json, tcId = 1, projection: Json = PK): GroupSpec {
  return {
    prompt: { testType: "AFT", parameterSet: "ML-DSA-65", ...group },
    tests: [{ prompt: { tcId, ...test }, expected: SIG, projection }],
  };
}

const PURE = { signatureInterface: "external", preHash: "pure" };
const PURE_INPUT = { message: "01", context: "" };
const RND = { rnd: "77".repeat(32) };

describe("keyGen", () => {
  test("joins the seed with its expected keys", () => {
    const files = suite("keyGen", "FIPS204", [
      {
        prompt: { testType: "AFT", parameterSet: "ML-DSA-44" },
        tests: [{ prompt: { tcId: 3, seed: "aa" }, expected: { pk: "0b", sk: "0c" } }],
      },
    ]);

    const { applicable, excluded } = inventoryAcvpSuite({
      prompt: files.prompt,
      expected: files.expected,
    });

    expect(excluded).toEqual([]);
    expect(applicable).toEqual([
      {
        kind: "acvp-keygen",
        boundary: "keygen",
        location: {
          source: "ACVP",
          file: `${DIR}/ML-DSA-keyGen-FIPS204/prompt.json`,
          suite: "ML-DSA keyGen",
          revision: "FIPS204",
          parameterSet: "ML-DSA-44",
          group: "tgId 1",
          caseId: 3,
        },
        seed: new Uint8Array([0xaa]),
        publicKey: new Uint8Array([0x0b]),
        secretKey: new Uint8Array([0x0c]),
      },
    ]);
  });
});

describe("sigGen FIPS204-tr1", () => {
  test.each([
    [
      "deterministic pure signing from a seed",
      { keyFormat: "seed", deterministic: true, ...PURE },
      { seed: "aa", ...PURE_INPUT },
      "private-deterministic-seed",
    ],
    [
      "randomized pure signing from a seed",
      { keyFormat: "seed", deterministic: false, ...PURE },
      { seed: "aa", ...PURE_INPUT, ...RND },
      "public",
    ],
    [
      "deterministic pure signing from an expanded key",
      { keyFormat: "expanded", deterministic: true, ...PURE },
      { sk: "bb", ...PURE_INPUT },
      "private-expanded-key",
    ],
    [
      "randomized pure signing from an expanded key",
      { keyFormat: "expanded", deterministic: false, ...PURE },
      { sk: "bb", ...PURE_INPUT, ...RND },
      "private-expanded-key",
    ],
    [
      "internal signing with M′",
      { keyFormat: "seed", deterministic: true, signatureInterface: "internal", externalMu: false },
      { seed: "aa", message: "01" },
      "private-formatted-message",
    ],
    [
      "internal signing with μ",
      {
        keyFormat: "expanded",
        deterministic: false,
        signatureInterface: "internal",
        externalMu: true,
      },
      { sk: "bb", mu: "cc", ...RND },
      "private-mu",
    ],
  ])("routes %s", (_name, group, test, boundary) => {
    const files = suite("sigGen", "FIPS204-tr1", [tr1Group(group, test)]);

    const { applicable } = inventoryAcvpSuite(files);

    expect(applicable.map((c) => c.boundary)).toEqual([boundary]);
  });

  test("excludes only external preHash cases as HashML-DSA", () => {
    const files = suite("sigGen", "FIPS204-tr1", [
      tr1Group(
        {
          keyFormat: "seed",
          deterministic: true,
          signatureInterface: "external",
          preHash: "preHash",
        },
        { seed: "aa", ...PURE_INPUT, hashAlg: "SHA2-256" },
        8,
      ),
    ]);

    const { applicable, excluded } = inventoryAcvpSuite(files);

    expect(applicable).toEqual([]);
    expect(excluded).toEqual([
      {
        reason: "hashml-dsa",
        location: expect.objectContaining({
          suite: "ML-DSA sigGen",
          revision: "FIPS204-tr1",
          group: "tgId 1",
          caseId: 8,
        }),
      },
    ]);
  });

  test("retains the prompt's group flags and inputs and takes only the public key from the projection", () => {
    const files = suite("sigGen", "FIPS204-tr1", [
      {
        prompt: {
          testType: "AFT",
          parameterSet: "ML-DSA-87",
          keyFormat: "seed",
          deterministic: false,
          ...PURE,
        },
        projection: { externalMu: false, cornerCase: "none" },
        tests: [
          {
            prompt: { tcId: 5, seed: "aa", message: "0102", context: "03", ...RND },
            expected: SIG,
            projection: { ...PK, sk: "bb", deferred: false, hashAlg: "none" },
          },
        ],
      },
    ]);

    const [record] = inventoryAcvpSuite(files).applicable;

    expect(record).toMatchObject({
      kind: "acvp-siggen",
      keyFormat: "seed",
      deterministic: false,
      key: { format: "seed", seed: new Uint8Array([0xaa]) },
      input: {
        signatureInterface: "external",
        preHash: "pure",
        message: new Uint8Array([1, 2]),
        context: new Uint8Array([3]),
      },
      rnd: new Uint8Array(32).fill(0x77),
      signature: new Uint8Array([0x51, 0x51]),
      publicKey: new Uint8Array([0x0b, 0x0c]),
    });
    expect(record?.location.parameterSet).toBe("ML-DSA-87");
  });
});

describe("sigGen FIPS204", () => {
  test("uses the supplied expanded key when the group has no keyFormat", () => {
    const files = suite("sigGen", "FIPS204", [
      tr1Group({ deterministic: true, ...PURE }, { sk: "bb", ...PURE_INPUT }),
    ]);

    const [record] = inventoryAcvpSuite(files).applicable;

    expect(record).toMatchObject({
      boundary: "private-expanded-key",
      keyFormat: undefined,
      key: { format: "expanded", secretKey: new Uint8Array([0xbb]) },
      rnd: undefined,
    });
  });
});

describe("sigVer", () => {
  test("keeps the expected testPassed and routes pure verification publicly", () => {
    const files = suite("sigVer", "FIPS204", [
      {
        prompt: { testType: "AFT", parameterSet: "ML-DSA-44", ...PURE },
        tests: [
          { prompt: { tcId: 1, ...PK, ...PURE_INPUT, ...SIG }, expected: { testPassed: true } },
          { prompt: { tcId: 2, ...PK, ...PURE_INPUT, ...SIG }, expected: { testPassed: false } },
        ],
      },
      {
        prompt: {
          testType: "AFT",
          parameterSet: "ML-DSA-44",
          signatureInterface: "internal",
          externalMu: true,
        },
        tests: [{ prompt: { tcId: 3, ...PK, mu: "cc", ...SIG }, expected: { testPassed: false } }],
      },
      {
        prompt: {
          testType: "AFT",
          parameterSet: "ML-DSA-44",
          signatureInterface: "external",
          preHash: "preHash",
        },
        tests: [
          {
            prompt: { tcId: 4, ...PK, ...PURE_INPUT, hashAlg: "SHA2-256", ...SIG },
            expected: { testPassed: true },
          },
        ],
      },
    ]);

    const { applicable, excluded } = inventoryAcvpSuite({
      prompt: files.prompt,
      expected: files.expected,
    });

    expect(
      applicable.map((c) => [
        c.location.caseId,
        c.boundary,
        c.kind === "acvp-sigver" && c.testPassed,
      ]),
    ).toEqual([
      [1, "public", true],
      [2, "public", false],
      [3, "private-mu", false],
    ]);
    expect(excluded.map((c) => [c.location.caseId, c.reason])).toEqual([[4, "hashml-dsa"]]);
  });
});

describe("failures name the pinned file, suite, revision, set, group and case", () => {
  const promptWhere = `${DIR}/ML-DSA-sigGen-FIPS204-tr1/prompt.json, ACVP ML-DSA sigGen FIPS204-tr1, ML-DSA-65, tgId 1, tcId 1`;
  const pureSeed = () =>
    tr1Group({ keyFormat: "seed", deterministic: true, ...PURE }, { seed: "aa", ...PURE_INPUT });

  test("a prompt without an expected result", () => {
    const files = suite("sigGen", "FIPS204-tr1", [pureSeed()]);
    const expected = { ...files.expected, json: { ...files.expected.json, testGroups: [] } };

    expect(() => inventoryAcvpSuite({ ...files, expected })).toThrow(
      `${promptWhere}: no matching record in expectedResults.json`,
    );
  });

  test("an expected result without a prompt", () => {
    const files = suite("sigGen", "FIPS204-tr1", [pureSeed()]);
    const extra = suite("sigGen", "FIPS204-tr1", [pureSeed(), pureSeed()]);

    expect(() => inventoryAcvpSuite({ ...files, expected: extra.expected })).toThrow(
      `${DIR}/ML-DSA-sigGen-FIPS204-tr1/expectedResults.json, ACVP ML-DSA sigGen FIPS204-tr1, tgId 2, tcId 1: no matching record in prompt.json`,
    );
  });

  test("files that differ in revision or vsId do not join", () => {
    const files = suite("sigGen", "FIPS204-tr1", [pureSeed()]);
    const other = suite("sigGen", "FIPS204-tr1", [pureSeed()], { vsId: 43 });

    expect(() => inventoryAcvpSuite({ ...files, expected: other.expected })).toThrow(
      /no matching record in expectedResults\.json/,
    );
  });

  test("a duplicate expected result names the prompt's parameter set", () => {
    const files = suite("sigGen", "FIPS204-tr1", [pureSeed()]);
    const twice = suite("sigGen", "FIPS204-tr1", [
      { ...pureSeed(), tests: [...pureSeed().tests, ...pureSeed().tests] },
    ]);

    expect(() => inventoryAcvpSuite({ ...files, expected: twice.expected })).toThrow(
      `${DIR}/ML-DSA-sigGen-FIPS204-tr1/expectedResults.json, ACVP ML-DSA sigGen FIPS204-tr1, ML-DSA-65, tgId 1, tcId 1: duplicate record`,
    );
  });

  test("a duplicate tcId", () => {
    const files = suite("sigGen", "FIPS204-tr1", [
      { ...pureSeed(), tests: [...pureSeed().tests, ...pureSeed().tests] },
    ]);

    expect(() => inventoryAcvpSuite(files)).toThrow(`${promptWhere}: duplicate record`);
  });

  test("a projection that disagrees with the prompt", () => {
    const files = suite("sigGen", "FIPS204-tr1", [
      tr1Group(
        { keyFormat: "seed", deterministic: true, ...PURE },
        { seed: "aa", ...PURE_INPUT },
        1,
        { ...PK, message: "02" },
      ),
    ]);

    expect(() => inventoryAcvpSuite(files)).toThrow(
      `${DIR}/ML-DSA-sigGen-FIPS204-tr1/internalProjection.json, ACVP ML-DSA sigGen FIPS204-tr1, ML-DSA-65, tgId 1, tcId 1: field "message" disagrees with prompt.json`,
    );
  });

  test("a malformed expected result names the prompt's parameter set", () => {
    const files = suite("sigVer", "FIPS204", [
      {
        prompt: { testType: "AFT", parameterSet: "ML-DSA-87", ...PURE },
        tests: [
          { prompt: { tcId: 1, ...PK, ...PURE_INPUT, ...SIG }, expected: { testPassed: "yes" } },
        ],
      },
    ]);

    expect(() => inventoryAcvpSuite({ prompt: files.prompt, expected: files.expected })).toThrow(
      `${DIR}/ML-DSA-sigVer-FIPS204/expectedResults.json, ACVP ML-DSA sigVer FIPS204, ML-DSA-87, tgId 1, tcId 1: test field "testPassed" must be a boolean`,
    );
  });

  test("an expected result takes its set from the matching prompt case when tgIds repeat", () => {
    const group = (parameterSet: string, tcId: number) => ({
      prompt: { testType: "AFT", parameterSet, ...PURE },
      tests: [
        {
          prompt: { tcId, ...PK, ...PURE_INPUT, ...SIG },
          expected: { testPassed: tcId === 2 ? "yes" : true },
        },
      ],
    });
    const files = suite("sigVer", "FIPS204", [group("ML-DSA-44", 2), group("ML-DSA-87", 3)]);
    // Give both groups the same tgId in every file.
    for (const file of [files.prompt, files.expected]) {
      for (const g of file.json.testGroups) {
        g.tgId = 1;
      }
    }

    expect(() => inventoryAcvpSuite({ prompt: files.prompt, expected: files.expected })).toThrow(
      `${DIR}/ML-DSA-sigVer-FIPS204/expectedResults.json, ACVP ML-DSA sigVer FIPS204, ML-DSA-44, tgId 1, tcId 2: test field "testPassed" must be a boolean`,
    );
  });

  test("a sigGen suite without its projection", () => {
    const files = suite("sigGen", "FIPS204-tr1", [pureSeed()]);

    expect(() => inventoryAcvpSuite({ prompt: files.prompt, expected: files.expected })).toThrow(
      /sigGen needs internalProjection\.json/,
    );
  });

  test.each([
    ["signatureInterface", { signatureInterface: "hybrid" }, /unknown signatureInterface "hybrid"/],
    ["preHash", { preHash: "prehash" }, /unknown preHash "prehash"/],
    ["keyFormat", { keyFormat: "pkcs8" }, /unknown keyFormat "pkcs8"/],
    ["testType", { testType: "VAL" }, /unknown testType "VAL"/],
    ["parameterSet", { parameterSet: "ML-DSA-128" }, /unknown parameterSet "ML-DSA-128"/],
  ])("an unknown %s", (_name, group, message) => {
    const files = suite("sigGen", "FIPS204-tr1", [
      { ...pureSeed(), prompt: { ...pureSeed().prompt, ...group } },
    ]);

    expect(() => inventoryAcvpSuite(files)).toThrow(message);
  });

  test("an unknown mode or revision", () => {
    const mode = suite("sigGenX", "FIPS204-tr1", [pureSeed()]);
    const revision = suite("sigGen", "FIPS205", [pureSeed()]);

    expect(() => inventoryAcvpSuite(mode)).toThrow(/unknown mode "sigGenX"/);
    expect(() => inventoryAcvpSuite(revision)).toThrow(/unknown revision "FIPS205"/);
  });

  test.each([
    ["a missing input field", { seed: "aa", message: "01" }, /missing field "context"/],
    [
      "randomness in a deterministic group",
      { seed: "aa", ...PURE_INPUT, ...RND },
      /unexpected field "rnd"/,
    ],
    ["the wrong key format", { sk: "aa", ...PURE_INPUT }, /missing field "seed"/],
  ])("an unexpected record: %s", (_name, test, message) => {
    const files = suite("sigGen", "FIPS204-tr1", [
      tr1Group({ keyFormat: "seed", deterministic: true, ...PURE }, test),
    ]);

    expect(() => inventoryAcvpSuite(files)).toThrow(`${promptWhere}: `);
    expect(() => inventoryAcvpSuite(files)).toThrow(message);
  });
});

describe("repeated data", () => {
  test("identical records under distinct IDs are both kept", () => {
    const first = tr1Group(
      { keyFormat: "seed", deterministic: true, ...PURE },
      { seed: "aa", ...PURE_INPUT },
      1,
    );
    const second = tr1Group(
      { keyFormat: "seed", deterministic: true, ...PURE },
      { seed: "aa", ...PURE_INPUT },
      2,
    );
    const files = suite("sigGen", "FIPS204-tr1", [
      { ...first, tests: [...first.tests, ...second.tests] },
    ]);

    expect(inventoryAcvpSuite(files).applicable.map((c) => c.location.caseId)).toEqual([1, 2]);
  });
});
