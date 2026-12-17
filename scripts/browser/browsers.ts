// Opens the procedure in an installed macOS browser: Google Chrome, Firefox and Safari as the
// benchmark does, and also Chrome for Testing, the usual source of older Chrome majors on macOS.
// It starts Chrome and Firefox itself, so that a browser that cannot start leaves no profile.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { accessSync, constants, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findBrowser } from "../benchmark/browsers.ts";
import type { Open } from "../benchmark/server.ts";

const CHROME_FOR_TESTING = "com.google.chrome.for.testing";

// The benchmark's settings for a new profile, which it does not export.
const CHROME_ARGUMENTS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
];
const FIREFOX_PREFERENCES = `user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);
user_pref("termsofuse.bypassNotification", true);
`;

/** Reads one key from the Info.plist of an application. */
const info = (application: string, key: string) =>
  execFileSync("plutil", ["-extract", key, "raw", join(application, "Contents", "Info.plist")], {
    encoding: "utf8",
  }).trim();

/**
 * Starts `executable` with a new profile in `profile` and the URL last. Throws before creating the
 * profile if the executable is missing or cannot run. Closing ends the process and removes the
 * profile, as does a failed start.
 */
function launch(
  executable: string,
  profile: string,
  launchArguments: readonly string[],
  files: Readonly<Record<string, string>> = {},
): Open {
  return (url) => {
    accessSync(executable, constants.X_OK);
    mkdirSync(profile);
    const removeProfile = () =>
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(profile, name), content);
    }
    const child = spawn(executable, [...launchArguments, url], { stdio: "ignore" });
    child.once("error", (error) => {
      console.error(`${executable} did not start: ${String(error)}`);
      removeProfile();
    });
    return async () => {
      if (child.exitCode === null && child.kill()) {
        await once(child, "exit");
      }
      removeProfile();
    };
  };
}

/**
 * Labels the browser at `application` and opens pages in it. Chrome and Firefox get a new profile
 * in a directory that only this call uses. Opening creates it and closing removes it.
 */
export function openBrowser(application: string): { label: string; open: Open } {
  const profile = join(tmpdir(), `ml-dsa-browser-profile-${randomUUID()}`);
  const executable = join(
    application,
    "Contents",
    "MacOS",
    info(application, "CFBundleExecutable"),
  );
  const chrome = launch(executable, profile, [...CHROME_ARGUMENTS, `--user-data-dir=${profile}`]);
  if (info(application, "CFBundleIdentifier") === CHROME_FOR_TESTING) {
    const version = info(application, "CFBundleShortVersionString");
    return { label: `Chrome for Testing ${version}`, open: chrome };
  }
  // Checks the application and gives its name and version. Safari has no profile to create.
  const { name, version, open } = findBrowser(application, profile);
  const label = `${name} ${version}`;
  switch (name) {
    case "Chrome":
      return { label, open: chrome };
    case "Firefox":
      return {
        label,
        open: launch(executable, profile, ["-no-remote", "-profile", profile], {
          "user.js": FIREFOX_PREFERENCES,
        }),
      };
    default:
      return { label, open };
  }
}
