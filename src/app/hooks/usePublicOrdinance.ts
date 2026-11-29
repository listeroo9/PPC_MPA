import { useEffect, useState } from "react";

import { getPublicMpaOrdinance, type PublicMpaOrdinance } from "../api/publicOrdinance";

export type PublicLegal =
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; data: PublicMpaOrdinance };

/** Loads the selected MPA's public legal information. A result is only ever shown for the MPA and attempt it was requested for. */
export function usePublicOrdinance(mpaId: string | null): PublicLegal {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data: PublicMpaOrdinance | null } | null>(null);
  const key = `${mpaId}|${attempt}`;

  useEffect(() => {
    if (!mpaId) return;
    const controller = new AbortController();
    setResult(null);
    getPublicMpaOrdinance(mpaId, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch(() => { if (!controller.signal.aborted) setResult({ key, data: null }); });
    return () => controller.abort();
  }, [mpaId, key]);

  if (!result || result.key !== key) return { status: "loading" };
  return result.data ? { status: "ready", data: result.data } : { status: "error", retry: () => setAttempt((value) => value + 1) };
}
