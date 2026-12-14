import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["test/package/install.ts"],
  },
});
