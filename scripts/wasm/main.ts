// Rebuilds the embedded WebAssembly module in the pinned WASI SDK image.
//
//   node scripts/wasm/main.ts build    regenerate src/generated/mldsa-wasm.ts
//   node scripts/wasm/main.ts verify   rebuild and compare with the committed bytes
//
// Both require the submodule at the pinned commit and clean build inputs.
// Set DOCKER to choose the container CLI (default: docker, else podman).
import { spawnSync, type SpawnSyncOptionsWithBufferEncoding } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  IMAGE,
  MEMORY_PAGES,
  PLATFORM,
  REFERENCE_PATH,
  STACK_SIZE,
  TOOL_VERSIONS,
  UPSTREAM_COMMIT,
  UPSTREAM_PATH,
  assertSameBytes,
  checkModule,
  renderReference,
} from "./module.ts";

const root = resolve(import.meta.dirname, "../..");
const BUILD_INPUTS = [".gitmodules", UPSTREAM_PATH, "scripts/wasm"];

function run(
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithBufferEncoding = {},
): Buffer<ArrayBuffer> {
  const result = spawnSync(command, args, {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "inherit"],
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} exited with status ${result.status}`);
  }
  return result.stdout;
}

const text = (command: string, args: string[]) => run(command, args).toString("utf8").trimEnd();

function checkInputs(): void {
  const submodule = text("git", ["submodule", "status", "--", UPSTREAM_PATH]);
  if (!submodule.startsWith(` ${UPSTREAM_COMMIT} `)) {
    throw new Error(
      `${UPSTREAM_PATH} must be initialized at ${UPSTREAM_COMMIT}: "${submodule}"\n` +
        "Run: git submodule update --init vendor/mldsa-native",
    );
  }
  const dirty = text("git", [
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    ...BUILD_INPUTS,
  ]);
  if (dirty !== "") {
    throw new Error(`build inputs have local changes:\n${dirty}`);
  }
}

function containerCli(): string {
  if (process.env.DOCKER) {
    return process.env.DOCKER;
  }
  return spawnSync("docker", ["--version"], { stdio: "ignore" }).error ? "podman" : "docker";
}

function prepareImage(docker: string): void {
  run(docker, ["pull", "--platform", PLATFORM, IMAGE], { stdio: ["ignore", "inherit", "inherit"] });
  const platform = text(docker, [
    "image",
    "inspect",
    "--format",
    "{{.Os}}/{{.Architecture}}",
    IMAGE,
  ]);
  if (platform !== PLATFORM) {
    throw new Error(`${IMAGE} is ${platform}, expected ${PLATFORM}`);
  }
  const versions = text(docker, [
    "run",
    "--rm",
    "--platform",
    PLATFORM,
    "--network",
    "none",
    IMAGE,
    "sh",
    "-c",
    "/opt/wasi-sdk/bin/clang --version && /opt/wasi-sdk/bin/wasm-ld --version && cat /opt/wasi-sdk/VERSION",
  ]);
  const missing = TOOL_VERSIONS.filter((version) => !versions.includes(version));
  if (missing.length > 0) {
    throw new Error(`toolchain does not report ${missing.join(", ")}:\n${versions}`);
  }
  console.error(versions);
}

function buildModule(docker: string): Uint8Array<ArrayBuffer> {
  const source = run("git", [
    "-C",
    UPSTREAM_PATH,
    "archive",
    "--format=tar",
    UPSTREAM_COMMIT,
    "--",
    "mldsa",
  ]);
  const script = readFileSync(join(root, "scripts/wasm/build.sh"), "utf8");
  console.error(`Building in ${IMAGE} (${PLATFORM})`);
  return run(
    docker,
    [
      "run",
      "-i",
      "--rm",
      "--platform",
      PLATFORM,
      "--network",
      "none",
      "--env",
      `STACK_SIZE=${STACK_SIZE}`,
      "--env",
      `MEMORY_PAGES=${MEMORY_PAGES}`,
      IMAGE,
      "bash",
      "-c",
      script,
      "build.sh",
    ],
    { input: source },
  );
}

const command = process.argv[2];
if (command !== "build" && command !== "verify") {
  console.error("usage: node scripts/wasm/main.ts build|verify");
  process.exit(2);
}

const referencePath = join(root, REFERENCE_PATH);
const reference =
  command === "verify"
    ? {
        text: readFileSync(referencePath, "utf8"),
        bytes: Buffer.from(
          (await import("../../src/generated/mldsa-wasm.ts")).mldsaWasmBase64,
          "base64",
        ),
      }
    : undefined;

checkInputs();
const docker = containerCli();
prepareImage(docker);
const bytes = buildModule(docker);
const output = join(mkdtempSync(join(tmpdir(), "mldsa-wasm-")), "mldsa.wasm");
writeFileSync(output, bytes);
console.error(`Rebuilt module: ${output}`);
const layout = checkModule(bytes);
console.log(JSON.stringify({ bytes: bytes.length, ...layout }, null, 2));

if (reference === undefined) {
  mkdirSync(dirname(referencePath), { recursive: true });
  writeFileSync(referencePath, renderReference(bytes));
  console.log(`Wrote ${REFERENCE_PATH}`);
} else {
  assertSameBytes(bytes, reference.bytes);
  if (reference.text !== renderReference(bytes)) {
    throw new Error(`${REFERENCE_PATH} differs from the generated text; run npm run build:wasm`);
  }
  console.log(`${REFERENCE_PATH} matches the rebuilt module`);
}
