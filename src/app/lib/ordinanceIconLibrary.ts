import { openOrdinanceStorageDatabase, ORDINANCE_ICON_STORE } from "./ordinanceSourceDocumentStorage";

export type OrdinanceIconCategory = "allowed" | "prohibited";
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

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Icon library request failed."));
  });
}

export async function listCustomOrdinanceIcons(): Promise<OrdinanceIconRecord[]> {
  const database = await openOrdinanceStorageDatabase();
  try {
    const transaction = database.transaction(ORDINANCE_ICON_STORE, "readonly");
    return await requestResult(transaction.objectStore(ORDINANCE_ICON_STORE).getAll()) as OrdinanceIconRecord[];
  } finally {
    database.close();
  }
}

export async function loadOrdinanceIconLibrary(): Promise<LoadedOrdinanceIconLibrary> {
  const stored = await listCustomOrdinanceIcons();
  const overrides = new Map(stored.map((icon) => [icon.id, icon]));
  const urls: string[] = [];
  const all = [...bundledIcons, ...stored.filter((icon) => icon.source === "custom")].map((base) => {
    const saved = overrides.get(base.id);
    const combined = saved ? { ...base, ...saved, imageUrl: saved.imageBlob ? URL.createObjectURL(saved.imageBlob) : base.imageUrl } : { ...base };
    if (combined.imageUrl?.startsWith("blob:")) urls.push(combined.imageUrl);
    return combined;
  }).filter((icon) => !icon.deleted);

  return {
    icons: all.sort((left, right) => left.name.localeCompare(right.name)),
    release: () => urls.forEach((url) => URL.revokeObjectURL(url)),
  };
}

export async function saveOrdinanceIcon(icon: OrdinanceIconRecord): Promise<void> {
  const database = await openOrdinanceStorageDatabase();
  try {
    const transaction = database.transaction(ORDINANCE_ICON_STORE, "readwrite");
    await new Promise<void>((resolve, reject) => {
      transaction.objectStore(ORDINANCE_ICON_STORE).put({ ...icon, updatedAt: new Date().toISOString() });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Unable to save icon."));
      transaction.onabort = () => reject(transaction.error || new Error("Icon save was interrupted."));
    });
  } finally {
    database.close();
  }
}

export async function deleteCustomOrdinanceIcon(id: string): Promise<void> {
  const database = await openOrdinanceStorageDatabase();
  try {
    const transaction = database.transaction(ORDINANCE_ICON_STORE, "readwrite");
    await new Promise<void>((resolve, reject) => {
      transaction.objectStore(ORDINANCE_ICON_STORE).delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("Unable to delete icon."));
      transaction.onabort = () => reject(transaction.error || new Error("Icon deletion was interrupted."));
    });
  } finally {
    database.close();
  }
}

export async function setOrdinanceIconActive(id: string, isActive: boolean, actorId?: string): Promise<void> {
  const icons = await listCustomOrdinanceIcons();
  const current = icons.find((icon) => icon.id === id) || bundledIcons.find((icon) => icon.id === id);
  if (!current) throw new Error("Icon not found.");
  await saveOrdinanceIcon({ ...current, isActive, updatedAt: new Date().toISOString(), createdBy: current.createdBy || actorId });
}

export async function isOrdinanceIconInUse(iconKey: string): Promise<boolean> {
  const storageKeys = ["mpa_geometry_store", "mpa_draft_store", "mpa_boundary_requests", "mpa_ordinances"];
  const containsKey = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return value.some(containsKey);
    const record = value as Record<string, unknown>;
    if (["iconKey", "iconId", "icon"].some((key) => record[key] === iconKey)) return true;
    return Object.values(record).some(containsKey);
  };
  return storageKeys.some((key) => {
    try {
      return containsKey(JSON.parse(localStorage.getItem(key) || "null"));
    } catch {
      return false;
    }
  });
}
