// Posts to the procedure's server directly, in place of a browser.
import { request } from "node:http";

import { expect, test } from "vitest";

import type { Open } from "../../scripts/benchmark/server.ts";
import { PAGES } from "../../scripts/browser/model.ts";
import { collectReports } from "../../scripts/browser/server.ts";

const site = { packageModule: "" };

/** The body that the page with the policies of `PAGES[index]` posts. */
const report = (index: number) =>
  JSON.stringify({ ...PAGES[index], userAgent: "Example", contexts: [] });

/** Posts a report as the page at `url` would, and resolves with the status and the reply. */
async function post(url: string, body: string, origin = new URL(url).origin) {
  const response = await fetch(new URL("/report", url), {
    method: "POST",
    body,
    headers: { origin },
  });
  return `${response.status} ${await response.text()}`;
}

test("accepts each page once, in order, and only from its own origin", async () => {
  const replies: string[] = [];
  let posted = Promise.resolve();
  const open: Open = (url) => {
    posted = (async () => {
      replies.push(await post(url, report(1)));
      replies.push(await post(url, report(0), "http://example.com"));
      replies.push(await post(url, "{"));
      replies.push(await post(url, report(0)));
      // A second tab of the first page.
      replies.push(await post(url, report(0)));
      replies.push(await post(url, report(1)));
    })();
    return async () => {};
  };

  const { pages } = await collectReports(site, open);
  await posted;

  expect(replies).toEqual([
    "409 ",
    "403 ",
    "400 ",
    "200 /?page=blocking&workers=permitting",
    "409 ",
    "200 ",
  ]);
  expect(pages.map(({ page, workers }) => ({ page, workers }))).toEqual(PAGES);
});

test("stops the server and keeps the error if the browser does not open", async () => {
  let served = "";
  const open: Open = (url) => {
    served = url;
    throw new Error("no such browser");
  };

  await expect(collectReports(site, open)).rejects.toThrow("no such browser");
  await expect(fetch(served)).rejects.toThrow();
});

test("stops the server and keeps the reports if the browser does not close", async () => {
  let served = "";
  const open: Open = (url) => {
    served = url;
    void post(url, report(0)).then(() => post(url, report(1)));
    return () => Promise.reject(new Error("profile in use"));
  };

  expect(await collectReports(site, open)).toMatchObject({ pages: PAGES, stopped: null });
  await expect(fetch(served)).rejects.toThrow();
});

test("stops the server and keeps what arrived if the opened browser never asks for the page", async () => {
  let served = "";
  const open: Open = (url) => {
    served = url;
    return async () => {};
  };

  expect(await collectReports(site, open, { startupMs: 100 })).toEqual({
    pages: [],
    requests: [],
    stopped: "no request for 100 ms after 0 reports",
  });
  await expect(fetch(served)).rejects.toThrow();
});

test("stops the server and keeps the first page if the second never reports", async () => {
  let served = "";
  const open: Open = (url) => {
    served = url;
    void post(url, report(0));
    return async () => {};
  };

  const collected = await collectReports(site, open, { silenceMs: 100 });

  expect(collected).toMatchObject({
    pages: [PAGES[0]],
    requests: ["/report"],
    stopped: "no request for 100 ms after 1 reports",
  });
  await expect(fetch(served)).rejects.toThrow();
});

test("treats an upload that breaks off as a missing report", async () => {
  const open: Open = (url) => {
    const upload = request(new URL("/report", url), {
      method: "POST",
      headers: { origin: new URL(url).origin, "content-length": "1000" },
    });
    upload.on("error", () => {});
    upload.write(report(0).slice(0, 10), () => upload.destroy());
    return async () => {};
  };

  expect(await collectReports(site, open, { silenceMs: 200 })).toEqual({
    pages: [],
    requests: ["/report"],
    stopped: "no request for 200 ms after 0 reports",
  });
});
