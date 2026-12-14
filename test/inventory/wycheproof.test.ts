import { describe, expect, test } from "vitest";
import { inventoryWycheproofFile } from "./wycheproof.ts";

const FILE = "test/vectors/wycheproof/mldsa_44_sign_seed_test.json";

type Test = Record<string, unknown>;

/** Builds a sign_seed file and round-trips it through JSON, which drops `undefined` fields. */
function signSeedFile(tests: Test[], overrides: { file?: Test; group?: Test } = {}): unknown {
  return roundTrip({
    algorithm: "ML-DSA-44",
    schema: "mldsa_sign_seed_schema.json",
    numberOfTests: tests.length,
    header: [],
    notes: {},
    testGroups: [
      {
        type: "MlDsaSign",
        privateSeed: "2a".repeat(32),
        publicKey: "0b0c",
        source: { name: "synthetic", version: "0" },
        tests,
        ...overrides.group,
      },
    ],
    ...overrides.file,
  });
}

function roundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function signTest(tcId: number, fields: Test = {}): Test {
  return {
    tcId,
    comment: "",
    flags: ["ValidSignature"],
    msg: "48",
    mu: "aa".repeat(64),
    sig: "5151",
    result: "valid",
    ...fields,
  };
}

describe("sign_seed classification", () => {
  test("routes each valid and invalid signing case to the boundary that checks its answer", () => {
    const { applicable, excluded } = inventoryWycheproofFile({
      path: FILE,
      json: signSeedFile([
        signTest(1),
        signTest(2, { rnd: "77".repeat(32) }),
        signTest(3, { msg: undefined }),
        signTest(4, { ctx: "00".repeat(256), mu: undefined, sig: "", result: "invalid" }),
      ]),
    });

    expect(excluded).toEqual([]);
    expect(applicable.map((c) => [c.location.caseId, c.boundary])).toEqual([
      [1, "private-deterministic-seed"],
      [2, "public"],
      [3, "private-mu"],
      [4, "public"],
    ]);
  });

  test("keeps the case's file, suite, revision, set and group", () => {
    const [record] = inventoryWycheproofFile({
      path: FILE,
      json: signSeedFile([signTest(9)]),
    }).applicable;

    expect(record?.location).toEqual({
      source: "Wycheproof",
      file: FILE,
      suite: "sign_seed",
      revision: "testvectors_v1",
      parameterSet: "ML-DSA-44",
      group: "testGroups[0]",
      caseId: 9,
    });
  });

  test("preserves empty versus absent message, context and randomness", () => {
    const { applicable } = inventoryWycheproofFile({
      path: FILE,
      json: signSeedFile([
        signTest(1, { msg: "" }),
        signTest(2, { msg: undefined, ctx: "" }),
        signTest(3, { rnd: "01".repeat(32) }),
      ]),
    });
    const [empty, absent, randomized] = applicable;

    expect(empty).toMatchObject({
      kind: "wycheproof-sign-seed",
      msg: new Uint8Array(),
      ctx: undefined,
      rnd: undefined,
    });
    expect(absent).toMatchObject({
      msg: undefined,
      ctx: new Uint8Array(),
      mu: new Uint8Array(64).fill(0xaa),
    });
    expect(randomized).toMatchObject({ rnd: new Uint8Array(32).fill(1) });
  });

  test("keeps the group's seed and public key, including a null public key", () => {
    const json = signSeedFile(
      [signTest(1, { result: "invalid", sig: "", flags: ["IncorrectPrivateKeyLength"] })],
      { group: { privateSeed: "", publicKey: null } },
    );

    const [record] = inventoryWycheproofFile({ path: FILE, json }).applicable;

    expect(record).toMatchObject({
      privateSeed: new Uint8Array(),
      publicKey: null,
      result: "invalid",
      flags: ["IncorrectPrivateKeyLength"],
    });
  });
});

describe("verify and sign_noseed", () => {
  test("verify cases are public and keep the group key, optional context and result", () => {
    const json = roundTrip({
      algorithm: "ML-DSA-87",
      schema: "mldsa_verify_schema.json",
      numberOfTests: 2,
      header: [],
      notes: {},
      testGroups: [
        {
          type: "MlDsaVerify",
          publicKey: "0102",
          publicKeyDer: "30",
          source: { name: "synthetic", version: "0" },
          tests: [
            { tcId: 1, comment: "", flags: [], msg: "", sig: "aa", result: "valid" },
            {
              tcId: 2,
              comment: "",
              flags: ["InvalidContext"],
              msg: "01",
              ctx: "ff",
              sig: "aa",
              result: "invalid",
            },
          ],
        },
      ],
    });

    const { applicable } = inventoryWycheproofFile({ path: "v.json", json });

    expect(applicable).toMatchObject([
      {
        kind: "wycheproof-verify",
        boundary: "public",
        publicKey: new Uint8Array([1, 2]),
        msg: new Uint8Array(),
        ctx: undefined,
        result: "valid",
      },
      {
        boundary: "public",
        msg: new Uint8Array([1]),
        ctx: new Uint8Array([0xff]),
        result: "invalid",
      },
    ]);
    expect(applicable[1]?.location).toMatchObject({ suite: "verify", parameterSet: "ML-DSA-87" });
  });

  test("sign_noseed cases are excluded as private-key import", () => {
    const json = roundTrip({
      algorithm: "ML-DSA-65",
      schema: "mldsa_sign_noseed_schema.json",
      numberOfTests: 1,
      header: [],
      notes: {},
      testGroups: [
        { type: "MlDsaSign", privateKey: "00", publicKey: "00", source: {}, tests: [{ tcId: 4 }] },
      ],
    });

    const { applicable, excluded } = inventoryWycheproofFile({ path: "n.json", json });

    expect(applicable).toEqual([]);
    expect(excluded).toEqual([
      {
        reason: "private-key-import",
        location: {
          source: "Wycheproof",
          file: "n.json",
          suite: "sign_noseed",
          revision: "testvectors_v1",
          parameterSet: "ML-DSA-65",
          group: "testGroups[0]",
          caseId: 4,
        },
      },
    ]);
  });
});

describe("repeated data", () => {
  test("identical records under distinct IDs are both kept", () => {
    const { applicable } = inventoryWycheproofFile({
      path: FILE,
      json: signSeedFile([signTest(7), signTest(8)]),
    });

    expect(applicable.map((c) => c.location.caseId)).toEqual([7, 8]);
  });
});

describe("failures name the pinned file, suite, revision, set, group and case", () => {
  const where =
    "test/vectors/wycheproof/mldsa_44_sign_seed_test.json, Wycheproof sign_seed testvectors_v1, ML-DSA-44";

  test("a missing record makes numberOfTests disagree", () => {
    const json = signSeedFile([signTest(1)], { file: { numberOfTests: 2 } });

    expect(() => inventoryWycheproofFile({ path: FILE, json })).toThrow(
      `${where}: numberOfTests is 2 but the file contains 1 tests`,
    );
  });

  test("an extra record makes numberOfTests disagree", () => {
    const json = signSeedFile([signTest(1), signTest(2)], { file: { numberOfTests: 1 } });

    expect(() => inventoryWycheproofFile({ path: FILE, json })).toThrow(
      /numberOfTests is 1 but the file contains 2/,
    );
  });

  test("a duplicate tcId", () => {
    const json = signSeedFile([signTest(3), signTest(3)]);

    expect(() => inventoryWycheproofFile({ path: FILE, json })).toThrow(
      `${where}, testGroups[0], tcId 3: duplicate tcId in file`,
    );
  });

  test.each([
    ["an acceptable result", { result: "acceptable" }, /unknown result "acceptable"/],
    [
      "a valid case with neither msg nor mu",
      { msg: undefined, mu: undefined },
      /without msg must supply mu/,
    ],
    [
      "an invalid case with a signature",
      { result: "invalid" },
      /invalid signing case must have an empty sig/,
    ],
    ["an unknown field", { hashAlg: "SHA-256" }, /unexpected field "hashAlg"/],
    ["a missing field", { sig: undefined }, /missing field "sig"/],
    ["malformed hex", { msg: "abc" }, /field "msg" must be an even-length hex string/],
  ])("an unexpected record: %s", (_name, fields, message) => {
    const json = signSeedFile([signTest(1), signTest(12, fields)]);

    expect(() => inventoryWycheproofFile({ path: FILE, json })).toThrow(
      `${where}, testGroups[0], tcId 12: `,
    );
    expect(() => inventoryWycheproofFile({ path: FILE, json })).toThrow(message);
  });

  test("an unknown schema", () => {
    const json = signSeedFile([signTest(1)], {
      file: { schema: "mldsa_sign_prehash_schema.json" },
    });

    expect(() => inventoryWycheproofFile({ path: FILE, json })).toThrow(
      `${FILE}, Wycheproof: file has unknown schema "mldsa_sign_prehash_schema.json"`,
    );
  });

  test("an unknown parameter set", () => {
    const json = signSeedFile([signTest(1)], { file: { algorithm: "ML-DSA-128" } });

    expect(() => inventoryWycheproofFile({ path: FILE, json })).toThrow(
      /unknown algorithm "ML-DSA-128"/,
    );
  });
});
