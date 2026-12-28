// Judges the reports of the pages against what each policy requires, and describes them.
import { PARAMETER_SETS } from "../../test/inventory/model.ts";
import {
  CONTEXTS,
  type Context,
  type ContextReport,
  OPERATIONS,
  PAGES,
  type PageReport,
  type Policy,
  WASM_OPERATIONS,
} from "./model.ts";
import type { Collected } from "./server.ts";

export interface Finding {
  readonly context: Context;
  readonly policy: Policy;
  /** Names the set and operation where one applies. */
  readonly problem: string;
}

/** The problems of one context report under its policy. */
function judge(report: ContextReport): string[] {
  if ("failure" in report) {
    return [`${report.failure} failure: ${report.message}`];
  }
  const problems = [
    ...(report.secure ? [] : ["not a secure context"]),
    ...(report.wasmBytes === null ? ["decoded no WebAssembly module"] : []),
    // A blocking policy refuses each compilation, which Chromium and Firefox report as a violation.
    ...report.violations
      .filter((violation) => report.policy === "permitting" || violation !== "script-src wasm-eval")
      .map((violation) => `Content-Security-Policy violation: ${violation}`),
  ];
  for (const set of PARAMETER_SETS) {
    for (const operation of OPERATIONS) {
      const outcome = report.outcomes.find(
        (candidate) => candidate.set === set && candidate.operation === operation,
      );
      const compiles = report.policy === "permitting" || !WASM_OPERATIONS.has(operation);
      if (outcome === undefined) {
        problems.push(`${set} ${operation}: no outcome`);
      } else if (compiles && outcome.result !== "expected") {
        problems.push(
          `${set} ${operation}: ${outcome.result === "threw" ? `threw ${outcome.name}: ${outcome.message}` : "unexpected result"}`,
        );
      } else if (!compiles && (outcome.result !== "threw" || !outcome.compilation)) {
        problems.push(
          `${set} ${operation}: ${outcome.result === "threw" ? `threw ${outcome.name}: ${outcome.message}` : "returned"}, not a compilation error`,
        );
      }
    }
  }
  return problems;
}

/** Each context under each policy, with the policies of the page that runs it. */
const PAIRS = PAGES.flatMap((policies) =>
  CONTEXTS.map((context) => ({
    policies,
    context,
    policy: context === "main thread" ? policies.page : policies.workers,
  })),
);

/** The report of the context in the page with the given policies, if it has the right policy. */
function reportOf(
  pages: readonly PageReport[],
  { policies, context, policy }: (typeof PAIRS)[number],
): ContextReport | undefined {
  const report = pages
    .find(({ page, workers }) => page === policies.page && workers === policies.workers)
    ?.contexts.find((candidate) => candidate.context === context);
  return report?.policy === policy ? report : undefined;
}

/** Every problem of each context under each policy. A missing report is a problem too. */
export function findProblems(pages: readonly PageReport[]): Finding[] {
  return PAIRS.flatMap((pair) => {
    const report = reportOf(pages, pair);
    const { context, policy } = pair;
    return (report === undefined ? ["not reported"] : judge(report)).map((problem) => ({
      context,
      policy,
      problem,
    }));
  });
}

/** Paths that are neither a page, a script of the procedure nor the package module. */
export function unexpectedRequests(requests: readonly string[]): string[] {
  const expected = new Set([
    "/",
    "/page.ts",
    "/model.ts",
    "/probe.ts",
    "/serve.ts",
    "/violations.ts",
    "/answers.js",
    "/ml-dsa.js",
    "/main.js",
    "/worker.js",
    "/control.js",
    "/report",
    // Some browsers ask for an icon although the page has one.
    "/favicon.ico",
    // Safari also asks for its touch icons.
    "/apple-touch-icon.png",
    "/apple-touch-icon-precomposed.png",
  ]);
  return requests.filter((path) => !expected.has(path));
}

const describe = ({ context, policy, problem }: Finding) =>
  `${context}, ${policy} policy: ${problem}`;

/** Every problem of a run, one line each. A passing run has none. */
export function describeProblems({ pages, requests, stopped }: Collected): string[] {
  return [
    ...findProblems(pages).map(describe),
    ...unexpectedRequests(requests).map((path) => `unexpected request for ${path}`),
    ...(stopped === null ? [] : [`the run stopped: ${stopped}`]),
  ];
}

/** One line for each context under each policy, with its decoded module size or each problem. */
export function summarize(label: string, collected: Collected): string[] {
  const findings = findProblems(collected.pages);
  const lines = PAIRS.flatMap((pair) => {
    const problems = findings.filter(
      ({ context, policy }) => context === pair.context && policy === pair.policy,
    );
    if (problems.length > 0) {
      return problems.map((finding) => `  ${describe(finding)}`);
    }
    const report = reportOf(collected.pages, pair);
    const size =
      report !== undefined && "wasmBytes" in report
        ? `, decoded ${report.wasmBytes} WebAssembly bytes`
        : "";
    return [`  ${pair.context}, ${pair.policy} policy: passed${size}`];
  });
  const requests = unexpectedRequests(collected.requests).map(
    (path) => `  unexpected request for ${path}`,
  );
  const stopped = collected.stopped === null ? [] : [`  the run stopped: ${collected.stopped}`];
  return [`${label}:`, ...lines, ...requests, ...stopped];
}
