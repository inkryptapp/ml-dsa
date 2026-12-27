import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { RELEASE_SHA, createFixture } from "./harness.ts";

function checkout(version: string, name = "ml-dsa") {
  const fixture = createFixture();
  writeFileSync(join(fixture.dir, "package.json"), JSON.stringify({ name, version }));
  return fixture;
}

// The fake npm is a Unix shebang script found through PATH; the release workflow runs on Ubuntu.
describe.skipIf(process.platform === "win32")(
  "confirming the release dispatch before the build",
  () => {
    it("accepts a dispatch on main at the reviewed commit of the version PR", () => {
      const fixture = checkout("0.5.0");

      const result = fixture.run("confirm.ts");

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`ml-dsa@0.5.0 from ${RELEASE_SHA}`);
    });

    it("stops when main moved past the reviewed commit before the dispatch", () => {
      const fixture = checkout("0.5.0");
      fixture.env["GITHUB_SHA"] = "fedcba9876543210fedcba9876543210fedcba98";

      const result = fixture.run("confirm.ts");

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/is not the reviewed release commit/);
    });

    it("stops when the commit does not carry the version being released", () => {
      const fixture = checkout("0.4.0");

      const result = fixture.run("confirm.ts");

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/package.json has ml-dsa@0.4.0, not ml-dsa@0.5.0/);
    });

    it("stops without the maintainer's evidence before spending a build", () => {
      const fixture = checkout("0.5.0");
      fixture.env["BROWSER_EVIDENCE"] = "";

      const result = fixture.run("confirm.ts");

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Missing real-browser evidence/);
    });

    it("stops before the build when the npm CLI is too old for staging", () => {
      const fixture = checkout("0.5.0");
      fixture.scenario.version = "11.14.2";

      const result = fixture.run("confirm.ts");

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/npm 11.14.2 is older than 11.15.0/);
    });
  },
);
