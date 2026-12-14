import {
  type AcvpInput,
  type AcvpSigningKey,
  type Boundary,
  type CaseLocation,
  type ExcludedCase,
  Fields,
  type Inventory,
  PARAMETER_SETS,
  type ParameterSet,
  type ParsedFile,
  type VectorCase,
} from "./model.ts";

const MODES = ["keyGen", "sigGen", "sigVer"] as const;
const REVISIONS = ["FIPS204", "FIPS204-tr1"] as const;
type Mode = (typeof MODES)[number];

export interface AcvpSuiteFiles {
  readonly prompt: ParsedFile;
  readonly expected: ParsedFile;
  /** Required for sigGen, which takes each verification key from it. */
  readonly projection?: ParsedFile;
}

/** One test case of one file, keyed by algorithm, mode, revision, vsId, tgId and tcId. */
interface Entry {
  readonly group: Fields;
  readonly test: Fields;
  /** Expected-result groups carry no parameterSet. */
  readonly where: Omit<CaseLocation, "parameterSet"> & {
    readonly parameterSet: ParameterSet | undefined;
  };
}

/**
 * Joins one ACVP suite's prompts with their expected results one-to-one and classifies every
 * case. sigGen cases also join `internalProjection.json` for the verification key; the
 * prompt's inputs are kept and the projection must agree with them.
 */
export function inventoryAcvpSuite(files: AcvpSuiteFiles): Inventory {
  const prompts = readEntries(files.prompt);
  // Expected-result groups carry no parameterSet. Take it from the prompt case with the same
  // tgId and tcId, or from the prompt group when all its cases share one set, so that
  // diagnostics can name the set.
  const caseSets = new Map<string, ParameterSet | undefined>();
  const groupSets = new Map<string, Set<ParameterSet | undefined>>();
  for (const { where } of prompts.entries.values()) {
    caseSets.set(`${where.group} ${where.caseId}`, where.parameterSet);
    groupSets.set(where.group, (groupSets.get(where.group) ?? new Set()).add(where.parameterSet));
  }
  const expected = readEntries(files.expected, (group, caseId) => {
    const [only, ...others] = groupSets.get(group) ?? [];
    return caseId === undefined
      ? others.length === 0
        ? only
        : undefined
      : caseSets.get(`${group} ${caseId}`);
  });
  const mode = prompts.mode;
  if (mode === "sigGen" && files.projection === undefined) {
    throw new Error(
      `${files.prompt.path}: sigGen needs internalProjection.json for verification keys`,
    );
  }
  const projections = files.projection === undefined ? undefined : readEntries(files.projection);

  const applicable: VectorCase[] = [];
  const excluded: ExcludedCase[] = [];
  for (const [key, prompt] of prompts.entries) {
    const location: CaseLocation = {
      ...prompt.where,
      parameterSet: prompt.group.oneOf("parameterSet", PARAMETER_SETS),
    };
    const answer = take(expected.entries, key, prompt, files.expected.path);
    const projection = projections && take(projections.entries, key, prompt, projections.path);
    const record = classify(mode, prompt, answer, projection, location);
    if ("reason" in record) {
      excluded.push(record);
    } else {
      applicable.push(record);
    }
  }
  for (const leftovers of [expected, projections]) {
    const [entry] = leftovers?.entries.values() ?? [];
    if (entry !== undefined) {
      entry.test.fail(`no matching record in ${baseName(files.prompt.path)}`);
    }
  }
  return { applicable, excluded };
}

function take(entries: Map<string, Entry>, key: string, prompt: Entry, path: string): Entry {
  const entry = entries.get(key);
  if (entry === undefined) {
    return prompt.test.fail(`no matching record in ${baseName(path)}`);
  }
  entries.delete(key);
  return entry;
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Reads one file's cases. `setsByGroup` supplies the parameter set for groups without one. */
/** Reads one file's cases. `setFor` supplies the parameter set for groups without one. */
function readEntries(
  file: ParsedFile,
  setFor?: (group: string, caseId?: number) => ParameterSet | undefined,
) {
  const top = new Fields(file.json, { source: "ACVP", file: file.path }, "file");
  top.expectKeys(["vsId", "algorithm", "mode", "revision", "isSample", "testGroups"]);
  top.oneOf("algorithm", ["ML-DSA"]);
  const mode = top.oneOf("mode", MODES);
  const revision = top.oneOf("revision", REVISIONS);
  const vsId = top.integer("vsId");
  const suiteWhere = {
    source: "ACVP",
    file: file.path,
    suite: `ML-DSA ${mode}`,
    revision,
  } as const;

  const entries = new Map<string, Entry>();
  for (const groupJson of top.array("testGroups")) {
    const tgId = new Fields(groupJson, suiteWhere, "test group").integer("tgId");
    const groupWhere = { ...suiteWhere, group: `tgId ${tgId}` };
    const probe = new Fields(groupJson, groupWhere, "test group");
    const groupSet =
      setFor === undefined ? probe.oneOf("parameterSet", PARAMETER_SETS) : setFor(groupWhere.group);
    const group = new Fields(groupJson, { ...groupWhere, parameterSet: groupSet }, "test group");
    for (const testJson of group.array("tests")) {
      const caseId = new Fields(
        testJson,
        { ...groupWhere, parameterSet: groupSet },
        "test",
      ).integer("tcId");
      const parameterSet = setFor === undefined ? groupSet : setFor(groupWhere.group, caseId);
      const where = { ...groupWhere, parameterSet, caseId };
      const test = new Fields(testJson, where, "test");
      const key = JSON.stringify(["ML-DSA", mode, revision, vsId, tgId, caseId]);
      if (entries.has(key)) {
        test.fail("duplicate record");
      }
      entries.set(key, { group, test, where });
    }
  }
  return { path: file.path, mode, revision, entries };
}

function classify(
  mode: Mode,
  prompt: Entry,
  answer: Entry,
  projection: Entry | undefined,
  location: CaseLocation,
): VectorCase | ExcludedCase {
  answer.group.expectKeys(["tgId", "tests"]);
  switch (mode) {
    case "keyGen": {
      prompt.group.expectKeys(["tgId", "testType", "parameterSet", "tests"]);
      prompt.group.oneOf("testType", ["AFT"]);
      prompt.test.expectKeys(["tcId", "seed"]);
      answer.test.expectKeys(["tcId", "pk", "sk"]);
      return {
        kind: "acvp-keygen",
        boundary: "keygen",
        location,
        seed: prompt.test.bytes("seed"),
        publicKey: answer.test.bytes("pk"),
        secretKey: answer.test.bytes("sk"),
      };
    }
    case "sigGen":
      return sigGenCase(
        prompt,
        answer,
        projection ?? prompt.test.fail("no internalProjection.json record"),
        location,
      );
    case "sigVer": {
      prompt.group.expectKeys(
        ["tgId", "testType", "parameterSet", "signatureInterface", "tests"],
        ["preHash", "externalMu"],
      );
      prompt.group.oneOf("testType", ["AFT"]);
      answer.test.expectKeys(["tcId", "testPassed"]);
      const input = readInput(prompt, ["pk", "signature"]);
      if (input === "hashml-dsa") {
        return { location, reason: input };
      }
      return {
        kind: "acvp-sigver",
        boundary: inputBoundary(input) ?? "public",
        location,
        publicKey: prompt.test.bytes("pk"),
        input,
        signature: prompt.test.bytes("signature"),
        testPassed: answer.test.boolean("testPassed"),
      };
    }
  }
}

function sigGenCase(
  prompt: Entry,
  answer: Entry,
  projection: Entry,
  location: CaseLocation,
): VectorCase | ExcludedCase {
  const group = prompt.group;
  const tr1 = location.revision === "FIPS204-tr1";
  group.expectKeys(
    [
      "tgId",
      "testType",
      "parameterSet",
      "deterministic",
      "signatureInterface",
      "tests",
      ...(tr1 ? ["keyFormat"] : []),
    ],
    ["preHash", "externalMu"],
  );
  group.oneOf("testType", ["AFT"]);
  const keyFormat = tr1 ? group.oneOf("keyFormat", ["seed", "expanded"]) : undefined;
  const deterministic = group.boolean("deterministic");
  const keyField = keyFormat === "seed" ? "seed" : "sk";
  const input = readInput(prompt, [keyField, ...(deterministic ? [] : ["rnd"])]);
  answer.test.expectKeys(["tcId", "signature"]);
  checkProjection(prompt, answer, projection);
  if (input === "hashml-dsa") {
    return { location, reason: input };
  }

  const key: AcvpSigningKey =
    keyField === "seed"
      ? { format: "seed", seed: prompt.test.bytes("seed") }
      : { format: "expanded", secretKey: prompt.test.bytes("sk") };
  // Pure signing is public only with a seed and caller randomness; the public API never
  // signs deterministically or from an expanded key.
  const pureBoundary: Boundary =
    key.format === "expanded"
      ? "private-expanded-key"
      : deterministic
        ? "private-deterministic-seed"
        : "public";
  return {
    kind: "acvp-siggen",
    boundary: inputBoundary(input) ?? pureBoundary,
    location,
    keyFormat,
    deterministic,
    key,
    input,
    rnd: prompt.test.optionalBytes("rnd"),
    signature: answer.test.bytes("signature"),
    publicKey: projection.test.bytes("pk"),
  };
}

/** Internal inputs always need private access; pure inputs depend on the operation. */
function inputBoundary(input: AcvpInput): Boundary | undefined {
  if (input.signatureInterface === "external") {
    return undefined;
  }
  return input.externalMu ? "private-mu" : "private-formatted-message";
}

/**
 * Reads the signed input selected by the group's signatureInterface and either preHash or
 * externalMu, and checks that the test has exactly those fields plus `otherFields`.
 */
function readInput(
  { group, test }: Entry,
  otherFields: readonly string[],
): AcvpInput | "hashml-dsa" {
  const signatureInterface = group.oneOf("signatureInterface", ["external", "internal"]);
  if (signatureInterface === "external") {
    if (group.has("externalMu")) {
      group.fail('external test group has unexpected field "externalMu"');
    }
    const preHash = group.oneOf("preHash", ["pure", "preHash"]);
    test.expectKeys([
      "tcId",
      "message",
      "context",
      ...(preHash === "preHash" ? ["hashAlg"] : []),
      ...otherFields,
    ]);
    if (preHash === "preHash") {
      return "hashml-dsa";
    }
    return {
      signatureInterface,
      preHash,
      message: test.bytes("message"),
      context: test.bytes("context"),
    };
  }
  if (group.has("preHash")) {
    group.fail('internal test group has unexpected field "preHash"');
  }
  const externalMu = group.boolean("externalMu");
  if (externalMu) {
    test.expectKeys(["tcId", "mu", ...otherFields]);
    return { signatureInterface, externalMu, mu: test.bytes("mu") };
  }
  test.expectKeys(["tcId", "message", ...otherFields]);
  return { signatureInterface, externalMu, message: test.bytes("message") };
}

/** The projection repeats the prompt's group flags and inputs and the expected signature. */
function checkProjection(prompt: Entry, answer: Entry, projection: Entry): void {
  const pairs: [Entry, Fields, Fields, string][] = [
    ...["parameterSet", "keyFormat", "deterministic", "signatureInterface", "preHash", "externalMu"]
      .filter((key) => prompt.group.has(key))
      .map((key): [Entry, Fields, Fields, string] => [prompt, prompt.group, projection.group, key]),
    ...["seed", "sk", "message", "context", "mu", "rnd", "hashAlg"]
      .filter((key) => prompt.test.has(key))
      .map((key): [Entry, Fields, Fields, string] => [prompt, prompt.test, projection.test, key]),
    [answer, answer.test, projection.test, "signature"],
  ];
  for (const [origin, source, copy, key] of pairs) {
    if (!sameValue(source.get(key), copy.get(key))) {
      projection.test.fail(`field "${key}" disagrees with ${baseName(origin.where.file)}`);
    }
  }
}

/** Hex strings compare case-insensitively; other JSON values compare exactly. */
function sameValue(a: unknown, b: unknown): boolean {
  return typeof a === "string" && typeof b === "string"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}
