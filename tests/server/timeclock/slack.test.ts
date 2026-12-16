import assert from "node:assert/strict";
import { test } from "vitest";
import { formatOvertimeWarning, formatClockInRequestNotification } from "../../../server/timeclock/notify-format";
import { messageParts } from "../../../server/timeclock/notifications";

test("overtime warning shows remaining time before 40 hours", () => {
  const message = formatOvertimeWarning("Alex Technician", 32 * 60);
  assert.match(message.text, /worked 32 hours/);
  assert.match(message.text, /Only 8 hours remain/);
});

test("overtime warning changes wording at or above 40 hours", () => {
  const message = formatOvertimeWarning("Alex Technician", 40 * 60 + 30);
  assert.match(message.text, /worked 40h 30m/);
  assert.match(message.text, /reached or exceeded 40 hours/);
  assert.doesNotMatch(message.text, /Only 0 hours remain/);
});
// ProTech OS: Slack is not used at all (D-16); the app's bot-token test is replaced by the notification text check.
test("Slack wording becomes a plain notification title and body", () => {
  const { title, body } = messageParts(formatOvertimeWarning("Alex Technician", 32 * 60));
  assert.match(title, /^Overtime Watch: Alex Technician has worked 32 hours/);
  assert.doesNotMatch(title + body, /:warning:|\*/);
  const request = messageParts(formatClockInRequestNotification("Alex", new Date("2026-11-02T14:05:00Z"), "on-site", "Smith", "12 Oak St", "/timeclock"));
  assert.equal(request.title, "Alex is requesting approval for a late clock-in");
  assert.match(request.body, /Requested Time:\n9:05 AM on Mon, Nov 2/);
  assert.match(request.body, /Location:\nOn-Site \(Smith\)/);
  assert.match(request.body, /12 Oak St/);
  assert.match(request.body, /Review and approve in TimeTrack Pro/);
});
