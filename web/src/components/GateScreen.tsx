import { useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../api";
import { inputClassName } from "../ui";
import { GradientEffect } from "./GradientEffect";
import { Button } from "./primitives";

interface GateScreenProps {
  onUnlocked: () => void;
}

// Deliberately minimal per the user's own spec: a password input and a "Go" button in one row,
// with the error below. No card, no logo, nothing worth reading before the password is right.
export function GateScreen({ onUnlocked }: GateScreenProps) {
  const [password, setPassword] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const inputRef = useRef<HTMLInputElement>(null);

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
      // Clicking Go moved focus to the button, and disabling it dropped focus to the body.
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="gradient-surface flex h-screen items-center justify-center bg-app p-[20px]">
      <GradientEffect />
      <h1 className="sr-only">AI Multi-Instance</h1>
      <form onSubmit={handleSubmit} className="gradient-card w-[min(340px,100%)]">
        <div className="flex gap-[8px]">
          <input
            ref={inputRef}
            type="password"
            autoFocus
            autoComplete="current-password"
            aria-label="Password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Password"
            className={`${inputClassName} h-[44px] min-w-0 flex-1`}
          />
          <Button type="submit" variant="primary" disabled={submitting || password.length === 0} className="h-[44px]">
            {submitting ? "…" : "Go"}
          </Button>
        </div>
        {/* Always mounted: the V4 reserves its 9px margin, so the row does not move on error. */}
        <div role="alert" className="mt-[9px] text-[12px] leading-[normal] text-diff-removed">
          {error}
        </div>
      </form>
    </main>
  );
}
