import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_PENDING_SUGGESTIONS_PER_USER } from "@tem/shared";
import { ADMIN, client, login, setup, type Ctx } from "./helpers.js";

let ctx: Ctx;
let admin: ReturnType<typeof client>;
let meera: ReturnType<typeof client>;
let arun: ReturnType<typeof client>;
let meeraCookie: string;
let ip = 20;

/** A member who has already replaced their temporary password. */
async function member(name: string, email: string, password: string) {
  const created = await admin.post("/users", { name, email });
  const temp = client(ctx.app, await login(ctx.app, email, created.body.tempPassword));
  const changed = await temp.post("/auth/change-password", { currentPassword: created.body.tempPassword, newPassword: password });
  expect(changed.status).toBe(200);
  return login(ctx.app, email, password);
}

/** Each call from its own address, so this route's per-address limit doesn't get in the way. */
const suggestAs = (cookie: string, payload: object) =>
  ctx.app.inject({ method: "POST", url: "/categories/suggestions", headers: { cookie }, payload, remoteAddress: `10.2.0.${ip++}` });

beforeAll(async () => {
  ctx = await setup();
  admin = client(ctx.app, await login(ctx.app, ADMIN.email, ADMIN.password));
  meeraCookie = await member("Meera Pillai", "meera@test.local", "copper-lagoon-58-heron");
  meera = client(ctx.app, meeraCookie);
  arun = client(ctx.app, await member("Arun Das", "arun@test.local", "violet-harbour-27-pine"));
});
afterAll(async () => ctx.close());

const categoryNames = async (c: ReturnType<typeof client>) => (await c.get("/categories")).body.items.map((x: { name: string }) => x.name);

describe("category suggestions", () => {
  it("lets a member suggest a category, which waits for the admin", async () => {
    const res = await meera.post("/categories/suggestions", { name: "  Shuttering hire ", note: "Plywood boards for the slab" });
    expect(res.status).toBe(201);
    expect(res.body.suggestion).toMatchObject({ name: "Shuttering hire", note: "Plywood boards for the slab", status: "pending" });

    const waiting = (await admin.get("/categories/suggestions")).body.items;
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ name: "Shuttering hire", status: "pending", suggestedBy: { name: "Meera Pillai" } });

    expect((await meera.get("/categories/suggestions")).body.items.map((s: { name: string }) => s.name)).toEqual(["Shuttering hire"]);
    expect((await arun.get("/categories/suggestions")).body.items).toEqual([]);
    expect(await categoryNames(meera)).not.toContain("Shuttering hire");
  });

  it("only lets the admin accept or remove a suggestion", async () => {
    const [s] = (await admin.get("/categories/suggestions")).body.items;
    expect((await meera.post(`/categories/suggestions/${s.id}/accept`)).status).toBe(403);
    expect((await arun.post(`/categories/suggestions/${s.id}/remove`)).status).toBe(403);
    expect((await admin.get("/categories/suggestions")).body.items).toHaveLength(1);
  });

  it("adds the category when the admin accepts, and tells the member", async () => {
    const [s] = (await admin.get("/categories/suggestions")).body.items;
    const res = await admin.post(`/categories/suggestions/${s.id}/accept`);
    expect(res.status).toBe(200);
    expect(res.body.category).toMatchObject({ name: "Shuttering hire", isHidden: false });

    expect(await categoryNames(meera)).toContain("Shuttering hire");
    expect((await admin.get("/categories/suggestions")).body.items).toEqual([]);
    const [mine] = (await meera.get("/categories/suggestions")).body.items;
    expect(mine.status).toBe("accepted");
    expect(mine.decidedAt).toBeTruthy();

    const again = await admin.post(`/categories/suggestions/${s.id}/accept`);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("already_answered");
  });

  it("drops the suggestion without adding anything when the admin removes it", async () => {
    const created = (await arun.post("/categories/suggestions", { name: "Tea and snacks" })).body.suggestion;
    expect((await admin.post(`/categories/suggestions/${created.id}/remove`)).status).toBe(200);
    expect(await categoryNames(arun)).not.toContain("Tea and snacks");
    const [mine] = (await arun.get("/categories/suggestions")).body.items;
    expect(mine).toMatchObject({ name: "Tea and snacks", status: "removed" });
    expect((await admin.post(`/categories/suggestions/${created.id}/accept`)).status).toBe(409);
    // Removed, so it can be suggested again later.
    expect((await meera.post("/categories/suggestions", { name: "tea and snacks" })).status).toBe(201);
  });

  it("points to an existing category instead of suggesting it again", async () => {
    const res = await meera.post("/categories/suggestions", { name: "shuttering HIRE" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("category_exists");
    expect(res.body.message).toContain('"Shuttering hire" is already a category');
  });

  it("keeps one open suggestion per name, whoever asks", async () => {
    const res = await arun.post("/categories/suggestions", { name: "TEA AND SNACKS" });
    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Someone has already suggested that. It's waiting for the admin");
  });

  it("brings back a hidden category on accept instead of making a second one", async () => {
    const add = await admin.post("/categories", { name: "Crane hire" });
    await admin.patch(`/categories/${add.body.category.id}`, { isHidden: true });
    const s = (await arun.post("/categories/suggestions", { name: "crane hire" })).body.suggestion;
    const res = await admin.post(`/categories/suggestions/${s.id}/accept`);
    expect(res.body.category).toEqual({ id: add.body.category.id, name: "Crane hire", isHidden: false });
    expect((await categoryNames(admin)).filter((n: string) => n.toLowerCase() === "crane hire")).toHaveLength(1);
  });

  it("lets only the person who asked take back a suggestion, and only while it waits", async () => {
    const s = (await arun.post("/categories/suggestions", { name: "Diesel for generator" })).body.suggestion;
    expect((await meera.del(`/categories/suggestions/${s.id}`)).status).toBe(404);
    expect((await arun.del(`/categories/suggestions/${s.id}`)).status).toBe(200);
    expect((await admin.get("/categories/suggestions")).body.items.map((x: { name: string }) => x.name)).not.toContain("Diesel for generator");

    const answered = (await arun.get("/categories/suggestions")).body.items.find((x: { status: string }) => x.status === "accepted");
    expect((await arun.del(`/categories/suggestions/${answered.id}`)).status).toBe(404);
  });

  it("checks the name and the note", async () => {
    expect((await meera.post("/categories/suggestions", { name: "   " })).status).toBe(400);
    expect((await meera.post("/categories/suggestions", { name: "x".repeat(61) })).status).toBe(400);
    expect((await meera.post("/categories/suggestions", { name: "Hoarding", note: "n".repeat(201) })).status).toBe(400);
  });

  it(`stops at ${MAX_PENDING_SUGGESTIONS_PER_USER} open suggestions per person`, async () => {
    const open = (await meera.get("/categories/suggestions")).body.items.filter((s: { status: string }) => s.status === "pending").length;
    for (let i = open; i < MAX_PENDING_SUGGESTIONS_PER_USER; i++) {
      expect((await suggestAs(meeraCookie, { name: `Item ${i}` })).statusCode).toBe(201);
    }
    const over = await suggestAs(meeraCookie, { name: "One too many" });
    expect(over.statusCode).toBe(400);
    expect(over.json().error).toBe("too_many_suggestions");
  });
});
