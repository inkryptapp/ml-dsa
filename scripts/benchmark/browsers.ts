// Opens the benchmark page in an installed macOS browser, given the path of its application.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Browser } from "./run.ts";
import type { Open } from "./server.ts";

/** Reads one key from the Info.plist of an application. */
export const info = (application: string, key: string) =>
  execFileSync("plutil", ["-extract", key, "raw", join(application, "Contents", "Info.plist")], {
    encoding: "utf8",
  }).trim();

// Without these a new profile opens further tabs and a dialog over the page.
const FIREFOX_PREFERENCES = `user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);
user_pref("termsofuse.bypassNotification", true);
`;

// Keeps a new profile from downloading components during the run.
export const CHROME_ARGUMENTS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
];

/**
 * Starts a browser with an empty profile, then ends that process and removes the profile. Creates no
 * profile if the browser is missing or cannot run.
 */
export function withNewProfile(
  application: string,
  profile: string,
  launchArguments: readonly string[],
  files: Readonly<Record<string, string>> = {},
): Open {
  const executable = join(
    application,
    "Contents",
    "MacOS",
    info(application, "CFBundleExecutable"),
  );
  return (url) => {
    accessSync(executable, constants.X_OK);
    rmSync(profile, { recursive: true, force: true });
    mkdirSync(profile, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(profile, name), content);
    }
    // The browser's helper processes may still write for a moment.
    const removeProfile = () =>
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    const child = spawn(executable, [...launchArguments, url], { stdio: "ignore" });
    child.once("error", (error) => {
      removeProfile();
      // Ends the run at once, instead of waiting for a page that never opens.
      throw error;
    });
    return async () => {
      if (child.exitCode === null && child.kill()) {
        await once(child, "exit");
      }
      removeProfile();
    };
  };
}

/** Describes the browser at `application` and how to open it. `profile` is a directory to use. */
export function findBrowser(application: string, profile: string): Browser {
  const version = info(application, "CFBundleShortVersionString");
  switch (info(application, "CFBundleIdentifier")) {
    case "com.google.Chrome":
      return {
        name: "Chrome",
        version,
        launchArguments: [...CHROME_ARGUMENTS, "--user-data-dir=<new profile>"],
        open: withNewProfile(application, profile, [
          ...CHROME_ARGUMENTS,
          `--user-data-dir=${profile}`,
        ]),
      };
    case "org.mozilla.firefox":
      return {
        name: "Firefox",
        version,
        launchArguments: ["-no-remote", "-profile", "<new profile>"],
        open: withNewProfile(application, profile, ["-no-remote", "-profile", profile], {
          "user.js": FIREFOX_PREFERENCES,
        }),
      };
    case "com.apple.Safari":
      return {
        name: "Safari",
        version,
        launchArguments: [],
        // Safari has no profile option. The page opens in the running Safari and closes its tab.
        open: (url) => {
          execFileSync("open", ["-a", application, url]);
          return async () => {};
        },
      };
    default:
      throw new Error("only Google Chrome, Firefox and Safari are supported");
  }
}
