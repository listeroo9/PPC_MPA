import { useState } from "react";

import { resolveOrdinanceIconUrl } from "../../lib/ordinanceIconLibrary";

/** Pictogram of an ordinance rule. Decorative: the activity text is always beside it. Renders nothing for a missing, unknown or failed image. */
export function ActivityIcon({ iconKey }: { iconKey?: string | null }) {
  const url = resolveOrdinanceIconUrl(iconKey);
  const [failedUrl, setFailedUrl] = useState<string>();
  if (!url || failedUrl === url) return null;
  return <img src={url} alt="" onError={() => setFailedUrl(url)} className="size-10 shrink-0 rounded border border-line-strong bg-surface object-contain p-1" />;
}
