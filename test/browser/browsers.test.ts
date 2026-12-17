// Uses fake application bundles whose executable is a shell script, so no browser starts. plutil
// reads them only on macOS.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, expect, test, vi } from "vitest";

import { openBrowser } from "../../scripts/browser/browsers.ts";

const work = mkdtempSync(join(tmpdir(), "ml-dsa-browsers-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/**
 * Writes an application bundle with the Info.plist keys that the procedure reads. Its executable
 * appends its arguments to `<work>/<name>.arguments` and waits.
 */
function application(name: string, identifier: string, version: string): string {
  const contents = join(work, `${name}.app`, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  writeFileSync(
    join(contents, "MacOS", name),
    `#!/bin/sh\nprintf '%s\\n' "$@" >> '${join(work, `${name}.arguments`)}'\nexec sleep 30\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(contents, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${identifier}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleExecutable</key><string>${name}</string>
</dict></plist>
`,
  );
  return join(work, `${name}.app`);
}

const onMac = process.platform === "darwin";

test.runIf(onMac)("labels Chrome for Testing apart from Google Chrome", () => {
  // The identifier in the Info.plist of Chrome for Testing 148 to 160 for macOS.
  const testing = application(
    "Google Chrome for Testing",
    "com.google.chrome.for.testing",
    "148.0.7778.96",
  );
  const chrome = application("Google Chrome", "com.google.Chrome", "160.0.8195.19");

  expect(openBrowser(testing).label).toBe("Chrome for Testing 148.0.7778.96");
  expect(openBrowser(chrome).label).toBe("Chrome 160.0.8195.19");
});

test.runIf(onMac)("refuses other browsers, such as the WebKit build of Playwright", () => {
  const playwright = application("Playwright", "org.webkit.Playwright", "26.0");

  expect(() => openBrowser(playwright)).toThrow(/only Google Chrome/);
});

test.runIf(onMac).for([
  ["Google Chrome", "com.google.Chrome"],
  ["Google Chrome for Testing", "com.google.chrome.for.testing"],
] as const)(
  "gives each run of %s its own new profile and removes only that one",
  async ([name, id]) => {
    const app = application(name, id, "1.0");
    const unrelated = join(work, "profile", "keep");
    mkdirSync(unrelated, { recursive: true });

    const closers = [openBrowser(app), openBrowser(app)].map(({ open }) => open("about:blank"));
    const profiles = () =>
      (existsSync(join(work, `${name}.arguments`))
        ? readFileSync(join(work, `${name}.arguments`), "utf8").split("\n")
        : []
      ).flatMap((line) => (line.startsWith("--user-data-dir=") ? [line.slice(16)] : []));
    await vi.waitFor(() => expect(profiles()).toHaveLength(2));
    const [first, second] = profiles();

    expect(first).not.toBe(second);
    expect([first, second].every((profile) => profile !== undefined && existsSync(profile))).toBe(
      true,
    );
    await Promise.all(closers.map((close) => close()));
    expect([first, second].some((profile) => profile !== undefined && existsSync(profile))).toBe(
      false,
    );
    expect(existsSync(unrelated)).toBe(true);
  },
);

test.runIf(onMac).for([
  ["Google Chrome", "com.google.Chrome"],
  ["Google Chrome for Testing", "com.google.chrome.for.testing"],
  ["Firefox", "org.mozilla.firefox"],
] as const)("reports a %s that cannot start and leaves no profile", ([name, id]) => {
  const app = application(`Broken ${name}`, id, "1.0");
  chmodSync(join(app, "Contents", "MacOS", `Broken ${name}`), 0o644);
  const profiles = () =>
    readdirSync(tmpdir()).filter((entry) => entry.startsWith("ml-dsa-browser-profile-"));
  const before = profiles();

  expect(() => openBrowser(app).open("about:blank")).toThrow(/EACCES/);
  expect(profiles()).toEqual(before);
});
