import request from "supertest";
import { expect, it, vi } from "vitest";
import { timeEntries, users } from "@shared/schema/timeclock";
import { easternDateTime } from "@shared/timeclock/payroll-period";
import { leadingWorkTag, workTypes } from "@shared/timeclock/work-type";
import { closingNotes } from "../../server/timeclock/storage";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

const date = "2025-02-06";
const at = (time: string) => easternDateTime(date, time);
const out = "/api/timeclock/time-entries/clock-out";
const change = "/api/timeclock/time-entries/switch";

it("only changes explicit leading work tags, preserves original text and never infers from free text", () => {
  const source = { locationType: "on-site", notes: "  [Project Management]\nRoom 1  \nRoom 2" };
  expect(closingNotes(source)).toBe(source.notes);
  expect(closingNotes(source, "[pm] updated")).toBe(source.notes + "\nupdated");
  expect(closingNotes(source, "Done", { expected: "pm", selected: "training" }))
    .toBe("  [training]\nRoom 1  \nRoom 2\nDone");
  expect(closingNotes(source, undefined, { expected: "pm", selected: null })).toBe("  \nRoom 1  \nRoom 2");
  expect(closingNotes({ ...source, notes: null }, "[installation] Fitted", { expected: null, selected: "installation" }))
    .toBe("[installation] Fitted");
  for (const notes of ["Installed", "Check [pm]", "[unknown]", "[pm]next", "[constructor]", "[__proto__]"]) {
    expect(leadingWorkTag(notes)).toBeNull();
    expect(closingNotes({ ...source, notes })).toBe(notes);
  }
  for (const key of Object.keys(workTypes)) expect(leadingWorkTag("[" + key + "]")?.key).toBe(key);
});

it("tags only the closing entry on switch and on clock-out, with genuine break minutes and unchanged MCP details", async () => {
  await resetDb();
  const tech = await createUser({ email: "worker@example.com", role: "technician" });
  const worker = await loggedIn(tech.email);
  const boss = await createUser({ email: "manager@example.com", role: "admin" });
  const admin = await loggedIn(boss.email);
  const mint = async (id: string) => "Bearer " + (await admin.post("/api/admin/tokens").send({
    name: "Work type", userId: id, scopes: ["timeclock:read", "timeclock:write"],
  }).expect(201)).body.token;
  const allowed = await mint(boss.id), denied = await mint(tech.id);
  const [person] = await db.insert(users).values({
    coreUserId: tech.id, firstName: "Test", lastName: "Tech", username: "test", notifyClockEvents: false,
  }).returning();
  const [active] = await db.insert(timeEntries).values({
    userId: person.id, locationType: "on-site", clockInTime: at("08:00"), breakMinutes: 3,
    notes: "Rack check", breakStartTime: at("12:50"),
  }).returning();
  const input = { currentEntryId: active.id, locationType: "remote", previousNotes: "Room 2",
    workTypeChange: { expected: null, selected: "installation" }, notes: "[project management] Call" };
  await request(app).post(change).set("Authorization", denied).send(input).expect(403);
  await worker.post(change).send({ ...input, workTypeChange: { expected: null, selected: "invented" } }).expect(400);
  await worker.post(change).send({ ...input, workTypeChange: { expected: "pm", selected: "addition" } }).expect(409);
  vi.useFakeTimers({ toFake: ["Date"], now: at("13:00") });
  try {
    const result = (await worker.post(change).send(input).expect(200)).body;
    expect(result.previousEntry).toMatchObject({ notes: "[installation] Rack check\nRoom 2", breakMinutes: 13 });
    expect(result.entry.clockInTime).toBe(result.previousEntry.clockOutTime);
    expect(result.entry).toMatchObject({ notes: "[project management] Call", breakMinutes: 0 });
    vi.setSystemTime(at("18:00"));
    const close = { currentEntryId: result.entry.id, workTypeChange: { expected: "pm", selected: "programming" },
      notes: "Changed settings", paidLunch: { date, start: "12:00", minutes: 20, expectedVersion: 0 } };
    await request(app).post(out).set("Authorization", denied).send(close).expect(403);
    await worker.post(out).send({ ...close, workTypeChange: { expected: null, selected: "pm" } }).expect(409);
    await worker.post(out).send({ ...close, notes: "[addition] other" }).expect(400);
    const closed = (await worker.post(out).send(close).expect(200)).body;
    expect(closed).toMatchObject({ notes: "[programming] Call\nChanged settings", breakMinutes: 0 });
  } finally { vi.useRealTimers(); }
  const report = (auth: string) => request(app).post("/api/agent/tools/timeclock_get_time_entries_detailed")
    .set("Authorization", auth).send({ start: date, end: date, userId: person.id });
  await report(denied).expect(403);
  const entries = (await report(allowed).expect(200)).body.result.entries;
  expect(entries.map((e: { notes: string }) => e.notes).sort()).toEqual([
    "[installation] Rack check\nRoom 2", "[programming] Call\nChanged settings",
  ]);
  for (const locationType of ["drive", "remote"]) {
    const [next] = await db.insert(timeEntries).values({
      userId: person.id, locationType, notes: "Existing", clockInTime: new Date(Date.now() - 600_000),
    }).returning();
    const workTypeChange = { expected: null, selected: "training" };
    const end = { currentEntryId: next.id, notes: "Additional" };
    if (locationType === "drive") await worker.post(out).send({ ...end, workTypeChange }).expect(400);
    const response = await worker.post(out).send(locationType === "drive" ? end : { ...end, workTypeChange }).expect(200);
    expect(response.body.notes).toBe((locationType === "drive" ? "" : "[training] ") + "Existing\nAdditional");
  }
});
