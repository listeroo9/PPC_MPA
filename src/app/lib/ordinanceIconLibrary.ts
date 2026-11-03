import type { OrdinanceIconCategory } from "./ordinanceIconValidation";
export {
  MAX_ORDINANCE_ICON_BYTES,
  validateOrdinanceIconEditor,
  validateOrdinanceIconImage,
} from "./ordinanceIconValidation";
export type { OrdinanceIconCategory } from "./ordinanceIconValidation";

export type OrdinanceIconSource = "bundled" | "custom";

export interface OrdinanceIconRecord {
  id: string;
  iconKey: string;
  name: string;
  category: OrdinanceIconCategory;
  source: OrdinanceIconSource;
  isActive: boolean;
  imageUrl?: string;
  imageBlob?: Blob;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
  deleted?: boolean;
}

export interface LoadedOrdinanceIconLibrary {
  icons: OrdinanceIconRecord[];
  release: () => void;
}

const bundledIconUrls = import.meta.glob("../../assets/threats/*.png", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

const bundledIcons: OrdinanceIconRecord[] = Object.entries(bundledIconUrls).map(([path, imageUrl]) => {
  const fileName = path.split("/").pop() || path;
  const name = fileName.replace(/\.png$/i, "").split("_").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
  return {
    id: `bundled:${fileName}`,
    iconKey: fileName,
    name,
    category: "prohibited",
    source: "bundled",
    isActive: true,
    imageUrl,
  };
});

export function getBundledOrdinanceIcons(): OrdinanceIconRecord[] {
  return bundledIcons.map((icon) => ({ ...icon }));
}

export async function loadOrdinanceIconLibrary(): Promise<LoadedOrdinanceIconLibrary> {
  return { icons: getBundledOrdinanceIcons(), release: () => undefined };
}
