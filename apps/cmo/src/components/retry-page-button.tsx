"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function RetryPageButton() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="button"
      disabled={pending}
      onClick={() => start(() => router.refresh())}
    >
      {pending ? "Trying again…" : "Try again"}
    </button>
  );
}
