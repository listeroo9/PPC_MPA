import { useLayoutEffect, useSyncExternalStore } from "react";

import { useAuth } from "../contexts/AuthContext";
import { documentTitleFor } from "../lib/documentTitle";
import { useSystemSettings } from "../lib/systemSettings";

/**
 * Keeps the browser tab title in step with the route that is rendered. It subscribes to the router itself (so it works for every route, public
 * or authenticated, and survives layouts mounting and unmounting) and uses the configured system name. Mount it once, next to the router.
 */
/** The part of a data router this needs (structural, so any react-router data router fits). */
interface TitleRouter {
  subscribe: (listener: () => void) => () => void;
  state: { location: { pathname: string } };
}

export function DocumentTitle({ router }: { router: TitleRouter }) {
  const pathname = useSyncExternalStore(
    (onChange) => router.subscribe(onChange),
    () => router.state.location.pathname,
    () => "/",
  );
  const { user } = useAuth();
  const systemName = useSystemSettings(true).systemInformation.name;
  const role = user?.role === "admin" || user?.role === "staff" ? user.role : undefined;
  const title = documentTitleFor(pathname, systemName, role);
  useLayoutEffect(() => { document.title = title; }, [title]);
  return null;
}
