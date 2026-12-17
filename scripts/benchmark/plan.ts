import { examples, label, seed } from "../../test/conformance/rfc10073.ts";
import { type Input, PARAMETER_SETS, type Plan, type Settings, type Workload } from "./model.ts";

/** A published, fixed seed for the repeated operations. It protects nothing. */
const BENCHMARK_SEED = Uint8Array.from({ length: 32 }, (_, index) => index);
const MESSAGE_BYTES = [32, 130, 1024, 65_536, 1_048_575];
const RFC10073 = "RFC 10073";

/** Every workload, with inputs that are the same bytes in every run and library. */
export function createPlan(settings: Settings): {
  readonly plan: Plan;
  readonly inputs: Readonly<Record<string, Omit<Input, "seed">>>;
} {
  const inputs: Record<string, { [Key in keyof Input]: Uint8Array<ArrayBuffer> }> = {};
  for (const length of MESSAGE_BYTES) {
    inputs[`${length.toLocaleString("en-US")} bytes`] = {
      seed: BENCHMARK_SEED,
      message: Uint8Array.from({ length }, (_, index) => index % 251),
      context: new Uint8Array(),
    };
  }
  const pattern = Object.keys(inputs);
  inputs[RFC10073] = {
    seed,
    message: Uint8Array.from(examples.s.representative),
    context: label,
  };

  const signAndVerify = (
    parameterSet: Workload["parameterSet"],
    names: readonly string[],
  ): Workload[] => [
    ...names.map((input) => ({ parameterSet, operation: "sign", input }) as const),
    ...names.map((input) => ({ parameterSet, operation: "verify", input }) as const),
  ];
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  return {
    inputs,
    plan: {
      settings,
      workloads: [
        ...PARAMETER_SETS.flatMap((parameterSet): Workload[] => [
          { parameterSet, operation: "keygen", input: null },
          ...signAndVerify(parameterSet, pattern),
        ]),
        ...signAndVerify("ML-DSA-87", [RFC10073]),
      ],
      memoryWorkload: {
        parameterSet: "ML-DSA-87",
        operation: "sign",
        input: pattern.at(-1) ?? null,
      },
      inputs: Object.fromEntries(
        Object.entries(inputs).map(([name, input]) => [
          name,
          {
            seed: base64(input.seed),
            message: base64(input.message),
            context: base64(input.context),
          },
        ]),
      ),
    },
  };
}
