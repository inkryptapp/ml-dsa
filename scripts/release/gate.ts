// Decides whether the required checks allow a merge.
//
//   node scripts/release/gate.ts <evidence-dir>
//
// The `Required checks` job in .github/workflows/ci.yml runs this with the result of the checks
// workflow in CHECKS_RESULT and the packed tarball's digest in TARBALL_SHA256. The result alone is
// not enough: GitHub also reports success for a workflow in which a job was skipped.
import { collectEvidence } from "./checks.ts";
import { Stop, main } from "./release.ts";

await main(() => {
  const [directory = ""] = process.argv.slice(2);
  const { CHECKS_RESULT: result, TARBALL_SHA256: sha256 = "" } = process.env;
  if (result !== "success") {
    throw new Stop([`The checks must end with success, not ${JSON.stringify(result)}`]);
  }
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Stop(["The pack job reported no SHA-256 of the packed tarball"]);
  }
  const checks = collectEvidence(directory, sha256).map(({ check, node, tests }) => {
    const results = tests && `, ${tests.passed} passed, ${tests.skipped.length} skipped`;
    return `  ${check} on Node.js ${node}${results ?? ""}`;
  });
  console.log(
    [`Every required check passed. The package checks used the tarball ${sha256}:`, ...checks].join(
      "\n",
    ),
  );
});
