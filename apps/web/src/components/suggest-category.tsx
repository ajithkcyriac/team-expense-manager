"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { keys } from "@/lib/hooks";
import { Alert, Button, Field, Input, Modal, Textarea } from "./ui";

/** Name and an optional note; the admin sees both on the Categories page. */
export function SuggestCategoryForm({ onSent, onCancel }: { onSent: (name: string) => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const send = useMutation({
    mutationFn: (body: { name: string; note: string }) => api<{ suggestion: { name: string } }>("/categories/suggestions", { method: "POST", body }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: keys.suggestions });
      onSent(r.suggestion.name);
    },
  });

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    send.mutate(
      { name: String(f.get("name")).trim(), note: String(f.get("note") ?? "").trim() },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {send.error && <Alert>{send.error.message}</Alert>}
      <Field label="Category name">{(id) => <Input id={id} name="name" placeholder="e.g. Shuttering hire" maxLength={60} required />}</Field>
      <Field label="Note for the admin" hint="Optional. What it's for, or an example expense">
        {(id) => <Textarea id={id} name="note" rows={2} maxLength={200} />}
      </Field>
      <div className="flex justify-end gap-2">
        {onCancel && <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>}
        <Button type="submit" loading={send.isPending}>Send to admin</Button>
      </div>
    </form>
  );
}

/** Opened from the entry form, so the entry being typed isn't lost. */
export function SuggestCategoryModal({ open, onClose, onSent }: { open: boolean; onClose: () => void; onSent: (name: string) => void }) {
  return (
    <Modal open={open} onClose={onClose} title="Suggest a category">
      <p className="text-sm text-muted">The admin adds it to the list or removes the suggestion. You can see the answer on the Categories page.</p>
      {open && <SuggestCategoryForm onCancel={onClose} onSent={(name) => { onSent(name); onClose(); }} />}
    </Modal>
  );
}
