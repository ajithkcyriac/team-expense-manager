import type { FastifyInstance } from "fastify";
import { and, asc, count, desc, eq, isNull, sql } from "drizzle-orm";
import {
  MAX_PENDING_SUGGESTIONS_PER_USER,
  categoryCreateSchema,
  categorySuggestionCreateSchema,
  categoryUpdateSchema,
  type CategoryDTO,
  type CategorySuggestionDTO,
} from "@tem/shared";
import { z } from "zod";
import { categories, categorySuggestions, transactions, users } from "../db/schema.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { signedInUser } from "../lib/limits.js";

const idParam = z.object({ id: z.uuid() });

export async function categoryRoutes(app: FastifyInstance) {
  const { db } = app;

  /** Members see the categories they can pick; the admin also sees hidden ones and usage counts. */
  app.get("/", async (req) => {
    const isAdmin = req.authUser.role === "admin";
    const usage = db
      .select({ categoryId: transactions.categoryId, n: count().as("n") })
      .from(transactions)
      .where(isNull(transactions.deletedAt))
      .groupBy(transactions.categoryId)
      .as("usage");
    const rows = await db
      .select({ id: categories.id, name: categories.name, isHidden: categories.isHidden, n: usage.n })
      .from(categories)
      .leftJoin(usage, eq(usage.categoryId, categories.id))
      .where(isAdmin ? undefined : eq(categories.isHidden, false))
      .orderBy(asc(categories.isHidden), asc(categories.name));
    const items: CategoryDTO[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      isHidden: r.isHidden,
      ...(isAdmin ? { usageCount: Number(r.n ?? 0) } : {}),
    }));
    return { items };
  });

  app.post("/", { preHandler: app.requireAdmin }, async (req, reply) => {
    const { name } = categoryCreateSchema.parse(req.body);
    const [row] = await db.insert(categories).values({ name }).returning();
    reply.status(201);
    return { category: { id: row!.id, name: row!.name, isHidden: row!.isHidden } };
  });

  /** Rename, or hide from new entries. Categories in use are never deleted, so old reports stay correct. */
  app.patch("/:id", { preHandler: app.requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = categoryUpdateSchema.parse(req.body);
    const [row] = await db.update(categories).set(input).where(and(eq(categories.id, id))).returning();
    if (!row) throw notFound("Category");
    return { category: { id: row.id, name: row.name, isHidden: row.isHidden } };
  });

  // -------------------------------------------------------------------------
  // Suggestions: anyone signed in asks for a category; the admin accepts or removes it.
  // -------------------------------------------------------------------------

  const sameName = (column: typeof categories.name | typeof categorySuggestions.name, value: string) =>
    sql`lower(${column}) = lower(${value})`;

  /** The admin gets what is waiting, oldest first; anyone else gets their own, newest first. */
  app.get("/suggestions", async (req): Promise<{ items: CategorySuggestionDTO[] }> => {
    const isAdmin = req.authUser.role === "admin";
    const rows = await db
      .select({ s: categorySuggestions, byName: users.name })
      .from(categorySuggestions)
      .leftJoin(users, eq(users.id, categorySuggestions.suggestedBy))
      .where(isAdmin ? eq(categorySuggestions.status, "pending") : eq(categorySuggestions.suggestedBy, req.authUser.id))
      .orderBy(isAdmin ? asc(categorySuggestions.createdAt) : desc(categorySuggestions.createdAt))
      .limit(isAdmin ? 200 : 20);
    return {
      items: rows.map(({ s, byName }) => ({
        id: s.id,
        name: s.name,
        note: s.note,
        status: s.status,
        suggestedBy: s.suggestedBy && byName ? { id: s.suggestedBy, name: byName } : null,
        createdAt: s.createdAt.toISOString(),
        decidedAt: s.decidedAt?.toISOString() ?? null,
      })),
    };
  });

  app.post("/suggestions", { config: { rateLimit: { max: 20, timeWindow: "1 hour", hook: "preHandler", keyGenerator: signedInUser } } }, async (req, reply) => {
    const { name, note } = categorySuggestionCreateSchema.parse(req.body);
    const [existing] = await db.select().from(categories).where(sameName(categories.name, name)).limit(1);
    // A hidden category can still be suggested: accepting it brings it back.
    if (existing && !existing.isHidden) {
      throw conflict("category_exists", `"${existing.name}" is already a category. Pick it from the list`);
    }
    const [{ open } = { open: 0 }] = await db
      .select({ open: count() })
      .from(categorySuggestions)
      .where(and(eq(categorySuggestions.suggestedBy, req.authUser.id), eq(categorySuggestions.status, "pending")));
    if (open >= MAX_PENDING_SUGGESTIONS_PER_USER) {
      throw badRequest("too_many_suggestions", `You have ${open} suggestions waiting for the admin. Send more once those are answered`);
    }
    const [row] = await db.insert(categorySuggestions).values({ name, note, suggestedBy: req.authUser.id }).returning();
    reply.status(201);
    return { suggestion: { id: row!.id, name: row!.name, note: row!.note, status: row!.status } };
  });

  /** Waiting suggestion by id, locked for this transaction; refuses one that was already answered. */
  async function pendingSuggestion(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string) {
    const [s] = await tx.select().from(categorySuggestions).where(eq(categorySuggestions.id, id)).limit(1).for("update");
    if (!s) throw notFound("Suggestion");
    if (s.status !== "pending") throw conflict("already_answered", `That suggestion was already ${s.status}`);
    return s;
  }

  /** Adds the category (or shows a hidden one with that name again) and marks the suggestion accepted. */
  app.post("/suggestions/:id/accept", { preHandler: app.requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    const category = await db.transaction(async (tx) => {
      const s = await pendingSuggestion(tx, id);
      const [match] = await tx.select().from(categories).where(sameName(categories.name, s.name)).limit(1);
      const [cat] = match
        ? match.isHidden
          ? await tx.update(categories).set({ isHidden: false }).where(eq(categories.id, match.id)).returning()
          : [match]
        : await tx.insert(categories).values({ name: s.name }).returning();
      await tx
        .update(categorySuggestions)
        .set({ status: "accepted", categoryId: cat!.id, decidedBy: req.authUser.id, decidedAt: new Date() })
        .where(eq(categorySuggestions.id, s.id));
      return cat!;
    });
    return { category: { id: category.id, name: category.name, isHidden: category.isHidden } };
  });

  app.post("/suggestions/:id/remove", { preHandler: app.requireAdmin }, async (req) => {
    const { id } = idParam.parse(req.params);
    await db.transaction(async (tx) => {
      const s = await pendingSuggestion(tx, id);
      await tx
        .update(categorySuggestions)
        .set({ status: "removed", decidedBy: req.authUser.id, decidedAt: new Date() })
        .where(eq(categorySuggestions.id, s.id));
    });
    return { ok: true };
  });

  /** The person who asked can take back a suggestion the admin hasn't answered yet. */
  app.delete("/suggestions/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const [gone] = await db
      .delete(categorySuggestions)
      .where(
        and(
          eq(categorySuggestions.id, id),
          eq(categorySuggestions.suggestedBy, req.authUser.id),
          eq(categorySuggestions.status, "pending"),
        ),
      )
      .returning({ id: categorySuggestions.id });
    if (!gone) throw notFound("Suggestion");
    return { ok: true };
  });
}
