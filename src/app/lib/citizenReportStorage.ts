export type StoredImage = {
  name: string;
  preview: string;
  type: string;
};

export type CitizenReport = {
  id: string;
  category: string;
  title: string;
  description: string;
  location?: string;
  status: string;
  severity?: string;
  incidentDate?: string;
  incidentTime?: string;
  latitude?: number;
  longitude?: number;
  imageCount?: number;
  images?: StoredImage[];
  submittedBy?: string;
  submittedAt: string;
  staffNotes?: string;
  verificationStatus?: 'new' | 'under_review' | 'verified' | 'flagged';
};

const STORAGE_KEY = 'citizen_reports';

const isValidVerification = (v: any): v is CitizenReport['verificationStatus'] =>
  v === 'new' || v === 'under_review' || v === 'verified' || v === 'flagged';

function normalizeRaw(raw: any): CitizenReport | null {
  if (!raw || typeof raw !== 'object') return null;

  const images = Array.isArray(raw.images)
    ? raw.images.filter((img: any) => img && typeof img.name === 'string' && typeof img.preview === 'string' && typeof img.type === 'string')
    : [];

  const report: CitizenReport = {
    id: String(raw.id || ''),
    category: String(raw.category || ''),
    title: String(raw.title || ''),
    description: String(raw.description || ''),
    location: raw.location ? String(raw.location) : undefined,
    status: String(raw.status || ''),
    severity: raw.severity ? String(raw.severity) : undefined,
    incidentDate: raw.incidentDate ? String(raw.incidentDate) : undefined,
    incidentTime: raw.incidentTime ? String(raw.incidentTime) : undefined,
    latitude: typeof raw.latitude === 'number' ? raw.latitude : typeof raw.latitude === 'string' && raw.latitude !== '' ? Number(raw.latitude) : undefined,
    longitude: typeof raw.longitude === 'number' ? raw.longitude : typeof raw.longitude === 'string' && raw.longitude !== '' ? Number(raw.longitude) : undefined,
    imageCount: typeof raw.imageCount === 'number' ? raw.imageCount : images.length || undefined,
    images,
    submittedBy: raw.submittedBy ? String(raw.submittedBy) : undefined,
    submittedAt: String(raw.submittedAt || new Date().toISOString()),
    staffNotes: typeof raw.staffNotes === 'string' ? raw.staffNotes : undefined,
    verificationStatus: isValidVerification(raw.verificationStatus) ? raw.verificationStatus : 'new',
  };

  return report;
}

export function loadCitizenReports(): CitizenReport[] {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const normalized: CitizenReport[] = parsed.map(normalizeRaw).filter(Boolean) as CitizenReport[];
    return normalized;
  } catch (e) {
    // If parsing fails, return empty array to avoid breaking staff UI
    return [];
  }
}

export function saveCitizenReports(reports: CitizenReport[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(reports));
    try {
      // Notify other listeners in the same origin that reports changed
      try { window.dispatchEvent(new Event('citizen_reports_updated')); } catch {}
    } catch (e) {
      // ignore dispatch issues
    }
  } catch (e) {
    // Best-effort: do not throw in UI
    console.error('Failed to save citizen reports', e);
  }
}

export function addCitizenReport(rawReport: any): CitizenReport[] {
  const existing = loadCitizenReports();
  const normalized = normalizeRaw(rawReport);
  if (!normalized) return existing;
  const updated = [...existing, normalized];
  saveCitizenReports(updated);
  return updated;
}
