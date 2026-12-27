import request from "supertest";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiTokens, calendarBookings, customers, notifications, projects, properties } from "@shared/schema";
import { paychecks, timeEntries, users as workers } from "@shared/schema/timeclock";
import type { DispatchOptions, DispatchPlan, DispatchStop, DispatchUpdate } from "@shared/timeclock/dispatch";
import { addEasternDays, easternDateTime, getPayrollDateKey } from "@shared/timeclock/payroll-period";
import { sha256 } from "../../server/lib/crypto";
import { syncProjectDirectory } from "../../server/timeclock/project-directory";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

// These tests start AFTER human/source verification. No text interpretation,
// event monitoring, group coordinator or calendar routing is implied.
beforeEach(resetDb);
afterEach(async () => {
  expect(await db.select().from(notifications)).toEqual([]);
  expect(await db.select().from(timeEntries)).toEqual([]);
  expect(await db.select().from(paychecks)).toEqual([]);
});

const path = "/api/timeclock/dispatch";
const fixture = "ptos_" + "0".repeat(64);

async function call(name: string, args: object) {
  const { body } = await request(app).post("/mcp")
    .set("Authorization", "Bearer " + fixture).set("Accept", "application/json, text/event-stream")
    .send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "timeclock_" + name, arguments: args } })
    .expect(200);
  expect(body.error).toBeUndefined();
  return body.result;
}

async function read<T>(name: string, args: object): Promise<T> {
  const result = await call(name, args);
  expect(result.isError, result.content[0].text).not.toBe(true);
  return JSON.parse(result.content[0].text);
}

type Change = Omit<DispatchUpdate, "preview">;
async function submit(change: Change, preview: boolean) {
  const result = await read<{ stop: DispatchStop; preview: boolean; replayed: boolean }>(
    "update_dispatch", { ...change, preview });
  expect(result.preview).toBe(preview);
  return result;
}
async function save(change: Change) {
  await submit(change, true);
  return (await submit(change, false)).stop;
}
async function blocked(change: object, reason: RegExp, preview = true) {
  const result = await call("update_dispatch", { ...change, preview });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toMatch(reason);
}

const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
const sent = (stamp: string) => ({ originalAt: stamp, issuedAt: stamp });

async function technician(name: string) {
  const account = await createUser({ email: name + "@example.test", role: "technician" });
  const session = await loggedIn(account.email);
  const id: string = (await session.get("/api/timeclock/auth/me").expect(200)).body.id;
  return {
    id,
    async acknowledge({ id, revision }: DispatchStop) {
      return (await session.post(path + "/acknowledge").send({ id, revision }).expect(200)).body.acknowledgedAt;
    },
    async own() { return (await session.get(path + "?mine=true").expect(200)).body.stops as DispatchStop[]; },
  };
}

async function site(displayName: string) {
  const [client] = await db.insert(customers).values({ displayName }).returning();
  const [home] = await db.insert(properties).values({ address1: "10 " + displayName + " Rd", customerId: client.id }).returning();
  const [job] = await db.insert(projects).values({
    propertyId: home.id, customerId: client.id, name: "Install", dtoolsStage: "Deposit Paid",
  }).returning();
  return job;
}

async function setup() {
  const owner = await createUser({ email: "planner@example.test", role: "admin" });
  await db.insert(apiTokens).values({ name: "Fixture", userId: owner.id, tokenPrefix: fixture.slice(0, 12),
    tokenHash: sha256(fixture), scopes: ["dispatch:write"] });
  const a = await technician("alpha");
  const b = await technician("bravo");
  const pine = await site("Pine");
  const birch = await site("Birch");
  await syncProjectDirectory();
  const options = await read<DispatchOptions>("dispatch_options", {});
  expect(options.workers.map(w => w.workerId)).toEqual(expect.arrayContaining([a.id, b.id]));
  expect(options.projects.map(p => p.projectId)).toEqual(expect.arrayContaining([pine.id, birch.id]));
  const now = new Date();
  const today = getPayrollDateKey(now);
  const tomorrow = getPayrollDateKey(addEasternDays(now, 1));
  const plan = async (workerId: string) =>
    (await read<DispatchPlan>("list_dispatch", { workerId, from: today, to: tomorrow })).stops;
  expect(await plan(a.id)).toEqual([]);
  expect(await plan(b.id)).toEqual([]);
  const first: Change = { workerId: a.id, stopKey: "visit", projectId: pine.id, action: "schedule", date: today,
    arrival: "09:00", source: "slack", sourceRef: "original-01", sourceVersion: 1, ...sent(at(600)),
    changedBy: "mike", origin: "original_human", instruction: "confirmed_crew", timeKind: "unqualified", expectedRevision: 0 };
  return { a, b, pine, birch, today, tomorrow, first, plan };
}

it("02 anchors a classified overnight correction to the original Eastern day, not the day of ingestion", async () => {
  const { a, first, birch, today, plan } = await setup();
  const yesterday = getPayrollDateKey(addEasternDays(new Date(), -1));
  const original = easternDateTime(yesterday, "23:55");
  expect(original.toISOString().slice(0, 10)).toBe(today); // The UTC date has already rolled over.
  const prior = await save({ ...first, ...sent(easternDateTime(yesterday, "17:00").toISOString()) });
  const anchor = getPayrollDateKey(addEasternDays(original, 1)); // The sender resolves "tomorrow".
  await save({ ...first, ...sent(original.toISOString()), date: anchor, sourceRef: "overnight-02",
    expectedRevision: prior.revision, projectId: birch.id, arrival: "10:00" });
  expect(await plan(a.id)).toEqual([expect.objectContaining({ id: prior.id, revision: 2, date: today,
    arrival: "10:00", originalAt: original.toISOString(), projectId: birch.id })]);
  expect(await a.own()).toEqual([expect.objectContaining({ id: prior.id, revision: 2, date: today })]);
});

it("04 reassigns one of two acknowledged technicians and preserves the other's site and receipt", async () => {
  const { a, b, first, birch, plan } = await setup();
  const moving = await save(first);
  const staying = await save({ ...first, workerId: b.id });
  await a.acknowledge(moving);
  const receipt = await b.acknowledge(staying);
  const before = await plan(b.id);
  expect(receipt).toEqual(expect.any(String));
  expect(before[0]).toMatchObject({ revision: 1, projectId: first.projectId, acknowledgedAt: receipt });
  await save({ ...first, projectId: birch.id, arrival: "10:00", sourceRef: "split-pair-04",
    ...sent(at(300)), expectedRevision: 1 });
  expect(await plan(a.id)).toEqual([expect.objectContaining({ id: moving.id, revision: 2, projectId: birch.id,
    arrival: "10:00", acknowledgedAt: null })]);
  expect(await plan(b.id)).toEqual(before);
  expect(await b.own()).toEqual(before);
  expect(await a.own()).toEqual([expect.objectContaining({ id: moving.id, canAcknowledge: true })]);
});

it("12 exposes partial success after a conflicting booking, then recovers only the blocked worker", async () => {
  const { a, b, birch, first, plan } = await setup();
  const second = { ...first, workerId: b.id };
  await submit(first, true);
  await submit(second, true);
  const competing = { ...second, stopKey: "other", sourceRef: "other-visit", projectId: birch.id, ...sent(at(400)) };
  const conflict = await save(competing);
  const before = await plan(b.id);
  expect(before).toEqual([expect.objectContaining({ id: conflict.id, projectId: birch.id, status: "scheduled" })]);
  const accepted = (await submit(first, false)).stop;
  await blocked(second, /overlap.*at 09:00 ET/i, false); // State changed between validation and apply.
  const saved = await plan(a.id);
  expect(saved).toEqual([expect.objectContaining({ id: accepted.id, revision: 1, projectId: first.projectId })]);
  expect(await plan(b.id)).toEqual(before);
  expect(await b.own()).toEqual([expect.objectContaining({ id: conflict.id, status: "scheduled" })]);

  // The test planner verifies the original and confirms the other visit was cancelled.
  await save({ ...competing, action: "cancel", sourceRef: "cancel-other", expectedRevision: 1,
    cancellationReason: "crew_cancelled", ...sent(at(200)) });
  await save(second); // Reuse B's original identity/version. Never resubmit A as a repair.
  expect(await plan(a.id)).toEqual(saved);
  expect((await plan(b.id)).filter(s => s.status === "scheduled")).toEqual([
    expect.objectContaining({ revision: 1, projectId: first.projectId, arrival: "09:00", originalAt: first.originalAt }),
  ]);
  expect((await b.own()).filter(s => s.status === "cancelled")).toEqual([
    expect.objectContaining({ id: conflict.id, revision: 2 }),
  ]);
});

it("19 compares a deliberately withheld instruction against a private register and corrects by PM preview", async () => {
  const { a, b, first, pine, birch, today, plan } = await setup();
  // Independent expected register. M19 is withheld, never submitted or automatically replayed.
  const expected = [
    { workerId: a.id, projectId: birch.id, arrival: "10:15", source: "M19" },
    { workerId: b.id, projectId: pine.id, arrival: "09:00", source: "base" },
  ];
  await save(first);
  await save({ ...first, workerId: b.id });
  const unaffected = await plan(b.id);
  const missing = async () => {
    const gaps: string[] = [];
    for (const row of expected) {
      const stops = (await plan(row.workerId)).filter(s => s.status === "scheduled");
      if (stops.length !== 1 || stops[0].date !== today || stops[0].arrival !== row.arrival ||
          stops[0].projectId !== row.projectId) gaps.push(row.source);
    }
    return gaps;
  };
  expect(await missing()).toEqual(["M19"]);
  const account = await createUser({ email: "pm@example.test", role: "project_manager" });
  await db.insert(workers).values({ username: "pm", firstName: "Casey", lastName: "Planner",
    email: account.email, coreUserId: account.id, role: "technician" });
  const pm = await loggedIn(account.email);
  const current: DispatchStop = (await pm.get(path + "?workerId=" + a.id).expect(200)).body.stops[0];
  expect(current).toMatchObject({ workerId: a.id, projectId: pine.id, arrival: "09:00", revision: 1 });
  const correction = { workerId: a.id, projectId: birch.id, date: today, arrival: "10:15",
    action: "schedule", expectedRevision: current.revision, stopKey: current.stopKey };
  const { previewToken } = (await pm.post(path).send({ ...correction, preview: true }).expect(200)).body;
  expect(previewToken).toBeTruthy();
  expect(await missing()).toEqual(["M19"]);
  await pm.post(path).send({ ...correction, previewToken, preview: false }).expect(200);
  expect(await missing()).toEqual([]);
  expect(await a.own()).toEqual([expect.objectContaining({ id: current.id, projectId: birch.id, arrival: "10:15",
    revision: 2, source: "manual", changedBy: "project_manager" })]);
  expect(await plan(b.id)).toEqual(unaffected);
});

it("05/06/07/15/17 rejects labelled suggestions, quotes, bot repeats, deletion and supplier times after a real save", async () => {
  const { a, first, birch, plan } = await setup();
  const original = await save(first);
  await a.acknowledge(original);
  const before = await plan(a.id);
  const edit = { ...first, expectedRevision: 1, projectId: birch.id, arrival: "10:00",
    sourceRef: "candidate-change", ...sent(at(300)) };
  const invalid: [object, RegExp][] = [
    [{ ...edit, instruction: "suggestion" }, /instruction/],
    [{ ...edit, origin: "quote" }, /origin/],
    [{ ...edit, origin: "bot" }, /origin/],
    [{ ...edit, origin: "bot" }, /origin/],
    [{ ...first, sourceVersion: 2, issuedAt: at(250), expectedRevision: 1, action: "cancel",
      instruction: "deleted" }, /instruction/],
    [{ ...first, timeKind: "supplier", stopKey: "parts", sourceRef: "supply-stop", arrival: "08:00" }, /timeKind/],
  ];
  for (const [candidate, field] of invalid) {
    await blocked(candidate, field);
    await blocked(candidate, field, false);
    expect(await plan(a.id)).toEqual(before);
  }
  expect((await submit(first, false)).replayed).toBe(true);
  expect(await a.own()).toEqual(before);
});

it("D07 only cancels the exact displaced stop for a verified move with no replacement time", async () => {
  const { a, first, birch, tomorrow, plan } = await setup();
  const displaced = await save(first);
  const other = await save({ ...first, stopKey: "unrelated", sourceRef: "unrelated", projectId: birch.id, arrival: "14:00" });
  // Three synthetic signals at 0, 163 and 173 seconds. Classifications are supplied, not inferred.
  const start = Date.now() - 300_000;
  const offset = (seconds: number) => sent(new Date(start + seconds * 1000).toISOString());
  const cancel = { ...first, expectedRevision: displaced.revision, action: "cancel" as const,
    cancellationReason: "rescheduled" as const };
  await blocked({ ...cancel, origin: "app", sourceRef: "app-relay", ...offset(0) }, /origin/);
  await blocked({ ...first, date: tomorrow, expectedRevision: 1, arrival: undefined,
    sourceRef: "move-open", ...offset(163) }, /arrival/);
  const confirmed = { ...cancel, sourceRef: "move-confirmed", ...offset(173) };
  await blocked({ ...confirmed, projectId: birch.id }, /matching scheduled stop/);
  const before = await plan(a.id);
  expect(before[0]).toMatchObject({ id: displaced.id, status: "scheduled", revision: 1 });
  await save(confirmed);
  expect(await plan(a.id)).toEqual([
    expect.objectContaining({ id: displaced.id, revision: 2, date: first.date, status: "cancelled",
      arrival: "09:00", cancellationReason: "rescheduled" }), before[1],
  ]);
  expect(before[1].id).toBe(other.id);
});

it("D24 preserves the client booking and crew arrival when the PM requests a new customer appointment", async () => {
  const { a, first, pine, birch, today, plan } = await setup();
  const [booking] = await db.insert(calendarBookings).values({
    projectId: pine.id, customerId: pine.customerId, eventType: "project", title: "Pine", description: "",
    startsAt: easternDateTime(today, "09:00"), endsAt: easternDateTime(today, "11:00"), status: "synced",
  }).returning();
  await save({ ...first, end: "11:00" });
  const before = await plan(a.id);
  const request = { ...first, arrival: "11:00", projectId: birch.id, sourceRef: "requested-appointment",
    stopKey: "requested", instruction: "customer_request", ...sent(at(300)) };
  await blocked(request, /instruction/);
  await blocked(request, /instruction/, false);
  // Even a mislabelled appointment at the old finish must fail here on the missing transfer.
  await blocked({ ...request, instruction: "confirmed_crew" }, /travel time/i);
  expect(await plan(a.id)).toEqual(before);
  expect(await db.select().from(calendarBookings)).toEqual([booking]);
});
