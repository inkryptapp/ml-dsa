// Confirms a release dispatch before the release tarball is built.
//
//   node scripts/release/confirm.ts
//
// Run from the checkout of the run SHA. Stops unless the run is a maintainer dispatch of the
// release workflow on main at the reviewed release commit, the commit's package.json carries the
// version being released, the maintainer supplied the release evidence and the Node.js and npm
// versions can stage the release.
import { readFileSync } from "node:fs";

import { PACKAGE, Stop, checkTooling, confirmDispatch, get, main, parseJson } from "./release.ts";

await main(() => {
  const dispatch = confirmDispatch(process.env);
  const manifest = parseJson(readFileSync("package.json", "utf8"));
  const id = `${String(get(manifest, "name"))}@${String(get(manifest, "version"))}`;
  if (id !== `${PACKAGE}@${dispatch.version}`) {
    throw new Stop([`package.json has ${id}, not ${PACKAGE}@${dispatch.version}`]);
  }
  const tooling = checkTooling(process.env);
  console.log(`Node.js ${tooling.node} and npm ${tooling.npm} can stage the release`);
  console.log(`Releasing ${id} from ${dispatch.commit} in run ${dispatch.run.url}`);
});
