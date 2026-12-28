// Bundles the core into one classic script, so that the prototype opens by double-click.
// Run: node build.ts
import { join } from "node:path";

import { build } from "rolldown";

await build({
  input: join(import.meta.dirname, "demo.ts"),
  platform: "browser",
  output: {
    file: join(import.meta.dirname, "..", "core.js"),
    format: "iife",
    name: "_",
    minify: true,
  },
});
