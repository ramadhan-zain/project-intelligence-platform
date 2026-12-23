#!/usr/bin/env node
// `pip-sync` entry point (T-049); see index.ts.
import { processIo, run } from "./index.js";

process.exitCode = await run(process.argv.slice(2), processIo());
