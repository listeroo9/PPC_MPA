import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { applyUpdate, dismissUpdatePrompt, getPwaUpdateState, subscribePwaUpdate } from "../lib/serviceWorker";

const TOAST_ID = "pwa-update";

/**
 * The update prompt: a persistent, polite (aria-live) notice with a Reload action, using the app's existing toast surface. It never reloads by
 * itself; "Reload" is the user's confirmation, "Later" dismisses it for this tab. A missing lazy chunk raises the same prompt with clearer wording
 * (and cannot be dismissed away, the page cannot continue without the new version). Renders nothing itself; the one mount point is App.tsx.
 */
export function PwaUpdatePrompt() {
  const state = useSyncExternalStore(subscribePwaUpdate, getPwaUpdateState, getPwaUpdateState);

  useEffect(() => {
    if (!state.updateReady || state.dismissed) {
      toast.dismiss(TOAST_ID);
      return;
    }
    const chunk = state.reason === "chunk";
    toast(chunk ? "This page needs the latest version to continue." : "A new version is available.", {
      id: TOAST_ID,
      description: chunk
        ? "Reload to load it. Anything unsaved on this page will be lost, so copy it first if you need it."
        : "Save your work, then reload when you are ready. Nothing reloads automatically.",
      duration: Infinity,
      dismissible: false,
      action: { label: "Reload", onClick: () => applyUpdate() },
      cancel: chunk ? undefined : { label: "Later", onClick: () => dismissUpdatePrompt() },
    });
  }, [state.updateReady, state.dismissed, state.reason]);

  return null;
}
