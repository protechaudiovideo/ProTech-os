// Run with: npx tsx tests/no-auto-items.test.ts
// Ben 12/7: never add parts or materials that are not D-Tools proposal or
// change-order lines. Source-level guard that the automatic placeholder insert
// in the D-Tools import and the startup demo seed stay removed.
import assert from "node:assert/strict";
import fs from "node:fs";

const dtoolsImport = fs.readFileSync("server/projects/dtools-import.ts", "utf8");
const routes = fs.readFileSync("server/projects/routes.ts", "utf8");

const insertStart = dtoolsImport.indexOf("async function insertDToolsProject(");
assert.ok(insertStart >= 0, "insertDToolsProject not found");
const insertBody = dtoolsImport.slice(insertStart, dtoolsImport.indexOf("\nfunction snapshotValues", insertStart));

assert.ok(!insertBody.includes("[Add "), "D-Tools import must not insert [Add ...] placeholder items");
assert.ok(!insertBody.includes("OTHER SUNDRIES"), "D-Tools import must not insert default group placeholders");
assert.ok(!/detail\.items\.length\s*===\s*0/.test(insertBody), "D-Tools import must not special-case an empty item list");
assert.equal((insertBody.match(/tx\.insert\(items\)/g) || []).length, 1, "only the real D-Tools line insert may remain");
assert.ok(insertBody.includes("Ben 12/7"), "rule comment missing");

assert.ok(!/storage\.seedDemoProject\(\)/.test(routes), "server startup must not seed demo items");

console.log("no-auto-items tests passed");
