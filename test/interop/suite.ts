import { afterAll, describe, expect, test } from "vitest";

import { PARAMETER_SETS, type ParameterSet } from "../inventory/model.ts";
import { CHECKS, type Check, type Outcome } from "./webcrypto.ts";

/**
 * Registers every check of every parameter set for one runtime and prints one line per outcome.
 * `runtime` includes the version.
 */
export function testInterop(
  runtime: string,
  required: boolean,
  run: (set: ParameterSet, check: Check, required: boolean) => Promise<Outcome>,
): void {
  const report = [`Native WebCrypto in ${runtime}, ${required ? "required" : "optional"}:`];
  afterAll(() => console.log(report.join("\n")));

  describe(runtime, () => {
    test.for(PARAMETER_SETS.flatMap((set) => CHECKS.map((check) => [set, check] as const)))(
      "%s: %s",
      async ([set, check], { skip }) => {
        const { result, reason } = await run(set, check, required);
        report.push(`  ${set}: ${check}: ${result}${reason === "" ? "" : `, ${reason}`}`);
        if (result === "skipped") {
          skip(reason);
        }
        expect(result, reason).toBe("passed");
      },
    );
  });
}
