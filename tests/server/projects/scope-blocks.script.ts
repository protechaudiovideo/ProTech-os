// Run with: npx tsx tests/scope-blocks.test.ts
import assert from "node:assert/strict";
import { parseScopeBlocks } from "@shared/projects/scope-blocks";

const gleeton = [
  "Scope of Work – Patrick Gleeton", "", "Whole-Home Network & Wi-Fi System", "", "Project Overview", "",
  "ProTech Audio & Video will provide a comprehensive network and Wi-Fi upgrade for the residence.", "",
  "Network & Wi-Fi", "", "Wireless coverage will be provided in the following areas:", "", "Basement", "",
  "Dedicated wireless coverage for the lower-level living areas and the equipment space.", "",
  "Project Outcome", "", "All equipment will be cleanly installed, organized, programmed, tested, and prepared for convenient everyday use.",
].join("\n");
const g = parseScopeBlocks(gleeton);
assert.deepEqual(g[0], { kind: "title", text: "Scope of Work – Patrick Gleeton" });
const gHeads = g.filter((b) => b.kind === "heading").map((b: any) => b.text);
assert.deepEqual(gHeads, ["Whole-Home Network & Wi-Fi System", "Project Overview", "Network & Wi-Fi", "Basement", "Project Outcome"]);
assert.equal(g.filter((b) => b.kind === "bullets").reduce((n, b: any) => n + b.items.length, 0), 4);

const cardone = [
  "Scope of Work – Ryan Cardone", "", "Audio, Video, Network & Surveillance, 117 Queen St, Philadelphia PA 19147", "",
  "Project Overview", "", "This project covers the installation.", "", "Room-by-Room Scope", "", "Workshop", "",
  "Audio, network, and access control devices are installed.", "", "Second Floor Hall", "", "Includes an AI speaker with a flush-mount kit.",
].join("\n");
const c = parseScopeBlocks(cardone);
assert.deepEqual(c.filter((b) => b.kind === "heading").map((b: any) => b.text),
  ["Audio, Video, Network & Surveillance, 117 Queen St, Philadelphia PA 19147", "Project Overview", "Room-by-Room Scope", "Workshop", "Second Floor Hall"]);

// Plain list items after a lead-in stay bullets, not headers.
const list = parseScopeBlocks("Network Infrastructure\n\nThe system will include:\n\nOne cable modem\n\nOne multi-gigabit router\n\nLiving Room Audio and Video\n\nA TV will be mounted.");
assert.deepEqual(list.filter((b) => b.kind === "heading").map((b: any) => b.text), ["Living Room Audio and Video"]);

// Words are never changed: every non-empty input line appears verbatim in the output.
for (const text of [gleeton, cardone]) {
  const out = parseScopeBlocks(text).flatMap((b: any) => ("text" in b ? [b.text] : b.items));
  assert.deepEqual(out, text.split("\n").map((l) => l.trim()).filter(Boolean));
}
console.log("scope-blocks tests passed");
