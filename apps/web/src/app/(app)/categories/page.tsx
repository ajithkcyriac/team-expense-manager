"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CategoryDTO, CategorySuggestionDTO, CategorySuggestionStatus } from "@tem/shared";
import { api } from "@/lib/api";
import { keys, useCategories, useCategorySuggestions, useMe } from "@/lib/hooks";
import { Alert, Badge, Button, Card, Field, Input, Modal, PageHeader, Spinner } from "@/components/ui";
import { SuggestCategoryForm } from "@/components/suggest-category";

const sentOn = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

export default function CategoriesPage() {
  const me = useMe();
  if (!me.data) return <Spinner />;
  return me.data.role === "admin" ? <AdminCategories /> : <MemberCategories />;
}

// ---------------------------------------------------------------------------
// Admin: answer the team's suggestions, add, rename and hide categories
// ---------------------------------------------------------------------------

function AdminCategories() {
  const categories = useCategories();
  const suggestions = useCategorySuggestions();
  const qc = useQueryClient();
  const [renaming, setRenaming] = useState<CategoryDTO | null>(null);
  const [answered, setAnswered] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: keys.categories });
  const add = useMutation({ mutationFn: (name: string) => api("/categories", { method: "POST", body: { name } }), onSuccess: refresh });
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; isHidden?: boolean }) => api(`/categories/${id}`, { method: "PATCH", body }),
    onSuccess: () => { refresh(); setRenaming(null); },
  });
  const answer = useMutation({
    mutationFn: ({ s, action }: { s: CategorySuggestionDTO; action: "accept" | "remove" }) =>
      api(`/categories/suggestions/${s.id}/${action}`, { method: "POST" }),
    onSuccess: (_r, { s, action }) => {
      setAnswered(action === "accept" ? `Added "${s.name}" to the categories.` : `Removed the suggestion "${s.name}".`);
      qc.invalidateQueries({ queryKey: keys.suggestions });
      if (action === "accept") refresh();
    },
    // Someone else may have answered it already: show the list as it is now.
    onError: () => qc.invalidateQueries({ queryKey: keys.suggestions }),
  });

  function onAdd(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const name = String(new FormData(form).get("name")).trim();
    if (name) add.mutate(name, { onSuccess: () => form.reset() });
  }

  const waiting = suggestions.data ?? [];

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <PageHeader title="Categories" subtitle="Used for expenses (debits). Add new ones as the team needs them." />

      {answered && <Alert tone="success">{answered}</Alert>}
      {answer.error && <Alert>{answer.error.message}</Alert>}
      {waiting.length > 0 && (
        <section aria-labelledby="suggested-heading" className="flex flex-col gap-2">
          <h2 id="suggested-heading" className="text-sm font-semibold">Suggested by the team ({waiting.length})</h2>
          <Card className="divide-y divide-line/60">
            {waiting.map((s) => {
              const busy = answer.isPending && answer.variables?.s.id === s.id;
              return (
                <div key={s.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold break-words">{s.name}</p>
                    {s.note && <p className="text-sm break-words text-muted">{s.note}</p>}
                    <p className="pt-1 text-xs text-muted">From {s.suggestedBy?.name ?? "a removed account"}, {sentOn(s.createdAt)}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      className="flex-1 sm:flex-none"
                      loading={busy && answer.variables?.action === "accept"}
                      disabled={busy}
                      onClick={() => answer.mutate({ s, action: "accept" })}
                    >
                      Accept
                    </Button>
                    <Button
                      variant="secondary"
                      className="flex-1 sm:flex-none"
                      loading={busy && answer.variables?.action === "remove"}
                      disabled={busy}
                      onClick={() => answer.mutate({ s, action: "remove" })}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              );
            })}
          </Card>
        </section>
      )}

      <Card className="p-4">
        <form onSubmit={onAdd} className="flex items-end gap-2">
          <Field label="New category" className="flex-1">{(id) => <Input id={id} name="name" placeholder="e.g. Scaffolding hire" maxLength={60} />}</Field>
          <Button type="submit" loading={add.isPending}>Add</Button>
        </form>
        {add.error && <div className="pt-3"><Alert>{add.error.message}</Alert></div>}
      </Card>
      {update.error && !renaming && <Alert>{update.error.message}</Alert>}
      {!categories.data ? <Spinner /> : (
        <Card className="divide-y divide-line/60">
          {categories.data.map((c) => (
            <div key={c.id} className="flex items-center gap-3 px-4 py-3">
              <span className={c.isHidden ? "flex-1 text-muted" : "flex-1"}>{c.name}</span>
              {c.isHidden && <Badge tone="muted">hidden</Badge>}
              <span className="text-xs text-muted">{c.usageCount ?? 0} {c.usageCount === 1 ? "entry" : "entries"}</span>
              <Button size="sm" variant="ghost" className="underline" onClick={() => setRenaming(c)}>Rename</Button>
              <Button size="sm" variant="ghost" className="underline" onClick={() => update.mutate({ id: c.id, isHidden: !c.isHidden })}>{c.isHidden ? "Show again" : "Hide"}</Button>
            </div>
          ))}
        </Card>
      )}
      <p className="text-xs text-muted">A category in use can be hidden from new entries but not deleted, so old reports stay correct.</p>
      {renaming && (
        <Modal open onClose={() => setRenaming(null)} title={`Rename ${renaming.name}`}>
          <form
            onSubmit={(e) => { e.preventDefault(); update.mutate({ id: renaming.id, name: String(new FormData(e.currentTarget).get("name")) }); }}
            className="flex flex-col gap-4"
          >
            {update.error && <Alert>{update.error.message}</Alert>}
            <Field label="Name">{(id) => <Input id={id} name="name" defaultValue={renaming.name} required maxLength={60} />}</Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setRenaming(null)}>Cancel</Button>
              <Button type="submit" loading={update.isPending}>Save</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Members: see the list, suggest a missing category, follow the answer
// ---------------------------------------------------------------------------

const STATUS: Record<CategorySuggestionStatus, { label: string; tone: "neutral" | "active" | "muted" }> = {
  pending: { label: "Waiting", tone: "neutral" },
  accepted: { label: "Added", tone: "active" },
  removed: { label: "Not added", tone: "muted" },
};

function MemberCategories() {
  const categories = useCategories();
  const suggestions = useCategorySuggestions();
  const qc = useQueryClient();
  const [sent, setSent] = useState("");
  const takeBack = useMutation({
    mutationFn: (id: string) => api(`/categories/suggestions/${id}`, { method: "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.suggestions }),
  });
  const mine = suggestions.data ?? [];

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <PageHeader title="Categories" subtitle="Pick one of these for each expense. If one is missing, suggest it and the admin will add it." />

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="font-semibold">Suggest a category</h2>
        {sent && <Alert tone="success">Sent &ldquo;{sent}&rdquo; to the admin.</Alert>}
        <SuggestCategoryForm onSent={(name) => { setSent(name); qc.invalidateQueries({ queryKey: keys.categories }); }} />
      </Card>

      {mine.length > 0 && (
        <section aria-labelledby="mine-heading" className="flex flex-col gap-2">
          <h2 id="mine-heading" className="text-sm font-semibold">Your suggestions</h2>
          {takeBack.error && <Alert>{takeBack.error.message}</Alert>}
          <Card className="divide-y divide-line/60">
            {mine.map((s) => (
              <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words">{s.name}</p>
                  <p className="text-xs text-muted">Sent {sentOn(s.createdAt)}{s.decidedAt ? `, answered ${sentOn(s.decidedAt)}` : ""}</p>
                </div>
                <Badge tone={STATUS[s.status].tone}>{STATUS[s.status].label}</Badge>
                {s.status === "pending" && (
                  <Button variant="ghost" className="underline" loading={takeBack.isPending && takeBack.variables === s.id} onClick={() => takeBack.mutate(s.id)}>
                    Take back
                  </Button>
                )}
              </div>
            ))}
          </Card>
        </section>
      )}

      <section aria-labelledby="current-heading" className="flex flex-col gap-2">
        <h2 id="current-heading" className="text-sm font-semibold">Current categories</h2>
        {!categories.data ? <Spinner /> : (
          <Card className="divide-y divide-line/60">
            {categories.data.map((c) => <p key={c.id} className="px-4 py-3 text-sm">{c.name}</p>)}
          </Card>
        )}
      </section>
    </div>
  );
}
