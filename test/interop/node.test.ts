import { EXPORT_NAMES, freshPackage } from "../package/load.ts";
import { requiresNative } from "./required.ts";
import { testInterop } from "./suite.ts";
import { runCheck } from "./webcrypto.ts";

const installed = await freshPackage();
const { node } = process.versions;

testInterop(`Node.js ${node}`, requiresNative(node), (set, check, required) =>
  runCheck({ set, check, mlDsa: installed[EXPORT_NAMES[set]], subtle: crypto.subtle, required }),
);
