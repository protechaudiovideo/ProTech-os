// Exercise the actual room, custody, field and billing services on an isolated
// synthetic job. This fixture contains no provider credentials or outbound sends.
import { loadPrincipal } from "../../server/access/permissions";
import { personalCalls } from "../../server/service/personal-calls";
import { runInvoiceAutomation } from "../../server/money/automation";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { frameHeader } from "@shared/photos";
import type { FieldBoard, VisitView } from "@shared/field-visits";
import type { WarehouseBoard } from "@shared/fulfillment";
import type { KickoffAction, KickoffView } from "@shared/kickoff";
import type { HandoverEvent, HandoverView } from "@shared/job-handover";
import type { ReportDay } from "@shared/daily-reports";
import { featureSettings } from "@shared/schema/projects";
import { folders, items, locations } from "@shared/schema/inventory";
import { localDate, localTime, addDays } from "../../server/lifecycle/store";
import { setProposalsContext } from "../../server/proposals";
import { app, createUser, db, loggedIn, resetDb } from "./helpers";

type Agent = Awaited<ReturnType<typeof loggedIn>>;
async function response<T = Record<string, any>>(
  label: string,
  pending: PromiseLike<request.Response>,
  status = 200,
): Promise<T> {
  const result = await pending;
  expect(
    result.status,
    label +
      " · " +
      JSON.stringify(
        result.body?.error ?? result.body?.message ?? result.status,
      ),
  ).toBe(status);
  return result.body as T;
}
async function roomPhoto(tech: Agent, jobId: string, room: string) {
  const parts = await Promise.all(
    ["original", "display", "thumbnail"].map(async (name, index) => {
      const width = 600 / (index + 1);
      const data = await sharp({
        create: {
          width,
          height: width,
          channels: 3,
          background: { r: room === "Utility" ? 30 : 110, g: 120, b: 170 },
        },
      })
        .jpeg()
        .toBuffer();
      return { name, data };
    }),
  );
  const frame = frameHeader({
    clientId: randomUUID(),
    jobId,
    customerId: null,
    takenAt: new Date().toISOString(),
    caption: room + " installation fixture",
    parts: parts.map(({ name, data }) => ({
      name,
      type: "image/jpeg",
      size: data.length,
    })),
  });
  const body = Buffer.concat([Buffer.from(frame), ...parts.map((p) => p.data)]);
  const out = await response(
    "Private room photo",
    tech
      .post("/api/photos/upload")
      .set("Content-Type", "application/octet-stream")
      .send(body),
    201,
  );
  expect(out.photo.jobId).toBe(jobId);
  return out.photo.id as string;
}

async function websiteQuote(office: Agent, date: string) {
  const receivedAt = new Date(Date.now() - 3_600_000).toISOString();
  const facts = {
    name: "Synthetic test home",
    email: "home@journey.example",
    phone: "2675550100",
    work: "Network and theater retrofit",
    address1: "12 Fixture Way",
    city: "Media",
    state: "PA",
    postalCode: "19063",
  };
  const inquiry = (channel: string, info: Record<string, string>) =>
    response(
      "Capture " + channel,
      office.post("/api/crm/inquiries").send({
        sourceId: "test-" + channel,
        channel,
        receivedAt,
        facts: info,
      }),
      201,
    );
  const start = await inquiry("website", facts);
  const client = { id: start.customerId };
  expect(client.id).toBeTruthy();
  expect(start.state).toBe("lead");
  for (const next of [
    await inquiry("email", { email: facts.email }),
    await inquiry("missed_call", { phone: facts.phone }),
  ]) {
    expect(next).toMatchObject({
      state: "lead",
      leadId: start.leadId,
      customerId: client.id,
    });
  }
  const calls = async () =>
    (await response("Read callbacks", office.get("/api/crm/calls"))).items;
  const call = async (outcome: string) => {
    const items = await calls();
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(start.leadId);
    return response(
      "Log " + outcome,
      office.post("/api/crm/leads/" + start.leadId + "/call").send({
        requestId: randomUUID(),
        expectedVersion: items[0].call.version,
        outcome,
        ...(outcome === "booked" ? { visitOn: date } : {}),
      }),
    );
  };
  await call("no_answer");
  expect((await calls())[0].call.lastOutcome.outcome).toBe("no_answer");
  const { opportunityId } = await call("booked");
  expect(await calls()).toEqual([]);
  expect(await clients(office)).toEqual([]);
  const available = await response(
    "Read booked job",
    office.get("/api/proposals/workspace"),
  );
  expect(available.opportunities).toMatchObject([
    { id: opportunityId, siteAddress: expect.stringContaining(facts.address1) },
  ]);
  const { selectedId: quoteId } = await response(
    "Start quote for exact opportunity",
    office.post("/api/proposals/workspace").send({
      revision: available.revision,
      command: { type: "quote.create", opportunityId },
    }),
  );
  const lead = await db.execute<{ propertyId: string }>(
    sql`select property_id "propertyId" from core.leads where id=${start.leadId}`,
  );
  expect(lead.rows).toHaveLength(1);
  return { client, quoteId, propertyId: lead.rows[0]!.propertyId };
}

async function existingQuote(office: Agent) {
  const client = await response(
    "Create customer",
    office.post("/api/crm/customers").send({
      displayName: "Synthetic test home",
      email: "home@journey.example",
      property: {
        address1: "12 Fixture Way",
        city: "Media",
        state: "PA",
        postalCode: "19063",
      },
    }),
    201,
  );
  const { quoteId } = await response(
    "Open native proposal",
    office.post("/api/proposals/os/proposals").send({
      customerId: client.id,
      name: "Network and theater retrofit",
      constructionType: "existing",
    }),
    201,
  );
  return { client, quoteId, propertyId: null };
}

const clients = async (office: Agent) =>
  (
    await response(
      "Read client directory",
      office.get("/api/crm/customers?alphabet=1"),
    )
  ).items;

it.each([
  { viaInquiry: true, source: "booked inquiry" },
  { viaInquiry: false, source: "customer with unconfirmed property" },
])(
  "keeps a late amplifier in its room across a native acceptance, staging, field return, technician report and handover from $source",
  ({ viaInquiry }) => completeJourney({ viaInquiry }),
  120_000,
);

it("keeps a job moving for fourteen days without the owner after kickoff", async () => {
  // Only the application date moves. Database time and network timers remain real.
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    await completeJourney({ viaInquiry: true, ownerAway: true });
  } finally {
    vi.useRealTimers();
  }
}, 120_000);

async function completeJourney({
  viaInquiry,
  ownerAway = false,
}: { viaInquiry: boolean; ownerAway?: boolean }) {
  expect(process.env.NODE_ENV).toBe("test");
  expect(process.env.LOCAL_FILES_DIR).toBeTruthy();
  expect(process.env.BLOB_READ_WRITE_TOKEN).toBeFalsy();
  await resetDb();
  setProposalsContext(undefined);
  const date = localDate();
  const later = addDays(date, 4);
  const owner = await createUser({
    role: "admin",
    name: "Casey Office",
    email: "office@journey.example",
  });
  const manager = await createUser({
    role: "project_manager",
    name: "Pat Planner",
    email: "planner@journey.example",
  });
  const lead = await createUser({
    role: "technician",
    name: "Drew Field",
    email: "crew@journey.example",
  });
  const helper = await createUser({
    role: "technician",
    name: "Chris Field",
    email: "helper@journey.example",
  });
  const office = await loggedIn(owner.email),
    pm = await loggedIn(manager.email),
    tech = await loggedIn(lead.email),
    second = await loggedIn(helper.email);

  // The only fixture inputs beyond users are a local module switch and one pre-existing shelf unit.
  await db
    .insert(featureSettings)
    .values({ id: "inventory_app", enabled: true });
  const [loc] = await db
    .insert(locations)
    .values({ name: "Test warehouse" })
    .returning();
  const [bin] = await db
    .insert(folders)
    .values({ locationId: loc!.id, name: "Data equipment" })
    .returning();
  const [stock] = await db
    .insert(items)
    .values({
      folderId: bin!.id,
      barcode: "NET-8",
      name: "Network switch",
      category: "equipment",
      quantity: 1,
    })
    .returning();

  const { client, quoteId, propertyId } = await (viaInquiry
    ? websiteQuote(office, date)
    : existingQuote(office));
  const workspace = await response(
    "Workspace revision",
    office.get("/api/proposals/workspace"),
  );
  const lines = [
    {
      id: "switch",
      name: "Network switch",
      location: "Utility",
      sku: "NET-8",
      model: "NET-8",
      manufacturer: "Fixture",
      quantity: 1,
      priceCents: 34567,
      laborHours: 1,
    },
    {
      id: "amp",
      name: "Stereo amplifier",
      location: "Theater",
      sku: "AMP-2",
      model: "AMP-2",
      manufacturer: "Fixture",
      quantity: 1,
      priceCents: 87654,
      laborHours: 1,
    },
  ];
  await response(
    "Save both rooms",
    office.post("/api/proposals/workspace").send({
      revision: workspace.revision,
      command: {
        type: "quote.save",
        quoteId,
        patch: {
          lines,
          scope:
            "Utility: verify a wired connection at the desk.\nTheater: select a source and adjust the volume.",
        },
      },
    }),
  );
  const estimateHistory = await response(
    "Read frozen proposal",
    office.get("/api/proposals/proposals?quoteId=" + quoteId),
  );
  const expectedFingerprint = estimateHistory.current.fingerprint;
  expect(estimateHistory.estimateReview).toBe("required");
  await response(
    "Request manager review",
    pm.post("/api/proposals/proposals/estimate-review").send({
      quoteId,
      expectedFingerprint,
      revision: Number(estimateHistory.revision),
    }),
  );
  const questions = (
    await db.execute<{ id: string }>(sql`select id from core.inbox_items
    where handler='proposals.estimate-review' and status='open'`)
  ).rows;
  expect(questions).toHaveLength(1);
  const pending = async () =>
    JSON.stringify(
      (await response("Owner’s Today", office.get("/api/today"))).cards,
    );
  expect(await pending()).toContain(questions[0]!.id);
  await response(
    "Resolve exact estimate",
    office.post("/api/inbox/" + questions[0]!.id + "/answer").send({
      answer:
        "Resolved network capacity, labor and the existing cabinet shelf with the installation lead.",
    }),
  );
  expect(await pending()).not.toContain(questions[0]!.id);
  const { publication } = await response(
    "Private presentation",
    office
      .post("/api/proposals/proposals")
      .send({ quoteId, expectedFingerprint, action: "present" }),
    201,
  );
  const sell = () =>
    response(
      "Synthetic offline acceptance",
      office
        .post("/api/proposals/proposals/" + publication.id + "/accept")
        .send({
          expectedFingerprint,
          approverName: "Test resident",
          acknowledgeOffline: true,
          note: "Accepted for this local fixture.",
        }),
    );
  await sell();
  await sell();
  expect(await clients(office)).toMatchObject([
    { id: client.id, isClient: true },
  ]);
  const links = (
    await db.execute<{
      jobId: string;
      projectId: string;
      listId: string;
    }>(sql`
    select core_project_id "jobId",project_id "projectId",materials_project_id "listId"
    from proposals.job_handoffs where quote_id=${quoteId}
  `)
  ).rows;
  expect(links).toHaveLength(1);
  const { jobId, listId, projectId } = links[0]!;
  const job = "/api/lifecycle/jobs/" + jobId,
    money = "/api/money/jobs/" + jobId;
  const tool = async (actor: Agent, name: string, args: object) =>
    (await response(name, actor.post("/api/agent/tools/" + name).send(args)))
      .result;
  const handoff = (await tool(office, "proposals_handoff", { projectId }))
    .handoff;
  expect(handoff).toMatchObject({
    equipmentLines: 2,
    equipmentReview: { status: "match" },
    planning: { technician: { workRelease: "pending_deposit" } },
  });
  const bills = async () =>
    (await response("Read signed schedule", office.get(money + "/invoices")))
      .milestones as Array<{
      id: string;
      trigger: string;
      amountCents: number;
      dueDate: string | null;
    }>;
  const acceptance = (await bills()).filter((i) => i.trigger === "acceptance");
  expect(acceptance).toHaveLength(1);
  const countInvoices = async () =>
    (
      await db.execute<{ id: string }>(
        sql`select id from core.invoices where job_id=${jobId} order by id`,
      )
    ).rows;
  const initialInvoices = await countInvoices();
  expect(initialInvoices).toHaveLength(1);
  const autoBill = () => runInvoiceAutomation(db, { jobId });
  expect((await autoBill()).issued).toHaveLength(0);

  // A second site must not replace the address confirmed at booking.
  await response(
    "Add another address",
    office.post("/api/crm/customers/" + client.id + "/properties").send({
      address1: "73 Other Street",
      city: "Media",
      state: "PA",
      postalCode: "19063",
    }),
    201,
  );
  const path = job + "/pm-package";
  const readPackage = () => response<KickoffView>("Read kickoff", pm.get(path));
  const changePackage = (v: KickoffView, change: KickoffAction, status = 200) =>
    response<KickoffView>(
      "Kickoff " + change.action,
      pm
        .post(path)
        .send({ version: v.version, operationId: randomUUID(), change }),
      status,
    );
  await tech.get(path).expect(403);
  expect((await readPackage()).engineering.status).toBe("unreviewed");
  const engineering = "/api/proposals/os/engineering/quotes/" + quoteId;
  const design = await response("Read local design", office.get(engineering));
  const reviewed = await response(
    "Run local checks only",
    office.post(engineering).send({
      revision: design.revision,
      notes: "Use the measured cable path and cabinet shelf.",
      answers: {},
      research: false,
    }),
  );
  expect(reviewed.status).toBe("local");
  let pkg = await changePackage(await readPackage(), {
    action: "assign",
    pmUserId: manager.id,
  });
  expect(pkg.needsSite).toBe(!viaInquiry);
  const work = async (actor: Agent, id: string) => {
    const cards = (
      await response("Read assigned work", actor.get("/api/today"))
    ).cards;
    const card = cards.find((c: { id: string }) => c.id === id);
    expect(card?.error).not.toBe(true);
    return card?.items ?? [];
  };
  expect(await work(pm, "kickoff-decisions")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        href: "/projects/" + jobId + "?tab=kickoff",
      }),
    ]),
  );
  expect(await work(tech, "kickoff-decisions")).toEqual([]);
  const property = propertyId
    ? { id: propertyId }
    : pkg.sites.find((site) => site.address.includes("12 Fixture Way"))!;
  expect(property).toBeDefined();
  if (viaInquiry) {
    expect(propertyId).toBeTruthy();
    expect(pkg.sites).toEqual([]);
  } else
    pkg = await changePackage(pkg, {
      action: "site",
      propertyId: property.id,
      evidence: "Resident confirmed the signed installation address.",
    });
  expect(pkg.site).toContain("12 Fixture Way");
  expect(pkg.rooms.map((r) => r.room).sort()).toEqual(["Theater", "Utility"]);
  expect(pkg.engineering.status).toBe("local");
  expect(pkg.blockers).toEqual([
    "Lock all current rack versions in Rack Builder.",
  ]);
  expect(pkg.racks).toHaveLength(1);
  for (const rack of pkg.racks) {
    await response(
      "Review generated rack",
      pm
        .post("/api/rackbuilder/racks/" + rack.id + "/lock")
        .send({ expectedVersion: rack.revision }),
    );
  }
  pkg = await readPackage();
  expect(pkg.blockers).toEqual([]);
  expect(pkg.racks[0]!.locked).toBe(true);
  pkg = await changePackage(pkg, {
    action: "review",
    rooms: pkg.changedRooms,
    checkedPlans: true,
  });
  pkg = await changePackage(pkg, {
    action: "meeting",
    heldOn: date,
    attendeeId: owner.id,
    summary: "Confirmed room locations and test procedures.",
  });
  pkg = await changePackage(pkg, {
    action: "accept",
    reviewId: pkg.review!.id,
  });
  expect(pkg.accepted).toBe(true);
  expect(await work(pm, "kickoff-decisions")).toEqual([]);

  const visits = job + "/visits";
  const board = (actor = pm) =>
    response<FieldBoard>("Read visits", actor.get(visits));
  const one = async (id: string, actor = pm) =>
    (await board(actor)).visits.find((v) => v.id === id)!;
  const room = async (name: string) =>
    (await board()).rooms.find((r) => r.room === name)!;
  const plan = async (name: string, visitDate = date, previous?: VisitView) => {
    const r = await room(name);
    expect(r.accepted).toBe(true);
    expect(r.blockers).toEqual([]);
    expect(r.items).toHaveLength(1);
    expect(r.tests.join(" ")).toContain(
      name === "Utility" ? "wired connection" : "adjust the volume",
    );
    const input = {
      roomKey: r.key,
      fingerprint: r.fingerprint,
      requestId: randomUUID(),
      visitId: previous?.id,
      expectedVersion: previous?.version,
      visitDate,
      phase: "install",
      commission: true,
      crewUserIds: [lead.id, helper.id],
      goal: "Install the equipment in " + name,
      leaveWhen: "Demonstrate operation and tidy the space.",
      materials: [{ itemId: r.items[0]!.id, quantity: 1 }],
    };
    const result = await response(
      "Plan " + name,
      pm.post(visits + "/plan").send(input),
    );
    return { id: result.visitId as string, itemId: r.items[0]!.id, name };
  };
  const check = async (
    id: string,
    checkId: string,
    actor = pm,
    extra: object = {},
    status = 200,
  ) => {
    const before = await one(id, actor);
    const body = {
      requestId: randomUUID(),
      visitId: id,
      expectedVersion: before.version,
      checkId,
      outcome: "passed",
      note:
        "Confirmed " +
        (before.checks.find((c) => c.id === checkId)?.label ?? checkId) +
        " on site.",
      ...extra,
    };
    return response(
      "Check " + before.room + " " + checkId,
      actor.post(visits + "/check").send(body),
      status,
    );
  };
  const network = await plan("Utility");
  const theater = await plan("Theater");
  const canceled = await plan("Theater", addDays(date, 9));
  await response(
    "Cancel tentative return",
    pm.post(visits + "/cancel").send({
      visitId: canceled.id,
      expectedVersion: (await one(canceled.id)).version,
      requestId: randomUUID(),
      reason: "No visit before delivery.",
    }),
  );
  expect(
    (
      await response(
        "No milestone for cancellation",
        pm.get(money + "/billing-evidence"),
      )
    ).row?.firstInstallOn ?? null,
  ).toBeNull();
  for (const visit of [network, theater]) {
    await check(visit.id, "site");
    await check(visit.id, "crew");
  }
  expect((await one(network.id)).blockers.join(" ")).toMatch(/deposit/i);
  await check(network.id, "dispatch", pm, {}, 409);
  expect((await board(tech)).address).toContain("12 Fixture Way");

  const custody = ownerAway ? pm : office;
  const staging = "/api/inventory/staging";
  const warehouse = () =>
    response<WarehouseBoard>(
      "Read warehouse",
      custody.get(staging).query({ projectId: listId }),
    );
  const move = (change: Record<string, unknown>, status = 200) =>
    response(
      "Custody " + change.action,
      custody.post(staging).send({ eventId: randomUUID(), change }),
      status,
    );
  const allocation = async (id: string) =>
    (await warehouse()).items.find((item) => item.itemId === id)!.rooms[0]!;
  const target = async (id: string) => {
    const r = await allocation(id);
    return { requirementId: r.id, revision: r.revision };
  };
  const unit = async (
    id: string,
    action: string,
    extra: object = {},
    status = 200,
  ) => {
    const lot = (await allocation(id)).lots[0]!;
    return move(
      { action, custodyId: lot.id, revision: lot.revision, ...extra },
      status,
    );
  };
  const courier = {
    receiver: "Fixture lead",
    fallback: "Collect from the depot",
    eta: later,
  };
  for (const visit of [network, theater]) {
    await move({
      action: "plan",
      existing: await target(visit.itemId),
      itemId: visit.itemId,
      visitId: visit.id,
      room: visit.name,
      quantity: 1,
      phase: "install",
      leadDays: 16,
      shippingDays: 3,
      testDays: 2,
      stagingDays: 1,
      returnDays: 30,
      benchRequired: true,
      eta: visit === theater ? later : null,
      courier: visit === theater ? courier : null,
    });
  }
  const reserve = async (status: number) =>
    move(
      {
        action: "reserve",
        ...(await target(network.itemId)),
        quantity: 1,
        inventoryId: stock!.id,
      },
      status,
    );
  await db.execute(sql`update projects.items set last_updated_status_1='Inventory' where id=${network.itemId}`);
  await reserve(409);
  const paid = await response(
    "Settle only the simulated deposit",
    office.post("/api/money/milestones/" + acceptance[0]!.id + "/paid").send({
      method: "ach",
      paidOn: date,
      ref: "Local test settlement",
      amountCents: acceptance[0]!.amountCents,
    }),
  );
  expect(paid.paidAt).toBeTruthy();
  expect(
    (await tool(office, "proposals_handoff", { projectId })).handoff.planning
      .technician.workRelease,
  ).toBe("released");
  const ownerActions = async () =>
    (await db.execute(sql`select id from core.audit_log where actor_user_id=${owner.id} order by id`)).rows;
  if (ownerAway) {
    await office.post("/api/auth/logout").send({}).expect(200);
    await office.get("/api/auth/me").expect(401);
  }
  const ownerNotices = async () =>
    (await db.execute<{ id: string; kind: string; pushed_at: Date | null }>(
      sql`select id, kind, pushed_at from core.notifications where user_id=${owner.id} order by kind`,
    )).rows;
  const atDeparture = ownerAway ? await ownerActions() : [];
  const priorNotices = new Set(ownerAway ? (await ownerNotices()).map((n) => n.id) : []);
  await reserve(200);
  expect(JSON.stringify(await work(custody, "warehouse-work"))).toContain(
    "Pull reserved stock",
  );
  expect((await one(network.id)).materials[0]).toMatchObject({
    reserved: 1,
    received: 0,
    usable: 0,
  });
  await unit(network.itemId, "pull", {
    proof: "Pulled a single switch.",
    holder: "Bench cart",
    serial: "TESTNET01",
  });
  await unit(network.itemId, "inspect", {
    proof: "No transit damage.",
    keepBox: true,
  });
  const stage = async (id: string, name: string, status = 200) =>
    unit(id, "stage", { bin: name + " bin", holder: "Staging team" }, status);
  await stage(network.itemId, network.name, 409);
  await unit(network.itemId, "bench", {
    passed: true,
    proof: "Tested all eight ports.",
  });
  await stage(network.itemId, network.name);
  expect(await one(network.id)).toMatchObject({
    canDispatch: true,
    dispatched: false,
    materials: [{ staged: 1, loaded: 0 }],
  });
  await check(network.id, "dispatch", tech, {}, 403);
  await check(network.id, "dispatch");
  await check(theater.id, "dispatch", pm, {}, 409);
  expect(await one(theater.id)).toMatchObject({
    dispatched: false,
    materials: [{ received: 0, usable: 0, staged: 0, courier }],
  });
  const beforeMove = await one(theater.id);
  await plan("Theater", later, beforeMove);
  expect((await allocation(theater.itemId)).installDate).toBe(later);
  expect((await one(network.id)).dispatched).toBe(true);
  expect(
    (await one(theater.id)).checks.find((c) => c.id === "site")?.passed,
  ).toBe(false);
  const token = ownerAway ? null : (
    await office
      .post("/api/admin/tokens")
      .send({
        name: "Crew readback",
        userId: lead.id,
        scopes: ["crm:read", "projects:read"],
      })
      .expect(201)
  ).body.token;
  const readTool = async (name: string, args: object) =>
    ownerAway ? tool(tech, name, args) : (
      await response(
        name,
        request(app)
          .post("/api/agent/tools/" + name)
          .set("Authorization", "Bearer " + token)
          .send(args),
      )
    ).result;
  const daily = await readTool("job_my_day", { date });
  expect(daily.jobs).toMatchObject([
    {
      id: jobId,
      assignedToMe: true,
      visits: [{ visitId: network.id, dispatched: true }],
    },
  ]);
  const snapshot = await readTool("job_readiness", { jobId });
  expect(snapshot.ready).toBe(false);
  expect(snapshot.visits).toHaveLength(2);
  expect(JSON.stringify(snapshot)).not.toMatch(
    /:(?:34567|87654)\b|unitCost|margin|secret|Cents/i,
  );

  const finishVisit = async (visit: typeof theater, retest: boolean) => {
    await unit(visit.itemId, "load", { van: "Van 1", holder: lead.name });
    await check(visit.id, "work", tech, {}, 409);
    await check(visit.id, "ack-" + lead.id, tech);
    await check(visit.id, "work", tech);
    await unit(visit.itemId, "install", {
      proof: "Installed the labeled unit in " + visit.name,
    });
    await check(visit.id, "room-photo", tech, {
      photos: [await roomPhoto(tech, jobId, visit.name)],
    });
    const checks = (await one(visit.id, tech)).checks.filter((c) =>
      c.id.startsWith("feature-"),
    );
    expect(checks.length).toBeGreaterThan(0);
    if (retest) {
      await check(visit.id, checks[0]!.id, tech, {
        outcome: "failed",
        ownerId: lead.id,
        dueDate: date,
        note: "Source was silent. Recheck the cable.",
      });
      await check(visit.id, "qc", pm, {}, 409);
      const waiting = await response<HandoverView>(
        "Held for retest",
        pm.get(money + "/handover"),
      );
      expect(waiting.commissioned).toBe(false);
      expect(waiting.blockers.join(" ")).toContain("Theater");
    }
    for (const test of checks)
      await check(visit.id, test.id, tech, {
        note: "Repeated in the room. " + test.label,
      });
    await check(visit.id, "qc");
    expect(await one(visit.id)).toMatchObject({ approved: true, done: true });
  };
  await finishVisit(network, false);
  await response(
    "Actual first installation",
    tech.post(money + "/billing-evidence").send({
      event: "first_install_day",
      occurredOn: date,
      note: "Mounted the utility room switch.",
      revision: 0,
    }),
  );
  const held = await response<HandoverView>(
    "Still waiting for theater",
    pm.get(money + "/handover"),
  );
  expect(held).toMatchObject({
    firstInstallOn: date,
    commissioned: false,
    handoverOn: null,
  });
  expect(held.blockers.join(" ")).toContain("Theater");

  const reports = job + "/daily-reports";
  const day = (actor = tech) =>
    response<ReportDay>(
      "Read report day",
      actor.get(reports + "/day").query({ date }),
    );
  await response(
    "Confirm on-site lead",
    pm.put(reports + "/lead").send({
      date,
      revision: (await day(pm)).revision,
      leadId: lead.id,
      attendeeIds: [lead.id, helper.id],
    }),
  );
  await response(
    "Crew note",
    second.post(reports + "/notes").send({
      date,
      requestId: randomUUID(),
      text: "Switch tested, amplifier still due.",
    }),
    201,
  );
  const report = {
    date,
    revision: (await day()).revision,
    confirmed: true,
    done: "The wired connection works.",
    left: "Return to test the amplifier.",
    wentWell: "All ports passed.",
    didntGoWell: "None",
    notes: "Use the rear entry.",
    changeOrders: "",
    decisions: {
      toOrder: "none",
      changeOrders: "none",
      scopeChanges: "none",
    },
    followUp: { work: { ownerId: lead.id, dueDate: later } },
  };
  await response(
    "Helper cannot finalize",
    second.post(reports).send(report),
    403,
  );
  await response("File report", tech.post(reports).send(report), 201);
  expect(
    (await response("Retry report", tech.post(reports).send(report), 201))
      .alreadyFiled,
  ).toBe(true);
  const filed = await day();
  expect(filed).toMatchObject({
    filed: true,
    lead: { id: lead.id },
    noteCount: 1,
    issues: [{ kind: "work", ownerId: lead.id, dueDate: later }],
  });
  expect(filed.notes[0]!.authorId).toBe(helper.id);

  const receiveTheater = async () => {
    await move({
      action: "receive",
      ...(await target(theater.itemId)),
      quantity: 1,
      serial: "TESTAMP01",
      holder: "Receiving",
      proof: "Arrival scan.",
      keepBox: true,
    });
    await unit(theater.itemId, "inspect", {
      proof: "Correct model and no visible damage.",
      keepBox: true,
    });
    await unit(theater.itemId, "bench", {
      passed: true,
      proof: "Both channels passed with a known source.",
    });
    await stage(theater.itemId, theater.name);
  };

  if (ownerAway) {
    // Check the crew's own cards on each booked date. A blocked visit is still a plan.
    const advance = (days: number) => {
      const targetDate = addDays(date, days);
      vi.setSystemTime(localTime(targetDate, 11));
      expect(localDate()).toBe(targetDate);
    };
    const issue = filed.issues[0]!;
    const followUps = (actor: Agent) => work(actor, "report-followups");
    const dayPlan = (actor: Agent) => response("Crew's day", actor.get("/api/lifecycle/my-day"));
    const checkCrew = async (visitId: string) => {
      for (const actor of [tech, second]) {
        expect(await work(actor, "jobs-today")).toEqual(expect.arrayContaining([
          expect.objectContaining({ href: "/projects/" + jobId }),
          expect.objectContaining({ href: "/projects/" + jobId + "?tab=readiness" }),
        ]));
        expect(await tool(actor, "job_my_day", {})).toMatchObject({
          date: localDate(),
          jobs: [{ id: jobId, assignedToMe: true, visits: [{ visitId }] }],
        });
      }
    };
    await checkCrew(network.id);
    advance(2);
    expect(await followUps(tech)).toEqual([]);
    const description = "Optional patio speakers for a future visit";
    const review = { requestedBy: "Resident", ourMistake: false, exception: "major" };
    const extra = await response(
      "Hold an optional scope change in draft",
      tech.post(job + "/change-orders/items").send({ kind: "scope", description, review }),
      201,
    );
    const changes = async () =>
      (await response("Read changes", pm.get(job + "/change-orders"))).changeOrders;
    expect(await changes()).toMatchObject([{ status: "draft", lines: [{ id: extra.id }] }]);

    advance(4);
    await checkCrew(theater.id);
    expect((await dayPlan(tech)).issues).toMatchObject([{ id: issue.id, ownerId: lead.id, dueDate: later }]);
    expect(await followUps(tech)).toMatchObject([{ id: issue.id, badge: "Today", href: "/my-day" }]);
    expect(await followUps(second)).toEqual([]);
    expect(await followUps(pm)).toMatchObject([{
      id: issue.id, badge: "Today", href: "/projects/" + jobId + "?tab=reports&reportDate=" + date,
    }]);
    // Unforeseen reinforcement is required before the delayed amplifier can be mounted.
    const purchase = "/api/purchasing";
    const part = await response("Request reinforcement", pm.post(purchase + "/requests").send({
      projectId: listId,
      itemName: "Reinforced mounting frame",
      quantity: 1, vendor: "Home Depot", unitCost: 600,
    }), 201);
    await response("Identify the unexpected issue", pm.post(purchase + "/review/requests/" + part.id)
      .send({ purpose: "unexpected", issueRef: "Unsafe theater mount", ancillaryCents: 0 }));
    const { orders } = await response("Prepare only", pm.post(purchase + "/orders/prepare")
      .send({ requestIds: [part.id] }), 201);
    expect(orders).toMatchObject([{ status: "needs_approval" }]);
    const order = orders[0];
    expect(order.approvalReasons.join(" ")).toMatch(/\$600\.00.*\$500/);
    await pm.get("/api/inbox").expect(403);
    await tech.get("/api/inbox").expect(403);
    await pm.post(purchase + "/orders/" + order.id + "/approve").send({}).expect(403);
    const escalation = async () => {
      expect(await response("PM checks the order", pm.get(purchase + "/orders/" + order.id)))
        .toMatchObject({ id: order.id, status: "needs_approval", shipments: [] });
      const state = await db.execute(sql`
        select i.status, i.data->>'orderId' as id, n.user_id, n.pushed_at, o.approved_at, o.placed_at
        from core.inbox_items i
        join purchasing.orders o on i.data->>'orderId'=o.id::text
        join core.notifications n on n.data->>'orderId'=o.id::text and n.kind='purchase_approval'
        where i.type='purchase_approval' and i.core_project_id=${jobId}`);
      expect(state.rows).toEqual([{
        id: order.id, status: "open", user_id: owner.id, pushed_at: null, approved_at: null, placed_at: null,
      }]);
    };
    await escalation();
    await check(theater.id, "dispatch", pm, {}, 409);
    const returnDate = addDays(date, 12);
    await plan("Theater", returnDate, await one(theater.id));
    expect((await allocation(theater.itemId)).installDate).toBe(returnDate);
    advance(5);
    for (const actor of [tech, pm]) {
      expect(await followUps(actor)).toMatchObject([{ id: issue.id, badge: "Overdue" }]);
    }
    const reschedule = (revision: number, dueDate: string) => response(
      "Keep the open return assigned",
      pm.patch("/api/lifecycle/daily-reports/issue").send({ issueId: issue.id, revision, dueDate }),
    );
    const moved = await reschedule(issue.revision, returnDate);
    expect(moved).toMatchObject({ ownerId: lead.id, dueDate: returnDate, resolvedAt: null });
    expect(await followUps(tech)).toEqual([]);

    // Supply arrives. A passed bench test cannot clear a failed site check.
    const recordHold = (dueDate: string) => check(theater.id, "site", pm, {
      outcome: "failed", ownerId: manager.id, dueDate,
      note: "Mount needs reinforcement. Hold this room until the repair is approved and verified.",
    });
    advance(7);
    await receiveTheater();
    await check(theater.id, "crew");
    await recordHold(returnDate);
    expect(await one(theater.id)).toMatchObject({
      materials: [{ received: 1, staged: 1, loaded: 0 }], canDispatch: false,
    });
    advance(12);
    await checkCrew(theater.id);
    expect(await followUps(tech)).toMatchObject([{ id: issue.id, badge: "Today" }]);
    await escalation();
    await check(theater.id, "dispatch", pm, {}, 409);
    const afterReturn = addDays(date, 16);
    await plan("Theater", afterReturn, await one(theater.id));
    await recordHold(afterReturn);
    await reschedule(moved.revision, afterReturn);
    advance(14);
    expect((await allocation(theater.itemId)).installDate).toBe(afterReturn);
    const blocked = await one(theater.id, tech);
    expect(blocked).toMatchObject({ dispatched: false, done: false, visitDate: afterReturn });
    expect(blocked.checks.find((c) => c.id === "site")?.proof).toMatchObject({
      outcome: "failed", owner: { id: manager.id }, dueDate: afterReturn,
    });
    expect(await one(network.id, tech)).toMatchObject({ approved: true, done: true });
    expect((await day()).issues).toMatchObject([{
      id: issue.id, ownerId: lead.id, dueDate: afterReturn, resolvedAt: null,
    }]);
    expect(await followUps(tech)).toEqual([]);
    await escalation();
    expect(await changes()).toMatchObject([{ status: "draft", lines: [{ id: extra.id }] }]);
    expect((await db.execute(sql`select id from core.inbox_items
      where core_project_id=${jobId} and type='change_order_send'`)).rows).toEqual([]);
    expect(await ownerActions()).toEqual(atDeparture);
    // Filing and retrying should produce just one informational owner notice.
    const during = (await ownerNotices()).filter((n) => !priorNotices.has(n.id));
    expect(during).toMatchObject([
      { kind: "daily_report", pushed_at: null },
      { kind: "purchase_approval", pushed_at: null },
    ]);

    // Return review. Only the blocking purchase needed an owner decision during the trip.
    const returned = await loggedIn(owner.email);
    const decisions = async (type: string) =>
      (await response("Review open decisions", returned.get("/api/inbox").query({ jobId, type }))).items;
    expect(await decisions("action_item")).toEqual([]);
    expect(await decisions("purchase_approval")).toMatchObject([{
      evidenceUrl: "/purchasing/orders/" + order.id, status: "open", needsPerson: true,
    }]);
    expect(await decisions("change_order_send")).toEqual([]);
    const pending = await response("Request owner review after return", pm.post(job + "/field-change").send({
      requestId: randomUUID(), kind: "addition", review, description, sourceItemId: extra.id,
      sourceDescription: description, technicians: 1, minutes: 60, separateTrip: true, items: [], schedule: "Future visit",
      discountCents: 1000, reason: "Optional bundle discount",
    }), 201);
    expect(pending.status).toBe("ready");
    await pm.post("/api/lifecycle/change-orders/" + pending.coId + "/approve").send({}).expect(403);
    expect((await changes())[0]).toMatchObject({ id: pending.coId, status: "ready", scopeAccepted: false });
    expect(await decisions("change_order_send")).toMatchObject([{
      title: expect.stringContaining("Discount request"), status: "open", needsPerson: true,
    }]);
    expect((await response("Owner reviews the job", returned.get(job + "/change-orders"))).changeOrders[0])
      .toMatchObject({ id: pending.coId, status: "ready", scopeAccepted: false });
    await escalation();
    return;
  }

  // The courier arrives early. A new site confirmation and visit release are required.
  await plan("Theater", date, await one(theater.id));
  await check(theater.id, "site");
  await check(theater.id, "crew");
  await receiveTheater();
  await check(theater.id, "dispatch");
  await finishVisit(theater, true);
  const returnIssue = filed.issues[0]!;
  await response(
    "Close the assigned return",
    tech.patch("/api/lifecycle/daily-reports/issue").send({
      issueId: returnIssue.id,
      revision: returnIssue.revision,
      resolved: true,
    }),
  );
  expect((await day()).issues.filter((i) => !i.resolvedAt)).toHaveLength(0);
  const history = await readTool("job_field_visits", {
    jobId,
    visitId: theater.id,
    history: true,
  });
  expect(
    history.visits[0].history
      .filter((e: { checkId: string }) => e.checkId === "feature-0")
      .map((e: { outcome: string }) => e.outcome),
  ).toEqual(["passed", "failed"]);
  expect(
    history.visits[0].history.every(
      (e: { photos: string[] }) => e.photos.length === 0,
    ),
  ).toBe(true);

  const handover = money + "/handover";
  const readCloseout = () =>
    response<HandoverView>("Read closeout", pm.get(handover));
  const record = async (event: HandoverEvent, status = 200, actor = pm) =>
    response<HandoverView>(
      "Handover " + event.kind,
      actor.post(handover).send({
        revision: (await readCloseout()).revision,
        operationId: randomUUID(),
        event,
      }),
      status,
    );
  expect((await readCloseout()).commissioned).toBe(true);
  const demonstration = {
    kind: "handover",
    on: date,
    usable: true,
    demonstration:
      "Resident used the desk connection and changed the theater source.",
  } as const;
  await record(demonstration, 409);
  await record({
    kind: "programming",
    on: date,
    summary: "Source selection and volume verified in the theater.",
  });
  await record({
    kind: "training",
    on: date,
    summary: "Resident chose a source and adjusted volume without assistance.",
  });
  const punch = await record({
    kind: "punch",
    action: "Replace a cosmetic label.",
    ownerId: lead.id,
    dueDate: date,
    blocking: false,
  });
  expect(punch.blockers).toEqual([]);
  expect(await countInvoices()).toEqual(initialInvoices);
  const firstRun = await autoBill();
  const phases = await bills();
  expect(firstRun.issued.map((i) => i.milestoneId)).toEqual([
    phases.find((m) => m.trigger === "first_install_day")!.id,
  ]);
  expect(JSON.stringify(await work(tech, "punch-work"))).toContain(
    "Replace a cosmetic label.",
  );
  expect(await work(second, "punch-work")).toEqual([]);
  await record(demonstration, 403, tech);
  const accepted = await record(demonstration);
  expect(accepted).toMatchObject({
    siteHold: null,
    handoverOn: date,
    punchCompleteOn: null,
    commissioned: true,
    supportOn: null,
  });
  const finals = await Promise.all([autoBill(), autoBill()]);
  const last = phases.find((m) => m.trigger === "substantial_completion")!;
  expect(finals.flatMap((r) => r.issued.map((i) => i.milestoneId))).toEqual([
    last.id,
  ]);
  const amounts = (
    await db.execute(sql`select amount_cents::int, paid_cents::int, sent_at from core.invoices
    where job_id=${jobId} and kind='final'`)
  ).rows;
  expect(amounts).toEqual([
    { amount_cents: last.amountCents, paid_cents: 0, sent_at: null },
  ]);
  expect(JSON.stringify(await work(tech, "punch-work"))).toContain(
    "Replace a cosmetic label.",
  );
  await record({ kind: "support", owner: "Test service team", on: date });
  await record(
    {
      kind: "resolve",
      itemId: punch.punch[0]!.id,
      on: date,
      summary: "Label replaced.",
    },
    200,
    tech,
  );
  await record({ kind: "punch_complete", on: date });
  const completed = await readTool("job_handover", { jobId });
  expect(completed).toMatchObject({
    handoverOn: date,
    punchCompleteOn: date,
    commissioned: true,
    blockers: [],
  });
  expect(await readTool("money_job_evidence", { jobId })).toMatchObject({
    firstInstallOn: date,
    handoverOn: date,
  });
  await tech.get(money + "/profitability").expect(403);
  expect((await autoBill()).issued).toEqual([]);
  expect(await countInvoices()).toHaveLength(3);
  expect(await work(tech, "punch-work")).toEqual([]);
  expect(
    (await db.execute(sql`select 1 from purchasing.orders`)).rows,
  ).toHaveLength(0);
  expect(
    (
      await db.execute(
        sql`select 1 from core.daily_reports where job_id=${jobId}`,
      )
    ).rows,
  ).toHaveLength(1);
  const installed = (
    await db.execute(sql`select e.serial,s.property_id from core.site_equipment e
    join core.service_sites s on s.id=e.site_id where e.job_id=${jobId} and e.source_current and e.removed_at is null order by e.serial`)
  ).rows;
  expect(installed).toEqual([
    { serial: "TESTAMP01", property_id: property.id },
    { serial: "TESTNET01", property_id: property.id },
  ]);
  const guide = (
    await response("Read PM guide", pm.get("/api/service/guides/" + jobId))
  ).guide;
  expect(guide.equipment).toHaveLength(2);
  expect(JSON.stringify(guide)).not.toMatch(
    /73 Other Street|34567|87654|laborHours|priceCents/,
  );
  const pdf = await pm.get(money + "/closeout/guide.pdf").expect(200);
  expect(pdf.headers["content-type"]).toMatch(/pdf/);
  expect(pdf.body.slice(0, 4).toString()).toBe("%PDF");
  const forOwner = (await loadPrincipal(db, owner.id))!;
  const due = (
    await db.execute<{ d: string }>(
      sql`select (${date}::date+interval '6 months')::date::text d`,
    )
  ).rows[0]!.d;
  expect(
    await personalCalls(db, forOwner, addDays(due, -1), jobId),
  ).toHaveLength(0);
  for (const day of [due, addDays(due, 1)]) {
    const reminders = await personalCalls(db, forOwner, day, jobId);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ jobId, dueOn: due });
  }
}
