// Rebuilds the embedded WebAssembly module in the pinned WASI SDK image.
//
//   node scripts/wasm/main.ts build    regenerate src/generated/mldsa-wasm.ts
//   node scripts/wasm/main.ts verify   rebuild and compare with the committed bytes
//
// Both require the submodule at the pinned commit and clean build inputs.
// Set DOCKER to choose the container CLI (default: docker, else podman).
import {
  spawnSync,
  type SpawnSyncOptionsWithBufferEncoding,
  type SpawnSyncReturns,
} from "node:child_process";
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
  checkModule,
  renderReference,
  verifyReference,
} from "./module.ts";

const root = resolve(import.meta.dirname, "../..");
const BUILD_INPUTS = [".gitmodules", UPSTREAM_PATH, "scripts/wasm", "src/workspace.ts"];

function run(
  command: string,
  args: string[],
  options: SpawnSyncOptionsWithBufferEncoding = {},
): SpawnSyncReturns<Buffer<ArrayBuffer>> {
  const result = spawnSync(command, args, {
    cwd: root,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "inherit"],
    ...options,
  });
  // Captured stderr is still shown, also when the command fails.
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} exited with status ${result.status}`);
  }
  return result;
}

const text = (command: string, args: string[]) =>
  run(command, args).stdout.toString("utf8").trimEnd();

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
  const docker = process.env["DOCKER"];
  if (docker) {
    return docker;
  }
  return spawnSync("docker", ["--version"], { stdio: "ignore" }).error ? "podman" : "docker";
}

function imagePlatform(docker: string): string {
  const inspect = spawnSync(
    docker,
    ["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", IMAGE],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return inspect.status === 0 ? inspect.stdout.trimEnd() : "";
}

// The digest pins the image, so a local linux/amd64 copy needs no pull. The build
// container runs with --pull never, so this is the only place that pulls.
function prepareImage(docker: string): void {
  if (imagePlatform(docker) === PLATFORM) {
    return;
  }
  run(docker, ["pull", "--platform", PLATFORM, IMAGE], { stdio: ["ignore", "inherit", "inherit"] });
  const platform = imagePlatform(docker);
  if (platform !== PLATFORM) {
    throw new Error(`${IMAGE} is ${platform || "missing"}, expected ${PLATFORM}`);
  }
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
  ]).stdout;
  const script = readFileSync(join(root, "scripts/wasm/build.sh"), "utf8");
  console.error(`Building in ${IMAGE} (${PLATFORM})`);
  const { stdout, stderr } = run(
    docker,
    [
      "run",
      "-i",
      "--rm",
      "--pull",
      "never",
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
    { input: source, stdio: ["pipe", "pipe", "pipe"] },
  );
  // build.sh prints the tool versions to stderr before compiling.
  const log = stderr.toString("utf8");
  const missing = TOOL_VERSIONS.filter((version) => !log.includes(version));
  if (missing.length > 0) {
    throw new Error(`toolchain does not report ${missing.join(", ")}`);
  }
  return stdout;
}

const command = process.argv[2];
if (command !== "build" && command !== "verify") {
  console.error("usage: node scripts/wasm/main.ts build|verify");
  process.exit(2);
}

const referencePath = join(root, REFERENCE_PATH);

checkInputs();
const docker = containerCli();
prepareImage(docker);
const bytes = buildModule(docker);
const output = join(mkdtempSync(join(tmpdir(), "mldsa-wasm-")), "mldsa.wasm");
writeFileSync(output, bytes);
console.error(`Rebuilt module: ${output}`);
const layout = checkModule(bytes);
console.log(JSON.stringify({ bytes: bytes.length, ...layout }, null, 2));

if (command === "build") {
  mkdirSync(dirname(referencePath), { recursive: true });
  writeFileSync(referencePath, renderReference(bytes));
  console.log(`Wrote ${REFERENCE_PATH}`);
} else {
  verifyReference(bytes, referencePath);
  console.log(`${REFERENCE_PATH} matches the rebuilt module`);
}
