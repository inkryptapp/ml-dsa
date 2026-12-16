// Checks the code examples and links of the README inside the installed tarball, so that the
// README cannot drift from the package it ships with.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, inject, test } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const consumerDir = inject("consumerDir");
const installed = join(consumerDir, "node_modules", "ml-dsa");
const examplesDir = join(consumerDir, "readme");
const readme = readFileSync(join(installed, "README.md"), "utf8");

/** Each `ts` example is a complete Node.js program. Each `js` example needs a browser. */
const examples = [...readme.matchAll(/^```(ts|js)\n([^]*?)^```$/gm)].map(
  ([, language = "", code = ""], index) => ({ file: `example-${index + 1}.${language}`, code }),
);
/** The script of a web page is the only example that runs with the DOM. */
const isPage = ({ code }: { code: string }): boolean => code.startsWith("// page.js\n");
const programs = examples.filter(({ file }) => file.endsWith(".ts"));

mkdirSync(examplesDir, { recursive: true });
for (const { file, code } of examples) {
  writeFileSync(join(examplesDir, file), code);
}

/** The anchors that GitHub and npm give the headings of a Markdown document. */
const anchors = (markdown: string): string[] =>
  [...markdown.matchAll(/^#+ (.+)$/gm)].map(([, heading = ""]) =>
    heading
      .toLowerCase()
      .replaceAll(/[^\w\- ]/g, "")
      .replaceAll(" ", "-"),
  );

/** Runs Node.js on an example or a tool. A failure shows everything the program printed. */
function run(...args: string[]): string {
  const options = { cwd: examplesDir, encoding: "utf8" } as const;
  const { status, stdout, stderr } = spawnSync(process.execPath, args, options);
  if (status !== 0) {
    throw new Error(`${args.join(" ")} exited with ${status}\n${stdout}${stderr}`);
  }
  return stdout;
}

describe("README of the installed tarball", () => {
  test.each([
    ["DOM", examples.filter(isPage)],
    ["WebWorker", examples.filter((example) => !isPage(example))],
  ])("has examples that type-check with the %s library", (library, checked) => {
    const config = `tsconfig.${library}.json`;
    writeFileSync(
      join(examplesDir, config),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          exactOptionalPropertyTypes: true,
          noUncheckedIndexedAccess: true,
          checkJs: true,
          target: "ES2022",
          lib: ["ES2022", "ES2024.ArrayBuffer", library],
          types: ["node"],
          typeRoots: [join(root, "node_modules", "@types")],
          module: "nodenext",
          noEmit: true,
          // The URL from which the browser examples load a copy of dist/index.js.
          paths: { "/assets/ml-dsa.js": ["../node_modules/ml-dsa/dist/index.d.ts"] },
        },
        files: checked.map(({ file }) => file),
      }),
    );

    const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
    expect(checked).not.toEqual([]);
    expect(run(tsc, "--project", config)).toBe("");
  });

  test.each(programs)("has a program $file that prints its documented output", ({ file, code }) => {
    // The examples document a printed value as `console.log(...); // value`.
    const documented = [...code.matchAll(/\); \/\/ (.+)$/gm)].map(([, value]) => value);

    expect(documented).toHaveLength(code.split("console.log(").length - 1);
    expect(documented).not.toEqual([]);
    expect(run(file).trimEnd().split("\n")).toEqual(documented);
  });

  test("links only to files and headings that exist", () => {
    const repository = "https://github.com/inkryptapp/ml-dsa/blob/main/";
    const links = [...readme.matchAll(/\]\(([^)]+)\)/g)].map(([, target = ""]) => target);
    const checked = links.filter((link) => link.startsWith(repository) || !/^\w+:/.test(link));
    const broken = checked.filter((link) => {
      const [path = "", anchor] = link.replace(repository, "").split("#");
      // Other relative links must work from the installed package, which has no docs directory.
      const file = join(link.startsWith(repository) ? root : installed, path || "README.md");
      return (
        !existsSync(file) ||
        (anchor !== undefined && !anchors(readFileSync(file, "utf8")).includes(anchor))
      );
    });

    expect(checked).not.toEqual([]);
    expect(broken).toEqual([]);
  });
});
