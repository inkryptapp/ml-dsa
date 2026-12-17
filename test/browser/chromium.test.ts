import { chromium } from "playwright";

import { testEngine } from "./suite.ts";

testEngine(chromium);
