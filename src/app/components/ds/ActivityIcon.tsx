import { ImageOff } from "lucide-react";
import { useState } from "react";

import { customIconId } from "../../lib/activityIconKeys";
import { resolveOrdinanceIconUrl } from "../../lib/ordinanceIconLibrary";

const FRAME = "size-10 shrink-0 rounded border border-line-strong bg-surface";

/**
 * Pictogram of an ordinance rule (bundled or custom). Decorative: the activity text is always beside it. Renders nothing for a missing,
 * unknown or failed image; with `showUnavailable`, a custom icon that cannot be loaded shows a placeholder instead.
 */
export function ActivityIcon({ iconKey, showUnavailable = false }: { iconKey?: string | null; showUnavailable?: boolean }) {
  const url = resolveOrdinanceIconUrl(iconKey);
  const [failedUrl, setFailedUrl] = useState<string>();
  if (!url) return null;
  if (failedUrl === url) {
    return showUnavailable && customIconId(iconKey)
      ? <span className={`${FRAME} flex items-center justify-center text-fg-muted`} title="Icon unavailable"><ImageOff className="size-5" aria-hidden="true" /><span className="sr-only">Icon unavailable</span></span>
      : null;
  }
  return <img src={url} alt="" onError={() => setFailedUrl(url)} className={`${FRAME} object-contain p-1`} />;
}
