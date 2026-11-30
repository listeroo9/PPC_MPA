import { useActivityIconLabel } from "../hooks/useActivityIcons";
import { ActivityIcon } from "./ds/ActivityIcon";

/** The human name of an icon key (authenticated screens). Never shows the key. */
export function ActivityIconLabel({ iconKey }: { iconKey?: string | null }) {
  return <>{useActivityIconLabel(iconKey)}</>;
}

/** Pictogram and name together, for reviews and summaries. */
export function ActivityIconReference({ iconKey }: { iconKey?: string | null }) {
  return (
    <span className="inline-flex items-center gap-2 align-middle">
      <ActivityIcon iconKey={iconKey} showUnavailable />
      <span><ActivityIconLabel iconKey={iconKey} /></span>
    </span>
  );
}
