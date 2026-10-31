const DATABASE_NAME = "mpa-ordinance-source-documents";
export const ORDINANCE_DOCUMENT_STORE = "documents";
export const ORDINANCE_ICON_STORE = "icons";
const DATABASE_VERSION = 2;

export interface StoredOrdinanceSourceDocument {
  id: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  lastModified: number;
  uploadedAt: string;
  contents: Blob;
}

export function openOrdinanceStorageDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const storeName of [ORDINANCE_DOCUMENT_STORE, ORDINANCE_ICON_STORE]) {
        if (!database.objectStoreNames.contains(storeName)) {
          database.createObjectStore(storeName, { keyPath: "id" });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Unable to open document storage."));
  });
}

export async function listOrdinanceSourceDocuments(): Promise<StoredOrdinanceSourceDocument[]> {
  const database = await openOrdinanceStorageDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(ORDINANCE_DOCUMENT_STORE, "readonly");
    const request = transaction.objectStore(ORDINANCE_DOCUMENT_STORE).getAll();
    request.onsuccess = () => resolve((request.result as StoredOrdinanceSourceDocument[]).sort((left, right) => right.uploadedAt.localeCompare(left.uploadedAt)));
    request.onerror = () => reject(request.error || new Error("Unable to list source documents."));
    transaction.oncomplete = () => database.close();
    transaction.onerror = () => database.close();
  });
}

export async function saveOrdinanceSourceDocument(file: File): Promise<void> {
  const database = await openOrdinanceStorageDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(ORDINANCE_DOCUMENT_STORE, "readwrite");
    const document: StoredOrdinanceSourceDocument = {
      id: `${file.name}:${file.size}:${file.lastModified}`,
      fileName: file.name,
      fileType: file.type || "application/octet-stream",
      fileSize: file.size,
      lastModified: file.lastModified,
      uploadedAt: new Date().toISOString(),
      contents: file,
    };
    transaction.objectStore(ORDINANCE_DOCUMENT_STORE).put(document);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error || new Error("Unable to save the source document."));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error || new Error("Source document storage was interrupted."));
    };
  });
}
