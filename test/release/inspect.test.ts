import { describe, expect, it } from "vitest";

import { STAGE_ID, commands, createFixture } from "./harness.ts";

const RC_STAGE_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function stages(...items: { id: string; version: string; tag: string }[]) {
  return {
    stdout: JSON.stringify(
      items.map((item) => ({
        ...item,
        packageName: "ml-dsa",
        status: "pending",
        createdAt: "2026-12-17T10:00:00.000Z",
        actor: "maintainer",
      })),
    ),
  };
}

const published = { versions: ["0.4.0", "0.5.0"], distTags: { latest: "0.5.0" } };

function inspect(
  answers: Record<string, { status?: number; stdout?: string }>,
  options: { registry?: typeof published; env?: Record<string, string> } = {},
) {
  const fixture = createFixture();
  fixture.scenario.answers = answers;
  if (options.registry) {
    fixture.scenario.registry = options.registry;
  }
  Object.assign(fixture.env, options.env);
  const result = fixture.run("inspect.ts", ["0.5.0"]);
  return { fixture, result };
}

// The fake npm is a Unix shebang script found through PATH; the release workflow runs on Ubuntu.
describe.skipIf(process.platform === "win32")(
  "inspecting pending stages and the registry before a dispatch or retry",
  () => {
    it("clears a fresh run when nothing for the version is pending or public", () => {
      const { fixture, result } = inspect({
        "stage list": stages({ id: RC_STAGE_ID, version: "0.5.0-rc.1", tag: "next" }),
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`${RC_STAGE_ID} ml-dsa@0.5.0-rc.1 tag next`);
      expect(result.stdout).toMatch(/No pending stage and no public ml-dsa@0\.5\.0/);
      expect(commands(fixture)).toEqual(["stage list", "view"]);
    });

    it("stops when an earlier submission of the version is still pending", () => {
      const { result } = inspect({
        "stage list": stages(
          { id: RC_STAGE_ID, version: "0.5.0-rc.1", tag: "next" },
          { id: STAGE_ID, version: "0.5.0", tag: "latest" },
        ),
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`Stage ${STAGE_ID} already holds ml-dsa@0.5.0`);
      expect(result.stderr).toContain(
        `Reject stage ${STAGE_ID} by ID with npm 2FA, then dispatch a fresh run`,
      );
    });

    it.each([
      ["by default", {}],
      ["when the maintainer's npm tag is next", { npm_config_tag: "next" }],
      [
        "when the maintainer's npm uses another registry",
        { npm_config_registry: "https://mirror.example/" },
      ],
    ])("stops when the version is already public %s", (_, env) => {
      const { result } = inspect({ "stage list": stages() }, { registry: published, env });

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/ml-dsa@0\.5\.0 is already public\. Never publish it again/);
    });

    it("revalidates cached registry data for every read", () => {
      const { fixture } = inspect({ "stage list": stages() }, { registry: published });

      const reads = fixture.calls().map((call) => call.args);
      expect(reads).toHaveLength(2);
      for (const args of reads) {
        expect(args).toEqual(expect.arrayContaining(["--prefer-online", "--offline=false"]));
      }
    });

    it("clears a version the public registry does not hold yet", () => {
      const { result } = inspect(
        { "stage list": stages() },
        { registry: { versions: ["0.4.0"], distTags: { latest: "0.4.0" } } },
      );

      expect(result.status, result.stderr).toBe(0);
    });

    it("stops when the registry state is unknown", () => {
      const { result } = inspect({
        "stage list": stages(),
        view: { status: 1, stdout: JSON.stringify({ error: { code: "ETIMEDOUT" } }) },
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Cannot read the public registry/);
    });

    it("stops when pending stages cannot be listed", () => {
      const { result } = inspect({ "stage list": { status: 1 } });

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/Cannot list pending stages/);
    });
  },
);
