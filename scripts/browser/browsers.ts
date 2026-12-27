// Opens the procedure in an installed macOS browser: Google Chrome, Firefox and Safari as the
// benchmark does, and also Chrome for Testing, the usual source of older Chrome majors on macOS.
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CHROME_ARGUMENTS, findBrowser, info, withNewProfile } from "../benchmark/browsers.ts";
import type { Open } from "../benchmark/server.ts";

/**
 * Labels the browser at `application` and opens pages in it. Chrome and Firefox get a new profile
 * in a directory that only this call uses. Opening creates it and closing removes it.
 */
export function openBrowser(application: string): { label: string; open: Open } {
  const profile = join(tmpdir(), `ml-dsa-browser-profile-${randomUUID()}`);
  if (info(application, "CFBundleIdentifier") === "com.google.chrome.for.testing") {
    return {
      label: `Chrome for Testing ${info(application, "CFBundleShortVersionString")}`,
      open: withNewProfile(application, profile, [
        ...CHROME_ARGUMENTS,
        `--user-data-dir=${profile}`,
      ]),
    };
  }
  const { name, version, open } = findBrowser(application, profile);
  return { label: `${name} ${version}`, open };
}
