import type { ActivityIconDto } from "../api/activityIcons";
import { apiBaseUrl } from "../api/client";
import { bundledIconName, customIconId } from "./activityIconKeys";
import type { OrdinanceIconCategory } from "./ordinanceIconValidation";

export type { OrdinanceIconCategory } from "./ordinanceIconValidation";

export type OrdinanceIconSource = "bundled" | "custom";

export interface OrdinanceIconRecord {
  id: string;
  iconKey: string;
  name: string;
  category: OrdinanceIconCategory;
  source: OrdinanceIconSource;
  isActive: boolean;
  imageUrl: string;
}

const bundledIconUrls = import.meta.glob("../../assets/threats/*.png", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

const bundledIcons: OrdinanceIconRecord[] = Object.entries(bundledIconUrls).map(([path, imageUrl]) => {
  const fileName = path.split("/").pop() || path;
  return {
    id: `bundled:${fileName}`,
    iconKey: fileName,
    name: bundledIconName(fileName),
    category: "prohibited",
    source: "bundled",
    isActive: true,
    imageUrl,
  };
});

export function getBundledOrdinanceIcons(): OrdinanceIconRecord[] {
  return bundledIcons.map((icon) => ({ ...icon }));
}

const customImageUrl = (id: string) => `${apiBaseUrl}/public/activity-icons/${id}/image/`;

/** The image for a rule's icon key: a bundled file, or a custom icon's public image. Undefined for a missing, legacy or malformed key. */
export function resolveOrdinanceIconUrl(iconKey?: string | null): string | undefined {
  if (!iconKey) return undefined;
  const custom = customIconId(iconKey);
  if (custom) return customImageUrl(custom);
  const key = iconKey.trim().replace(/^bundled:/, "");
  return bundledIcons.find((icon) => icon.iconKey === key)?.imageUrl;
}

/** Bundled icons first, then custom ones by name; archived custom icons last. */
export function combineOrdinanceIcons(custom: readonly ActivityIconDto[]): OrdinanceIconRecord[] {
  const uploaded = custom
    .map((icon): OrdinanceIconRecord => ({ ...icon, source: "custom", imageUrl: customImageUrl(icon.id) }))
    .sort((left, right) => Number(right.isActive) - Number(left.isActive) || left.name.localeCompare(right.name));
  return [...getBundledOrdinanceIcons(), ...uploaded];
}
