// Writes the distributed package: dist/index.js, one self-contained ES module with the
// embedded WebAssembly, and dist/index.d.ts, its declarations.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { build } from "rolldown";

const root = join(import.meta.dirname, "..", "..");
const dist = join(root, "dist");
const declarations = join(root, ".tmp", "declarations");

rmSync(dist, { recursive: true, force: true });
rmSync(declarations, { recursive: true, force: true });
mkdirSync(dist);

await build({
  cwd: root,
  input: "src/index.ts",
  platform: "neutral",
  transform: { target: "es2022" },
  output: { file: join(dist, "index.js"), format: "esm" },
});

// The build config compiles the sources without Node.js types, as consumers do.
execFileSync(
  process.execPath,
  [join(root, "node_modules", "typescript", "bin", "tsc"), "--project", "tsconfig.build.json"],
  { cwd: root, stdio: "inherit" },
);
const types = join(declarations, "index.d.ts");
// The root declarations must stand alone, as the root module does.
if (/^\s*(import|export .* from)\b/m.test(readFileSync(types, "utf8"))) {
  throw new Error(`${types} refers to other modules`);
}
copyFileSync(types, join(dist, "index.d.ts"));
