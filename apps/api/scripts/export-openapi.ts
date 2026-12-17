// Writes apps/api/openapi.json from the contract routes. Run `make schemas` after an intended route change;
// tests/contract/openapi.test.ts fails until you do.
import { writeFileSync } from "node:fs";
import { buildOpenApi } from "../src/openapi.js";

const path = new URL("../openapi.json", import.meta.url);
writeFileSync(path, `${JSON.stringify(buildOpenApi(), null, 2)}\n`);
console.log("wrote apps/api/openapi.json");
