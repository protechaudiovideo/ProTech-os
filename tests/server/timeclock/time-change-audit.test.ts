import assert from "node:assert/strict";
import { test } from "vitest";
import {
  changedTimeEntryFields,
  deliverOneTimeChangeAudit,
  formatTimeChangeAuditMessage,
  getTimeChangeAuditDeliveryStats,
  sanitizeTimeChangeActor,
  type TimeChangeAuditDeliveryDependencies,
  type TimeChangeAuditEvent,
} from "../../../server/timeclock/time-change-audit";

const before = {
  clockInTime: "2025-01-15T14:00:00.000Z",
  clockOutTime: "2025-01-15T22:00:00.000Z",
  breakStartTime: null,
  breakMinutes: 30,
  locationType: "on-site",
  projectId: "p1",
  notes: "Install",
  address: "1 Main St",
};

const event: TimeChangeAuditEvent = {
  version: 1,
  id: "event-1",
  timeEntryId: "entry-1",
  action: "updated",
  actor: { id: "admin-1", username: "@admin", displayName: "<Admin>", role: "admin" },
  source: "admin UI",
  occurredAt: "2025-01-15T23:00:00.000Z",
  technician: "Alex & Sam",
  before,
  after: { ...before, clockOutTime: "2025-01-15T23:00:00.000Z", notes: "Done" },
  beforeProject: "Client <HQ>",
  afterProject: "Client <HQ>",
};

test("no-op canonical update has no changed fields", () => {
  assert.deepEqual(changedTimeEntryFields(before, { ...before }), []);
});

test("actor persistence explicitly strips passwords and unrelated user fields", () => {
  const runtimeUser = {
    id: "u1",
    username: "admin",
    displayName: "Admin",
    role: "admin",
    password: "must-not-persist",
    notifyClockEvents: true,
  };
  const sanitized = sanitizeTimeChangeActor(runtimeUser);
  assert.deepEqual(sanitized, {
    id: "u1",
    username: "admin",
    displayName: "Admin",
    role: "admin",
  });
  assert.equal("password" in sanitized, false);
  assert.equal("notifyClockEvents" in sanitized, false);
});

test("message includes only changed fields, identity, timezone, and escaped text", () => {
  const text = formatTimeChangeAuditMessage(event);
  assert.match(text, /Clock out:/);
  assert.match(text, /Notes: Install → Done/);
  assert.doesNotMatch(text, /Break minutes:/);
  assert.match(text, /America\/New_York/);
  assert.match(text, /Event ID: event-1/);
  assert.match(text, /Time entry ID: entry-1/);
  assert.match(text, /&lt;Admin&gt;/);
  assert.doesNotMatch(text, /@admin/);
});

test("break-start-only correction is included in the audit", () => {
  const after = { ...before, breakStartTime: "2025-01-15T20:00:00.000Z" };
  assert.deepEqual(changedTimeEntryFields(before, after), ["breakStartTime"]);
  const text = formatTimeChangeAuditMessage({
    ...event,
    before,
    after,
  });
  assert.match(text, /Break start: — → Jan 15, 2025/);
  assert.doesNotMatch(text, /Break minutes:/);
});

test("delivery failure is released for retry with backoff", async () => {
  const calls: string[] = [];
  const deps: TimeChangeAuditDeliveryDependencies = {
    async claim(_now, token) {
      calls.push(`claim:${token}`);
      return {
        key: "outbox",
        record: {
          event,
          status: "leased",
          attempts: 1,
          nextAttemptAt: "2025-01-01T00:00:00.000Z",
          leaseToken: token,
        },
      };
    },
    async renew() { calls.push("renew"); return true; },
    async complete() { calls.push("complete"); return true; },
    async fail(_key, token, error, next) {
      calls.push(`fail:${token}:${error}:${next.toISOString()}`);
      return true;
    },
    async send() { throw new Error("temporary"); },
    now: () => new Date("2025-01-01T00:00:00.000Z"),
    randomId: () => "lease-1",
  };
  assert.equal(await deliverOneTimeChangeAudit(deps), true);
  assert.equal(calls[0], "claim:lease-1");
  assert.match(calls[1], /^fail:lease-1:temporary:2025-01-01T00:00:10.000Z$/);
  assert.equal(calls.includes("complete"), false);
});

test("successful delivery completes the matching lease", async () => {
  const calls: string[] = [];
  const deps: TimeChangeAuditDeliveryDependencies = {
    async claim(_now, token) {
      return {
        key: "outbox",
        record: {
          event,
          status: "leased",
          attempts: 0,
          nextAttemptAt: "2025-01-01T00:00:00.000Z",
          leaseToken: token,
        },
      };
    },
    async renew() { return true; },
    async complete(_key, token) { calls.push(`complete:${token}`); return true; },
    async fail() { calls.push("fail"); return true; },
    async send(text) { calls.push(`send:${text.includes("event-1")}`); },
    now: () => new Date("2025-01-01T00:00:00.000Z"),
    randomId: () => "lease-2",
  };
  await deliverOneTimeChangeAudit(deps);
  assert.deepEqual(calls, ["send:true", "complete:lease-2"]);
});

test("completion CAS lease loss is observable and not reported successful", async () => {
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  const startingLosses = getTimeChangeAuditDeliveryStats().leaseLosses;
  try {
    const deps: TimeChangeAuditDeliveryDependencies = {
      async claim(_now, token) {
        return {
          key: "outbox",
          record: {
            event,
            status: "leased",
            attempts: 0,
            nextAttemptAt: "2025-01-01T00:00:00.000Z",
            leaseToken: token,
          },
        };
      },
      async renew() { return true; },
      async complete() { return false; },
      async fail() { return true; },
      async send() {},
      now: () => new Date("2025-01-01T00:00:00.000Z"),
      randomId: () => "lease-lost-complete",
    };
    assert.equal(await deliverOneTimeChangeAudit(deps), false);
    assert.equal(getTimeChangeAuditDeliveryStats().leaseLosses, startingLosses + 1);
    assert.match(String(warnings[0]?.[0]), /Lease lost during completion/);
  } finally {
    console.warn = originalWarn;
  }
});

test("heartbeat lease loss is serialized and makes completion ambiguous", async () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  let renewals = 0;
  let completions = 0;
  try {
    const deps: TimeChangeAuditDeliveryDependencies = {
      async claim(_now, token) {
        return {
          key: "outbox",
          record: {
            event,
            status: "leased",
            attempts: 0,
            nextAttemptAt: "2025-01-01T00:00:00.000Z",
            leaseToken: token,
          },
        };
      },
      async renew() { renewals++; return false; },
      async complete() { completions++; return true; },
      async fail() { return true; },
      async send() { await new Promise(resolve => setTimeout(resolve, 12)); },
      now: () => new Date("2025-01-01T00:00:00.000Z"),
      randomId: () => "heartbeat-lost",
      leaseMs: 20,
      heartbeatMs: 2,
    };
    assert.equal(await deliverOneTimeChangeAudit(deps), false);
    assert.ok(renewals > 0);
    assert.equal(completions, 1);
  } finally {
    console.warn = originalWarn;
  }
});

test("failed-send CAS lease loss remains recoverable and is not reported successful", async () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  const calls: string[] = [];
  try {
    const deps: TimeChangeAuditDeliveryDependencies = {
      async claim(_now, token) {
        return {
          key: "outbox",
          record: {
            event,
            status: "leased",
            attempts: 2,
            nextAttemptAt: "2025-01-01T00:00:00.000Z",
            leaseToken: token,
          },
        };
      },
      async renew() { return true; },
      async complete() { return true; },
      async fail(_key, _token, _error, retryAt) {
        calls.push(retryAt.toISOString());
        return false;
      },
      async send() { throw new Error("Slack unavailable"); },
      now: () => new Date("2025-01-01T00:00:00.000Z"),
      randomId: () => "lease-lost-fail",
    };
    assert.equal(await deliverOneTimeChangeAudit(deps), false);
    assert.deepEqual(calls, ["2025-01-01T00:00:20.000Z"]);
  } finally {
    console.warn = originalWarn;
  }
});