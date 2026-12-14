import {
  type Boundary,
  type CaseLocation,
  Fields,
  type Inventory,
  type ParsedFile,
  PARAMETER_SETS,
  type VectorCase,
  type ExcludedCase,
} from "./model.ts";

const SCHEMAS = [
  "mldsa_sign_seed_schema.json",
  "mldsa_sign_noseed_schema.json",
  "mldsa_verify_schema.json",
] as const;

/**
 * Classifies every case in one Wycheproof ML-DSA file. Each case is identified by file and
 * `tcId`; the total must equal the file's `numberOfTests`.
 */
export function inventoryWycheproofFile(file: ParsedFile): Inventory {
  const top = new Fields(file.json, { source: "Wycheproof", file: file.path }, "file");
  top.expectKeys(["algorithm", "schema", "numberOfTests", "header", "notes", "testGroups"]);
  // "mldsa_sign_seed_schema.json" names the "sign_seed" suite.
  const suite = top.oneOf("schema", SCHEMAS).slice("mldsa_".length, -"_schema.json".length);
  const fileWhere = {
    source: "Wycheproof",
    file: file.path,
    suite,
    revision: "testvectors_v1",
    parameterSet: top.oneOf("algorithm", PARAMETER_SETS),
  } as const;

  const applicable: VectorCase[] = [];
  const excluded: ExcludedCase[] = [];
  const seen = new Set<number>();
  let total = 0;
  top.array("testGroups").forEach((groupJson, index) => {
    const groupWhere = { ...fileWhere, group: `testGroups[${index}]` };
    const group = new Fields(groupJson, groupWhere, "test group");
    for (const testJson of group.array("tests")) {
      total += 1;
      const caseId = new Fields(testJson, groupWhere, "test").integer("tcId");
      const location: CaseLocation = { ...groupWhere, caseId };
      const test = new Fields(testJson, location, "test");
      if (seen.has(caseId)) {
        test.fail("duplicate tcId in file");
      }
      seen.add(caseId);
      switch (suite) {
        case "sign_noseed":
          excluded.push({ location, reason: "private-key-import" });
          break;
        case "sign_seed":
          applicable.push(signSeedCase(group, test, location));
          break;
        case "verify":
          applicable.push(verifyCase(group, test, location));
          break;
      }
    }
  });

  const located = new Fields(file.json, fileWhere, "file");
  const declared = located.integer("numberOfTests");
  if (total !== declared) {
    located.fail(`numberOfTests is ${declared} but the file contains ${total} tests`);
  }
  return { applicable, excluded };
}

function signSeedCase(group: Fields, test: Fields, location: CaseLocation): VectorCase {
  group.expectKeys(["type", "privateSeed", "publicKey", "source", "tests"], ["privateKeyPkcs8"]);
  group.oneOf("type", ["MlDsaSign"]);
  test.expectKeys(["tcId", "comment", "flags", "sig", "result"], ["msg", "ctx", "rnd", "mu"]);
  const common = commonFields(test, location);
  const record = {
    ...common,
    kind: "wycheproof-sign-seed",
    privateSeed: group.bytes("privateSeed"),
    publicKey: group.get("publicKey") === null ? null : group.bytes("publicKey"),
    rnd: test.optionalBytes("rnd"),
    mu: test.optionalBytes("mu"),
  } as const;
  return { ...record, boundary: signSeedBoundary(record, test) };
}

/**
 * Valid cases with supplied randomness and every invalid case are checked publicly. The
 * remaining valid cases need deterministic signing, which is private, from a message or μ.
 */
function signSeedBoundary(
  record: {
    result: "valid" | "invalid";
    msg: Uint8Array | undefined;
    rnd: Uint8Array | undefined;
    mu: Uint8Array | undefined;
    sig: Uint8Array;
  },
  test: Fields,
): Boundary {
  if (record.result === "invalid") {
    return record.sig.length === 0
      ? "public"
      : test.fail("invalid signing case must have an empty sig");
  }
  if (record.msg === undefined) {
    if (record.rnd !== undefined || record.mu === undefined) {
      test.fail("valid signing case without msg must supply mu and no rnd");
    }
    return "private-mu";
  }
  return record.rnd === undefined ? "private-deterministic-seed" : "public";
}

function verifyCase(group: Fields, test: Fields, location: CaseLocation): VectorCase {
  group.expectKeys(["type", "publicKey", "source", "tests"], ["publicKeyDer"]);
  group.oneOf("type", ["MlDsaVerify"]);
  test.expectKeys(["tcId", "comment", "flags", "msg", "sig", "result"], ["ctx"]);
  return {
    ...commonFields(test, location),
    kind: "wycheproof-verify",
    boundary: "public",
    publicKey: group.bytes("publicKey"),
  };
}

function commonFields(test: Fields, location: CaseLocation) {
  const flags = test.array("flags");
  return {
    location,
    comment: test.string("comment"),
    flags: flags.map((flag) =>
      typeof flag === "string" ? flag : test.fail("flags must be strings"),
    ),
    result: test.oneOf("result", ["valid", "invalid"]),
    msg: test.optionalBytes("msg"),
    ctx: test.optionalBytes("ctx"),
    sig: test.bytes("sig"),
  };
}
