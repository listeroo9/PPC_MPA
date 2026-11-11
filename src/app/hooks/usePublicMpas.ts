import { useEffect, useState } from "react";
import { listPublicMpas } from "../api/publicMpas";
import type { MPA } from "../data/mockData";

interface PublicMpaState {
  mpas: MPA[];
  loading: boolean;
  error: string | null;
  /** Reloads the public list (used by the inline Retry after a failure). */
  retry: () => void;
}

export function usePublicMpas(): PublicMpaState {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<PublicMpaState, "retry">>({
    mpas: [],
    loading: true,
    error: null,
  });

  useEffect(() => {
    const controller = new AbortController();
    setState({ mpas: [], loading: true, error: null });
    listPublicMpas(controller.signal)
      .then((mpas) => setState({ mpas, loading: false, error: null }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          mpas: [],
          loading: false,
          error: error instanceof Error ? error.message : "Public MPA data is unavailable.",
        });
      });
    return () => controller.abort();
  }, [attempt]);

  return { ...state, retry: () => setAttempt((value) => value + 1) };
}
