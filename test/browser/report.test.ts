import { expect, test } from "vitest";

import { PARAMETER_SETS } from "../inventory/model.ts";
import {
  CONTEXTS,
  type ContextReport,
  OPERATIONS,
  type Outcome,
  PAGES,
  type PageReport,
  type Policy,
  WASM_OPERATIONS,
} from "../../scripts/browser/model.ts";
import {
  describeProblems,
  findProblems,
  summarize,
  unexpectedRequests,
} from "../../scripts/browser/report.ts";

/** What a correct browser reports in one context. */
function passing(context: ContextReport["context"], policy: Policy): ContextReport {
  const outcomes = PARAMETER_SETS.flatMap((set) =>
    OPERATIONS.map((operation): Outcome =>
      policy === "blocking" && WASM_OPERATIONS.has(operation)
        ? {
            set,
            operation,
            result: "threw",
            name: "CompileError",
            message: "blocked",
            compilation: true,
          }
        : { set, operation, result: "expected" },
    ),
  );
  // Chromium and Firefox report each refused compilation.
  const violations = policy === "blocking" ? ["script-src wasm-eval"] : [];
  return { context, policy, secure: true, wasmBytes: 79_912, outcomes, violations };
}

/** The reports of both pages, each context passed through `change`. */
function pages(change: (report: ContextReport) => ContextReport = (report) => report) {
  return PAGES.map((policies): PageReport => ({
    ...policies,
    userAgent: "Example",
    contexts: CONTEXTS.map((context) =>
      change(passing(context, context === "main thread" ? policies.page : policies.workers)),
    ),
  }));
}

/** Replaces the outcome of ML-DSA-65 keygen in the dedicated worker under a blocking policy. */
const keygen65 = (outcome: Outcome) => (report: ContextReport) =>
  report.context === "dedicated worker" && report.policy === "blocking" && "outcomes" in report
    ? {
        ...report,
        outcomes: report.outcomes.map((candidate) =>
          candidate.set === "ML-DSA-65" && candidate.operation === "keygen" ? outcome : candidate,
        ),
      }
    : report;

test("runs each context once under each policy, with the page and its workers under different policies", () => {
  expect(PAGES).toEqual([
    { page: "permitting", workers: "blocking" },
    { page: "blocking", workers: "permitting" },
  ]);
});

test("finds no problem in reports of both pages that meet both policies", () => {
  expect(findProblems(pages())).toEqual([]);
});

test("reports each context under the policies of a page that never reported", () => {
  const [first] = pages();

  expect(findProblems(first === undefined ? [] : [first])).toEqual([
    { context: "main thread", policy: "blocking", problem: "not reported" },
    { context: "dedicated worker", policy: "permitting", problem: "not reported" },
    { context: "shared worker", policy: "permitting", problem: "not reported" },
    { context: "service worker", policy: "permitting", problem: "not reported" },
  ]);
});

test("rejects another error in place of a blocked compilation", () => {
  const thrown = keygen65({
    set: "ML-DSA-65",
    operation: "keygen",
    result: "threw",
    name: "RangeError",
    message: "out of memory",
    compilation: false,
  });

  expect(findProblems(pages(thrown))).toEqual([
    {
      context: "dedicated worker",
      policy: "blocking",
      problem: "ML-DSA-65 keygen: threw RangeError: out of memory, not a compilation error",
    },
  ]);
});

test("rejects an error named CompileError that WebAssembly.Module did not throw", () => {
  const named = keygen65({
    set: "ML-DSA-65",
    operation: "keygen",
    result: "threw",
    name: "CompileError",
    message: "fake",
    compilation: false,
  });

  expect(findProblems(pages(named)).map(({ problem }) => problem)).toEqual([
    "ML-DSA-65 keygen: threw CompileError: fake, not a compilation error",
  ]);
});

test("rejects every violation but a refused compilation under a blocking policy", () => {
  const violating = (report: ContextReport): ContextReport =>
    report.context === "shared worker" && "violations" in report
      ? {
          ...report,
          violations: [...report.violations, "connect-src http://localhost:9/x.wasm"],
        }
      : report;
  const permittedCompilation = (report: ContextReport): ContextReport =>
    report.context === "main thread" && report.policy === "permitting" && "violations" in report
      ? { ...report, violations: ["script-src wasm-eval"] }
      : report;

  expect(findProblems(pages((report) => permittedCompilation(violating(report))))).toEqual([
    {
      context: "main thread",
      policy: "permitting",
      problem: "Content-Security-Policy violation: script-src wasm-eval",
    },
    {
      context: "shared worker",
      policy: "blocking",
      problem: "Content-Security-Policy violation: connect-src http://localhost:9/x.wasm",
    },
    {
      context: "shared worker",
      policy: "permitting",
      problem: "Content-Security-Policy violation: connect-src http://localhost:9/x.wasm",
    },
  ]);
});

test("rejects a result where the policy blocks compilation", () => {
  const returned = keygen65({ set: "ML-DSA-65", operation: "keygen", result: "expected" });

  expect(findProblems(pages(returned)).map(({ problem }) => problem)).toEqual([
    "ML-DSA-65 keygen: returned, not a compilation error",
  ]);
});

test("rejects a compilation error where the policy permits compilation", () => {
  const blocked = (report: ContextReport): ContextReport =>
    report.policy === "permitting"
      ? { ...passing(report.context, "blocking"), policy: "permitting", violations: [] }
      : report;

  expect(findProblems(pages(blocked))).toHaveLength(CONTEXTS.length * PARAMETER_SETS.length * 5);
});

test("rejects missing outcomes, missing contexts and insecure contexts", () => {
  const [first, second] = pages();
  if (first === undefined || second === undefined) {
    throw new Error("expected two pages");
  }
  const broken: PageReport = {
    ...first,
    contexts: [
      { ...passing("main thread", "permitting"), secure: false, wasmBytes: null },
      { ...passing("dedicated worker", "blocking"), outcomes: [] },
      { context: "shared worker", policy: "blocking", failure: "startup", message: "refused" },
    ],
  };
  const problems = findProblems([broken, second]).map(
    ({ context, problem }) => `${context}: ${problem}`,
  );

  expect(problems.slice(0, 2)).toEqual([
    "main thread: not a secure context",
    "main thread: decoded no WebAssembly module",
  ]);
  expect(problems).toContain("dedicated worker: ML-DSA-87 changed context: no outcome");
  expect(problems.slice(-2)).toEqual([
    "shared worker: startup failure: refused",
    "service worker: not reported",
  ]);
});

test("accepts the icons that browsers request on their own", () => {
  // Safari 27.2 asks for both touch icons when it opens a page.
  const icons = ["/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"];

  expect(unexpectedRequests(icons)).toEqual([]);
});

test("lists requests beyond the procedure's files, such as a separate WebAssembly fetch", () => {
  expect(unexpectedRequests(["/", "/page.ts", "/ml-dsa.js", "/ml-dsa.wasm", "/report"])).toEqual([
    "/ml-dsa.wasm",
  ]);
});

test("summarizes each context with its policy, and each problem with its set and operation", () => {
  const thrown = keygen65({
    set: "ML-DSA-65",
    operation: "keygen",
    result: "threw",
    name: "TypeError",
    message: "oops",
    compilation: false,
  });
  const insecure = (report: ContextReport) =>
    report.context === "dedicated worker" && report.policy === "blocking"
      ? { ...thrown(report), secure: false }
      : report;
  const [first] = pages(insecure);
  // The second page never reported, and the server stopped waiting for it.
  const collected = {
    pages: first === undefined ? [] : [first],
    requests: ["/x.wasm"],
    stopped: "no request for 60000 ms after 1 reports",
  };

  expect(summarize("Example 1.0", collected)).toEqual([
    "Example 1.0:",
    "  main thread, permitting policy: passed, decoded 79912 WebAssembly bytes",
    "  dedicated worker, blocking policy: not a secure context",
    "  dedicated worker, blocking policy: ML-DSA-65 keygen: threw TypeError: oops, not a compilation error",
    "  shared worker, blocking policy: passed, decoded 79912 WebAssembly bytes",
    "  service worker, blocking policy: passed, decoded 79912 WebAssembly bytes",
    "  main thread, blocking policy: not reported",
    "  dedicated worker, permitting policy: not reported",
    "  shared worker, permitting policy: not reported",
    "  service worker, permitting policy: not reported",
    "  unexpected request for /x.wasm",
    "  the run stopped: no request for 60000 ms after 1 reports",
  ]);
  expect(describeProblems(collected)).toEqual([
    "dedicated worker, blocking policy: not a secure context",
    "dedicated worker, blocking policy: ML-DSA-65 keygen: threw TypeError: oops, not a compilation error",
    "main thread, blocking policy: not reported",
    "dedicated worker, permitting policy: not reported",
    "shared worker, permitting policy: not reported",
    "service worker, permitting policy: not reported",
    "unexpected request for /x.wasm",
    "the run stopped: no request for 60000 ms after 1 reports",
  ]);
});
