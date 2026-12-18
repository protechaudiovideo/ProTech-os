import { expect, it } from "vitest";
import { resetProjectsApp } from "../../server/projects";
import { createUser, loggedIn, resetDb } from "./helpers";

it("keeps checklist days and projects separate, enforces roles and guards concurrent writes", async () => {
  await resetDb();
  resetProjectsApp();
  await createUser({ email: "tech@example.com", role: "technician", name: "Alex Lee" });
  await createUser({ email: "view@example.com", role: "virtual_assistant" });
  const tech = await loggedIn("tech@example.com");
  const viewer = await loggedIn("view@example.com");
  const make = async (name: string) => {
    const project = await tech.post("/api/projects/projects").send({ name }).expect(201);
    return `/api/projects/projects/${project.body.id}/daily-checklist`;
  };
  const path = await make("Lounge");
  const other = await make("Kitchen");
  const comment = { id: "c", text: "Ready", author: "Fake", at: "invalid" };
  const step = { id: "s", text: "Connect", done: false, comments: [comment] };
  const task = { id: "t", text: "Projector", done: false, comments: [], warning: "", steps: [step] };
  const day = { date: "2027-01-22", revision: 0, critical: "", intent: "",
    crew: [{ id: "a", name: "Alex", summary: "", tasks: [task] }] };
  await viewer.put(path).send(day).expect(403);
  await tech.put(path).send({ ...day, date: "2027-02-30" }).expect(400);
  await tech.put(path).send({ ...day, crew: [...day.crew, ...day.crew] }).expect(400);
  await tech.put(path).send({ ...day, crew: [{...day.crew[0], tasks: [{ ...task, comments: [
    { id: "photo", text: "", documentId: "missing" },
  ] }] }] }).expect(400);
  const saved = (await tech.put(path).send(day).expect(200)).body;
  expect(saved.revision).toBe(1);
  expect(saved.crew[0].tasks[0].steps[0].comments[0]).toMatchObject({ author: "Alex Lee", at: saved.updatedAt });
  await tech.put(path).send(day).expect(409);
  const results = await Promise.all(["A", "B"].map(intent => tech.put(path).send({ ...saved, intent })));
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  await tech.put(path).send({ ...day, date: "2027-01-23" }).expect(200);
  const result = (await viewer.get(path).expect(200)).body;
  expect(result.technicians).toContain("Alex Lee");
  expect(result.days.map((d: { revision: number }) => d.revision)).toEqual([1, 2]);
  expect((await viewer.get(other)).body.days).toEqual([]);
});
