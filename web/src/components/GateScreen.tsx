import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { Button } from "./primitives";

interface GateScreenProps {
  onUnlocked: () => void;
}

// Deliberately minimal per the user's own spec: a password input and a "Go" button, with the
// error between them. No card, no logo, nothing worth reading before the password is right.
export function GateScreen({ onUnlocked }: GateScreenProps) {
  const [password, setPassword] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.login(password);
      onUnlocked();
    } catch (caughtError) {
      setError(caughtError instanceof ApiError ? caughtError.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="flex h-screen items-center justify-center bg-app p-[20px]">
      <h1 className="sr-only">AI Multi-Instance</h1>
      <form onSubmit={handleSubmit} className="flex w-[min(340px,100%)] flex-col items-stretch gap-[12px]">
        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          aria-label="Password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Password"
          className="h-[44px] rounded-md border border-border-strong bg-surface px-[14px] text-[14px] text-txt-bright"
        />
        {error !== null && (
          <div role="alert" className="text-[12px] text-diff-removed">
            {error}
          </div>
        )}
        <Button type="submit" variant="primary" disabled={submitting || password.length === 0} className="h-[44px]">
          {submitting ? "…" : "Go"}
        </Button>
      </form>
    </main>
  );
}
