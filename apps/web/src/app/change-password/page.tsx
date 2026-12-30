"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PASSWORD_MIN_LENGTH, type SessionUser } from "@tem/shared";
import { api, errorMessage } from "@/lib/api";
import { keys, useMe } from "@/lib/hooks";
import { Alert, Button, Field, Input, Spinner } from "@/components/ui";
import { AppMark, AuthScreen } from "@/components/auth-screen";

export default function ChangePasswordPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Only for replacing a temporary password at first sign-in. Everyone else changes their
  // password with Forgot password on the sign-in page.
  const forced = me.data?.mustChangePassword === true;
  const saved = useRef(false);
  useEffect(() => {
    if (me.isSuccess && !forced && !saved.current) router.replace("/account");
  }, [me.isSuccess, forced, router]);
  if (!forced) return <Spinner />;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const newPassword = String(f.get("newPassword"));
    if (newPassword !== String(f.get("confirm"))) {
      setError("The two new passwords don't match");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { user } = await api<{ user: SessionUser }>("/auth/change-password", {
        method: "POST",
        body: { currentPassword: String(f.get("currentPassword")), newPassword },
      });
      saved.current = true;
      qc.setQueryData(keys.me, user);
      router.replace("/");
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <AuthScreen>
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-bold">Set your own password</h1>
        <p className="text-sm text-muted">You signed in with a temporary password. Choose a new one to continue.</p>
      </div>
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Temporary password">
          {(id) => <Input id={id} name="currentPassword" type="password" autoComplete="current-password" required />}
        </Field>
        <Field label="New password" hint={`At least ${PASSWORD_MIN_LENGTH} characters. Avoid common ones like 12345678 or password1`}>
          {(id) => <Input id={id} name="newPassword" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />}
        </Field>
        <Field label="Repeat new password">
          {(id) => <Input id={id} name="confirm" type="password" autoComplete="new-password" minLength={PASSWORD_MIN_LENGTH} required />}
        </Field>
        <Button type="submit" loading={busy} className="mt-1 min-h-12 text-base">Save password</Button>
      </form>
    </AuthScreen>
  );
}
