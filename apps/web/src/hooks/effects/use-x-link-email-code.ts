"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

/** Start the captcha-protected send once when the X callback opens the code form. */
export function useXLinkEmailCode(
  hint: string | undefined,
  sendCode: (hint: string) => Promise<number | null>,
) {
  const [finished, setFinished] = useState(!hint);
  const started = useRef(false);
  const send = useEffectEvent(sendCode);
  useEffect(() => {
    if (!hint || started.current) return;
    started.current = true;
    void send(hint).finally(() => setFinished(true));
  }, [hint]);
  return finished;
}
