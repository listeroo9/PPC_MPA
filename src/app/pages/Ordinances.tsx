import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Label } from '../components/ui/label';
import { Checkbox } from '../components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import { Badge } from '../components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { mockOrdinances, Ordinance, OrdinanceRelationship, OrdinanceRelationshipDraft, normalizeOrdinance } from '../data/mockData';
import { useMpa } from '../contexts/MpaContext';
import { logAuditEvent } from '../services/auditLogger';
import { loadOrdinanceIconLibrary } from '../lib/ordinanceIconLibrary';
import { formatArea } from '../lib/formatArea';
import { ordinanceStatus } from '../lib/ordinanceMpaSync';
import { OrdinanceIconSelector } from '../components/OrdinanceIconSelector';
import type { OrdinanceIconCategory } from '../lib/ordinanceIconLibrary';
import type { UserRole } from '../contexts/AuthContext';
import { OrdinanceRecordDetails, OrdinanceRecordEditor } from '../components/OrdinanceRecordEditor';
import { hasDuplicateOrdinanceNumber } from '../lib/ordinanceValidation';
import {
  applyOrdinanceRelationshipChange,
  loadOrdinanceRelationships,
  ordinanceRelationshipsUpdatedEvent,
  saveOrdinanceRelationships,
} from '../lib/ordinanceRelationships';
import { 
  ScrollText, 
  Search,
  FileText,
  Calendar,
  MapPin,
  Filter,
  Plus,
  Edit3,
  Trash2,
  ImagePlus,
} from 'lucide-react';
import type { ImportedOrdinanceData } from '../lib/ordinanceImport';

const createManualSection = () => ({
  id: `sec-${Math.random().toString(36).slice(2, 10)}`,
  number: '',
  title: '',
  content: '',
  section: '',
});

const createManualRule = (prefix: string) => ({
  id: `${prefix}-${Math.random().toString(36).slice(2, 10)}`,
  text: '',
  section: '',
  icon: '',
});

const createManualArea = () => ({
  id: `area-${Math.random().toString(36).slice(2, 10)}`,
  name: '',
  value: '',
  unit: 'hectares',
  scope: '',
});

const createManualRelationship = () => ({
  id: `rel-${Math.random().toString(36).slice(2, 10)}`,
  type: 'amends',
  targetNumber: '',
  targetTitle: '',
  affectedSection: '',
});

const createManualException = () => ({
  id: `exception-${Math.random().toString(36).slice(2, 10)}`,
  text: '',
  section: '',
});

const createManualRawSpatial = () => ({
  sourceType: 'unknown',
  verification: 'unresolved' as const,
  points: [],
});

function hydrateEditForm(ordinance: Ordinance): Ordinance {
  const imported = ordinance.importedData;
  return {
    ...ordinance,
    sections: ordinance.sections ?? imported?.sections.map((section, index) => ({ id: `import-section-${section.number}-${index}`, number: String(section.number), title: section.heading, content: section.text, section: section.section })),
    prohibitedActivities: ordinance.prohibitedActivities ?? imported?.prohibitedActivities.map((item, index) => ({ id: `import-prohibited-${index}`, text: item.description || item.name, section: item.section, icon: item.icon })),
    conditionalActivities: ordinance.conditionalActivities ?? imported?.conditionalActivities.map((item, index) => ({ id: `import-conditional-${index}`, text: item.description || item.name, section: item.section })),
    penalties: ordinance.penalties ?? imported?.penalties.map((item, index) => ({ id: `import-penalty-${index}`, text: item.additionalConsequences.length ? `${item.offense}: ${item.additionalConsequences.join('; ')}` : item.offense, section: item.section })),
    areas: ordinance.areas ?? imported?.areas?.map((item, index) => ({ id: `import-area-${index}`, name: item.areaType || item.scope || 'Declared area', value: String(item.value), unit: item.unit, scope: item.scope })),
    amendmentRelationships: ordinance.amendmentRelationships ?? imported?.amendmentRelationships?.map((item, index) => ({ id: `import-amendment-${index}`, type: item.amendmentType, targetNumber: item.referencedOrdinanceNumber, affectedSection: item.affectedSection })),
    exceptions: ordinance.exceptions ?? imported?.legalRules?.filter((rule) => rule.type === 'exception').map((rule, index) => ({ id: `import-exception-${index}`, text: rule.description, section: rule.section })),
  };
}

function OrdinanceDetails({ ordinance, linkedMpa }: { ordinance: Ordinance; linkedMpa?: { name: string } }) {
  const imported = ordinance.importedData;
  const raw = ordinance.rawSpatialMetadata;
  const sections: Array<{ number: string; title?: string; content: string; source?: string; verification?: string }> = ordinance.sections || imported?.sections?.map((section) => ({ number: String(section.number), title: section.heading, content: section.text, source: section.section || (section.page ? `page ${section.page}` : undefined), verification: section.status === 'confirmed' ? 'confirmed' : section.status })) || [];
  const prohibited: any[] = ordinance.prohibitedActivities || imported?.prohibitedActivities?.map((item) => ({ text: item.name, section: item.section, verification: item.status })) || [];
  const conditional: any[] = ordinance.conditionalActivities || imported?.conditionalActivities?.map((item) => ({ text: item.name, section: item.section, verification: item.status })) || [];
  const penalties: any[] = ordinance.penalties || imported?.penalties?.map((item) => ({ text: item.offense, section: item.section, verification: item.status })) || [];
  const exceptions: any[] = ordinance.exceptions || imported?.legalRules?.filter((rule) => rule.type === 'exception').map((rule) => ({ text: rule.description, section: rule.section, verification: rule.verification })) || [];
  const areas: any[] = imported?.areas || ordinance.areas || [];
  const relationships: any[] = imported?.amendmentRelationships || ordinance.amendmentRelationships || [];
  const hasRich = Boolean(sections.length || prohibited.length || conditional.length || exceptions.length || penalties.length || areas.length || relationships.length || raw || imported?.spatialComponents?.length);
  const state = (value?: string) => value === 'verified' || value === 'confirmed' ? <Badge className="bg-emerald-600">VERIFIED</Badge> : <Badge variant="outline" className="border-amber-400 text-amber-700">UNRESOLVED / NEEDS REVIEW</Badge>;
  return <div className="space-y-4 text-sm"><section className="rounded-md border border-slate-200 p-3"><h3 className="font-semibold">Basic Information</h3><div className="mt-2 grid gap-2 sm:grid-cols-2"><p><span className="text-slate-500">Number:</span> {ordinance.number}</p><p><span className="text-slate-500">Enacted:</span> {ordinance.dateEnacted || 'Not available'}</p><p><span className="text-slate-500">Title:</span> {ordinance.title}</p><p><span className="text-slate-500">Linked MPA:</span> {linkedMpa?.name || 'Not linked'}</p></div><p className="mt-2 text-slate-600">{ordinance.summary}</p></section>{hasRich ? <>{sections.length > 0 && <details open><summary className="cursor-pointer font-semibold">Legal Sections ({sections.length})</summary><div className="mt-2 space-y-2">{sections.map((section, index) => <article key={`${section.number}-${index}`} className="rounded-md border border-slate-200 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-semibold">Section {section.number || index + 1}{section.title ? `: ${section.title}` : ''}</h4>{state(section.verification)}</div><p className="mt-2 whitespace-pre-wrap text-slate-700">{section.content}</p>{section.source && <p className="mt-1 text-xs text-slate-500">Source: {section.source}</p>}</article>)}</div></details>}{[['Prohibited Activities', prohibited], ['Conditional Activities', conditional], ['Exceptions', exceptions], ['Penalties', penalties]].map(([label, items]) => Array.isArray(items) && items.length > 0 && <details key={String(label)}><summary className="cursor-pointer font-semibold">{label} ({items.length})</summary><ul className="mt-2 space-y-2">{items.map((item: any, index: number) => <li key={`${item.text}-${index}`} className="rounded-md bg-slate-50 p-2">{item.text}{item.section && <span className="ml-2 text-xs text-slate-500">Section {item.section}</span>}<span className="ml-2">{state(item.verification)}</span></li>)}</ul></details>)}{relationships.length > 0 && <details><summary className="cursor-pointer font-semibold">Amendment / Lifecycle Relationships</summary><div className="mt-2 space-y-2">{relationships.map((item: any, index: number) => <p key={`${item.referencedOrdinanceNumber || item.targetNumber}-${index}`} className="rounded-md bg-slate-50 p-2">{item.amendmentType || item.type}: {item.referencedOrdinanceNumber || item.targetNumber || 'Unresolved'} {item.targetTitle || ''}</p>)}</div></details>}{areas.length > 0 && <details><summary className="cursor-pointer font-semibold">Declared Areas & Components</summary><div className="mt-2 space-y-2">{areas.map((item: any, index: number) => <p key={`${item.name || item.value}-${index}`} className="rounded-md bg-slate-50 p-2">{item.name || item.scope || 'Area'}: {item.value ?? item.declaredAreaHa} {item.unit || 'hectares'}</p>)}</div></details>}{raw && <details open><summary className="cursor-pointer font-semibold">Raw / Unresolved Spatial Information</summary><div className="mt-2 space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3"><div className="flex flex-wrap items-center gap-2">Source type: {raw.sourceType || 'unknown'} {state(raw.verification)}</div>{raw.rawDescription && <p>Legal description: {raw.rawDescription}</p>}{raw.rawCoordinateText && <p>Raw coordinates: {raw.rawCoordinateText}</p>}<p>CRS: {raw.crsText || 'Unknown / requires verification'}</p>{raw.unresolvedNote && <p>Note: {raw.unresolvedNote}</p>}{raw.points?.map((point, index) => <p key={`${point.label}-${index}`}>Point {point.label}: {point.status} {point.sourceNote && `- ${point.sourceNote}`}</p>)}</div></details>}</> : null}{imported && <details><summary className="cursor-pointer font-semibold">Source / Verification</summary><div className="mt-2 rounded-md bg-slate-50 p-3">{state(imported.verification)} <span className="ml-2">{imported.sourceDocument.fileName || 'Manual record'}</span></div></details>}</div>;
}

function ManualSpecialFields({ data, update }: { data: Ordinance; update: (field: keyof Ordinance, value: any) => void }) {
  const exceptions = data.exceptions || [];
  const raw: NonNullable<Ordinance['rawSpatialMetadata']> = data.rawSpatialMetadata || createManualRawSpatial();
  const setRaw = (field: string, value: any) => update('rawSpatialMetadata', { ...raw, [field]: value });
  return <div className="space-y-4"><div className="space-y-2"><div className="flex items-center justify-between"><Label className="font-medium">Exceptions</Label><Button type="button" variant="outline" size="sm" onClick={() => update('exceptions', [...exceptions, createManualException()])}>Add exception</Button></div>{exceptions.map((item, index) => <div key={item.id} className="grid gap-2 md:grid-cols-[1.3fr_0.7fr_auto]"><Input placeholder="Exception or legal text" value={item.text || ''} onChange={(event) => update('exceptions', exceptions.map((entry, entryIndex) => entryIndex === index ? { ...entry, text: event.target.value } : entry))} /><Input placeholder="Section or reference" value={item.section || ''} onChange={(event) => update('exceptions', exceptions.map((entry, entryIndex) => entryIndex === index ? { ...entry, section: event.target.value } : entry))} /><Button type="button" variant="ghost" size="sm" onClick={() => update('exceptions', exceptions.filter((_, entryIndex) => entryIndex !== index))}>Remove</Button></div>)}</div><div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3"><Label className="font-medium">Raw / Unresolved Spatial Information</Label><p className="text-xs text-amber-800">Preserve source values without converting coordinates or generating geometry.</p><div className="grid gap-2 md:grid-cols-2"><Select value={raw.sourceType || 'unknown'} onValueChange={(value) => setRaw('sourceType', value)}><SelectTrigger><SelectValue placeholder="Coordinate source type" /></SelectTrigger><SelectContent>{['geographic-dms', 'geographic-decimal', 'projected', 'local-grid', 'bearing-distance', 'unknown'].map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select><Input placeholder="CRS raw text (optional)" value={raw.crsText || ''} onChange={(event) => setRaw('crsText', event.target.value)} /></div><Textarea placeholder="Raw spatial/legal description" value={raw.rawDescription || ''} onChange={(event) => setRaw('rawDescription', event.target.value)} rows={3} /><Textarea placeholder="Raw coordinate text" value={raw.rawCoordinateText || ''} onChange={(event) => setRaw('rawCoordinateText', event.target.value)} rows={2} /><div className="grid gap-2 md:grid-cols-2"><Input placeholder="Source page/reference" value={raw.sourceReference || ''} onChange={(event) => setRaw('sourceReference', event.target.value)} /><Input placeholder="Unresolved note" value={raw.unresolvedNote || ''} onChange={(event) => setRaw('unresolvedNote', event.target.value)} /></div><div className="flex items-center gap-2"><Badge variant="outline" className="border-amber-400 text-amber-700">UNRESOLVED / NEEDS REVIEW</Badge><span className="text-xs text-amber-800">Unknown CRS remains unknown.</span></div><div className="flex items-center justify-between"><Label className="text-sm">Unresolved points</Label><Button type="button" variant="outline" size="sm" onClick={() => setRaw('points', [...(raw.points || []), { label: String((raw.points || []).length + 1), status: 'unresolved' as const }])}>Add point</Button></div>{(raw.points || []).map((point, index) => <div key={`${point.label}-${index}`} className="grid gap-2 md:grid-cols-[0.4fr_1fr_auto]"><Input placeholder="Point label" value={point.label} onChange={(event) => setRaw('points', (raw.points || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, label: event.target.value } : entry))} /><Input placeholder="Source note" value={point.sourceNote || ''} onChange={(event) => setRaw('points', (raw.points || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, sourceNote: event.target.value } : entry))} /><Button type="button" variant="ghost" size="sm" onClick={() => setRaw('points', (raw.points || []).filter((_, entryIndex) => entryIndex !== index))}>Remove</Button></div>)}</div></div>;
}

function ApprovedOrdinanceDetails({ data }: { data: ImportedOrdinanceData }) {
  return <div className="space-y-4 text-sm"><div className="rounded-md border border-emerald-200 bg-emerald-50 p-3"><p className="font-semibold text-emerald-900">Approved ordinance package</p><p className="mt-1 text-xs text-emerald-800">Legal approval and spatial publication are tracked separately.</p></div><div className="grid gap-3 sm:grid-cols-2"><div><p className="text-gray-500">Issuing body</p><p className="font-medium">{data.issuingBody || 'Not available'}</p></div><div><p className="text-gray-500">Source</p><p className="font-medium">{data.sourceDocument.fileName || 'Not available'}</p><p className="text-xs text-gray-500">{data.sourceDocument.pageCount ? `${data.sourceDocument.pageCount} pages` : data.sourceDocument.fileType}</p></div><div><p className="text-gray-500">Locations</p><p className="font-medium">{[...(data.locations || []), data.location].filter(Boolean).join(', ') || 'Not available'}</p></div><div><p className="text-gray-500">Barangays</p><p className="font-medium">{[...(data.barangays || []), data.barangay].filter(Boolean).join(', ') || 'Not available'}</p></div></div>{data.dates && data.dates.length > 0 && <details open><summary className="cursor-pointer font-semibold">Dates</summary><div className="mt-2 space-y-1">{data.dates.map((date, index) => <p key={`${date.role}-${index}`}><span className="font-medium capitalize">{date.role}:</span> {date.value}</p>)}</div></details>}{data.areas && data.areas.length > 0 && <details><summary className="cursor-pointer font-semibold">Areas</summary><div className="mt-2 space-y-1">{data.areas.map((areaValue, index) => <p key={`${areaValue.value}-${index}`}><span className="font-medium">{areaValue.value} {areaValue.unit}</span> &bull; {areaValue.scope || 'unscoped'} &bull; {areaValue.areaType}</p>)}</div></details>}{data.amendmentRelationships && data.amendmentRelationships.length > 0 && <details><summary className="cursor-pointer font-semibold">Amendments</summary><div className="mt-2 space-y-1">{data.amendmentRelationships.map((relationship, index) => <p key={`${relationship.referencedOrdinanceNumber}-${index}`}>{relationship.amendmentType} Ordinance {relationship.referencedOrdinanceNumber}{relationship.affectedSection ? `, ${relationship.affectedSection}` : ''}</p>)}</div></details>}<details><summary className="cursor-pointer font-semibold">Legal sections ({data.sections.length})</summary><div className="mt-2 space-y-2">{data.sections.map((section) => <div key={section.number} className="rounded-md bg-gray-50 p-2"><p className="font-medium">Section {section.number}: {section.heading}</p><p className="mt-1 whitespace-pre-wrap text-xs text-gray-600">{section.text}</p></div>)}</div></details>{data.legalRules && data.legalRules.length > 0 && <details><summary className="cursor-pointer font-semibold">Rules and penalties</summary><div className="mt-2 space-y-1">{data.legalRules.map((rule, index) => <p key={`${rule.type}-${index}`}><span className="font-medium">{rule.type}:</span> {rule.description}</p>)}</div></details>}{data.spatialComponents && data.spatialComponents.length > 0 && <details><summary className="cursor-pointer font-semibold">Spatial components ({data.spatialComponents.length})</summary><div className="mt-2 space-y-2">{data.spatialComponents.map((component) => <div key={component.id} className="rounded-md border border-gray-200 p-2"><p className="font-medium">{component.name}</p><p className="text-xs text-gray-500">{component.zone || component.type || 'Component'} &bull; geometry {component.geometry?.status || 'none'}</p>{component.coordinateTables?.map((table) => <p key={table.id} className="text-xs text-gray-600">{table.label || 'Coordinate table'}: {table.points.length} rows &bull; {table.sourceColumnOrder || 'source order unknown'} &bull; {table.verification || 'unreviewed'}</p>)}</div>)}</div></details>}{data.mapReferences && data.mapReferences.length > 0 && <details><summary className="cursor-pointer font-semibold">Maps and figures</summary><div className="mt-2 space-y-1">{data.mapReferences.map((reference) => <p key={reference.label}>{reference.label} &bull; page {reference.page ?? 'unknown'}</p>)}</div></details>}<div className="rounded-md border border-gray-200 bg-gray-50 p-3 text-xs"><p className="font-semibold">Verification</p><p className="mt-1">{data.verification || data.reviewStatus}</p><p>Spatial review: {data.spatialReviewRequired ? 'Pending' : 'Complete'}</p></div></div>;
}

export function Ordinances() {
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'amended' | 'repealed' | 'replaced'>('all');

  const { user } = useAuth();
  const navigate = useNavigate();
  const { submitRequest } = useData();
  const { allMpas, activeMpas, updateLinkedOrdinance, deleteOrdinanceRecord, retireOrdinance, reactivateOrdinance } = useMpa();

  const [ordinances, setOrdinances] = useState<Ordinance[]>([]);
  const [relationships, setRelationships] = useState<OrdinanceRelationship[]>([]);
  const [selectedOrdinance, setSelectedOrdinance] = useState<Ordinance | null>(null);
  const [showDetailsDialog, setShowDetailsDialog] = useState(false);
  const [editFormData, setEditFormData] = useState<Ordinance | null>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [addFormData, setAddFormData] = useState<Ordinance | null>(null);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [deleteOrdinanceId, setDeleteOrdinanceId] = useState<string | null>(null);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [showStaffConfirmDialog, setShowStaffConfirmDialog] = useState(false);
  const [staffPendingAction, setStaffPendingAction] = useState<'create' | 'update' | 'delete' | null>(null);
  const [staffPendingData, setStaffPendingData] = useState<Ordinance | null>(null);
  const [staffPendingRelationshipChange, setStaffPendingRelationshipChange] = useState<OrdinanceRelationshipDraft | undefined>();
  const [staffPendingRecordId, setStaffPendingRecordId] = useState<string | undefined | null>(null);
  const [staffPendingPrevious, setStaffPendingPrevious] = useState<any | null>(null);
  const [staffJustification, setStaffJustification] = useState('');
  const ordinancePendingDelete = ordinances.find((ordinance) => ordinance.id === deleteOrdinanceId);
  const linkedMpaPendingDelete = ordinancePendingDelete?.mpaId
    ? allMpas.find((mpa) => mpa.id === ordinancePendingDelete.mpaId)
    : undefined;

  const getStatusLabels = (ordinance: Ordinance): string[] => {
    const labels: string[] = [];

    if (ordinance.isRetired) return ['Retired'];
    
    // Legal status (mutually exclusive)
    if (ordinance.isRepealed) {
      labels.push('Repealed');
    } else if (ordinance.isActive) {
      labels.push('Active');
    }
    
    // Modifiers (can coexist with legal status)
    if (ordinance.isAmended) {
      labels.push('Amended');
    }
    if (ordinance.isReplaced) {
      labels.push('Replaced');
    }
    
    return labels.length > 0 ? labels : ['Active'];
  };

  const getStatusBadgeColor = (label: string): string => {
    switch (label) {
      case 'Active':
        return 'bg-green-600';
      case 'Amended':
        return 'bg-amber-600';
      case 'Replaced':
        return 'bg-blue-600';
      case 'Repealed':
        return 'bg-red-600';
      default:
        return 'bg-gray-600';
    }
  };

  const filteredOrdinances = ordinances.filter(ord => {
    const matchesSearch = ord.number.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         ord.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         ord.summary.toLowerCase().includes(searchTerm.toLowerCase());
    
    let matchesStatus = false;
    if (statusFilter === 'all') {
      matchesStatus = true;
    } else if (statusFilter === 'active') {
      matchesStatus = ord.isActive;
    } else if (statusFilter === 'amended') {
      matchesStatus = ord.isAmended;
    } else if (statusFilter === 'repealed') {
      matchesStatus = ord.isRepealed;
    } else if (statusFilter === 'replaced') {
      matchesStatus = ord.isReplaced;
    }
    
    return matchesSearch && matchesStatus;
  });

  const canViewOrdinances =
    user?.role === 'staff' ||
    user?.role === 'admin';

  const canManageOrdinances = user?.role === 'admin' || user?.role === 'staff';

  useEffect(() => {
    const storedOrdinances = localStorage.getItem('mpa_ordinances');
    let loadedStored = false;
    if (storedOrdinances) {
      try {
        const parsed = JSON.parse(storedOrdinances);
        if (Array.isArray(parsed)) {
          setOrdinances(parsed.map(normalizeOrdinance));
          loadedStored = true;
        }
      } catch {
        // ignore invalid storage data
      }
    }

    if (!loadedStored) setOrdinances(mockOrdinances);
    const reloadRelationships = () => setRelationships(loadOrdinanceRelationships());
    reloadRelationships();
    const reload = () => {
      try {
        const parsed = JSON.parse(localStorage.getItem('mpa_ordinances') || '[]');
        if (Array.isArray(parsed)) setOrdinances(parsed.map(normalizeOrdinance));
      } catch { /* Keep the current list when storage is malformed. */ }
    };
    window.addEventListener('ordinance-updated', reload);
    window.addEventListener('storage', reload);
    window.addEventListener(ordinanceRelationshipsUpdatedEvent, reloadRelationships);
    window.addEventListener('storage', reloadRelationships);
    return () => {
      window.removeEventListener('ordinance-updated', reload);
      window.removeEventListener('storage', reload);
      window.removeEventListener(ordinanceRelationshipsUpdatedEvent, reloadRelationships);
      window.removeEventListener('storage', reloadRelationships);
    };
  }, []);

  const saveOrdinances = (updatedOrdinances: Ordinance[]) => {
    setOrdinances(updatedOrdinances);
    localStorage.setItem('mpa_ordinances', JSON.stringify(updatedOrdinances));
    try {
      window.dispatchEvent(new Event('ordinance-updated'));
    } catch {
      // ignore
    }
  };

  const applyRelationshipDraft = (
    updatedOrdinances: Ordinance[],
    sourceOrdinanceId: string,
    draft?: OrdinanceRelationshipDraft,
  ): OrdinanceRelationship[] | null => {
    const result = applyOrdinanceRelationshipChange(relationships, updatedOrdinances, sourceOrdinanceId, draft);
    if (result.error) {
      toast.error(result.error);
      return null;
    }
    return result.relationships;
  };

  const openEditDialog = (ordinance: Ordinance) => {
    setSelectedOrdinance(ordinance);
    setEditFormData(hydrateEditForm(ordinance));
    setFormErrors({});
    setShowEditDialog(true);
  };

  const closeEditDialog = () => {
    setShowEditDialog(false);
    setSelectedOrdinance(null);
    setEditFormData(null);
    setFormErrors({});
  };

  const openAddDialog = () => {
    const newOrdinance: Ordinance = {
      id: `ord-${Math.random().toString(36).slice(2, 10)}`,
      number: '',
      title: '',
      dateEnacted: '',
      mpaId: undefined,
      legalStatus: 'active',
      summary: '',
      isActive: true,
      isAmended: false,
      isRepealed: false,
      isReplaced: false,
      permittedActivities: [],
      prohibitedActivities: [],
      restrictions: [],
      penalties: [],
    };
    setAddFormData(newOrdinance);
    setFormErrors({});
    setShowAddDialog(true);
  };

  const closeAddDialog = () => {
    setShowAddDialog(false);
    setAddFormData(null);
    setFormErrors({});
  };

  const handleEditField = (field: keyof Ordinance, value: string | boolean | any[] | undefined) => {
    setEditFormData((prev) =>
      prev ? { ...prev, [field]: value } as Ordinance : prev,
    );
  };

  const updateManualArray = (
    target: 'edit',
    field: 'sections' | 'prohibitedActivities' | 'conditionalActivities' | 'penalties' | 'amendmentRelationships' | 'areas' | 'spatialComponents',
    nextItems: any[],
  ) => {
    setEditFormData((prev) => (prev ? { ...prev, [field]: nextItems } : prev));
  };

  const validateForm = () => {
    if (!editFormData) {
      return false;
    }

    const errors: Record<string, string> = {};

    if (!editFormData.number.trim()) {
      errors.number = 'Ordinance number is required.';
    }

    if (!editFormData.title.trim()) {
      errors.title = 'Ordinance title is required.';
    }

    if (!editFormData.summary.trim()) {
      errors.summary = 'Summary is required.';
    }

    if (!editFormData.dateEnacted.trim()) {
      errors.dateEnacted = 'Date enacted is required.';
    }

    // Legal status must be set (either active or repealed)
    const hasLegalStatus = editFormData.isActive || editFormData.isRepealed;
    if (!hasLegalStatus) {
      errors.status = 'Please select a legal status (Active or Repealed).';
    }

    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSaveChanges = () => {
    if (!editFormData || !validateForm()) {
      return;
    }

    const hadLegalContent = Boolean(selectedOrdinance && [
      selectedOrdinance.sections,
      selectedOrdinance.prohibitedActivities,
      selectedOrdinance.conditionalActivities,
      selectedOrdinance.penalties,
      selectedOrdinance.areas,
      selectedOrdinance.amendmentRelationships,
      selectedOrdinance.exceptions,
    ].some((items) => items && items.length > 0));
    const hasLegalContent = [
      editFormData.sections,
      editFormData.prohibitedActivities,
      editFormData.conditionalActivities,
      editFormData.penalties,
      editFormData.areas,
      editFormData.amendmentRelationships,
      editFormData.exceptions,
    ].some((items) => items && items.length > 0);
    if (hadLegalContent && !hasLegalContent && !window.confirm('All reviewed legal content will be removed. Continue only if this deletion is intentional.')) {
      return;
    }

    // Staff must submit update requests; admins apply directly
    if (user?.role === 'staff') {
      setStaffPendingAction('update');
      setStaffPendingData({ ...editFormData });
      setStaffPendingRecordId(editFormData.id);
      setStaffPendingPrevious({
        id: editFormData.id,
        title: editFormData.title,
        description: editFormData.summary,
        category: 'ordinance',
        createdBy: '',
        createdAt: '',
        updatedAt: '',
      });
      setStaffJustification('');
      setShowStaffConfirmDialog(true);
      return;
    }

    const updatedOrdinances = ordinances.map((ordinance) =>
      ordinance.id === editFormData.id
        ? {
            ...editFormData,
            mpaId:
              editFormData.mpaId === 'none' || !editFormData.mpaId
                ? undefined
                : editFormData.mpaId,
          }
        : ordinance,
    );

    saveOrdinances(updatedOrdinances);
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Ordinance Legal Content Updated',
      target: editFormData.number || editFormData.id,
      details: 'Updated reviewed ordinance metadata or legal content.',
      status: 'Success',
      module: 'Ordinance System',
    });
    closeEditDialog();
    toast.success('Ordinance updated successfully.');
  };

  const handleSaveEditedOrdinance = (edited: Ordinance, relationshipDraft?: OrdinanceRelationshipDraft) => {
    if (!edited.number.trim() || !edited.title.trim()) {
      toast.error('Ordinance number and title are required.');
      return;
    }
    const updatedRecord = {
      ...edited,
      mpaId: edited.mpaId === 'none' || !edited.mpaId ? undefined : edited.mpaId,
    };
    const updatedOrdinances = ordinances.map((ordinance) =>
      ordinance.id === updatedRecord.id ? updatedRecord : ordinance,
    );
    const nextRelationships = applyRelationshipDraft(updatedOrdinances, updatedRecord.id, relationshipDraft);
    if (!nextRelationships) return;

    if (user?.role === 'staff') {
      setStaffPendingAction('update');
      setStaffPendingData(updatedRecord);
      setStaffPendingRelationshipChange(relationshipDraft);
      setStaffPendingRecordId(updatedRecord.id);
      setStaffPendingPrevious({
        id: updatedRecord.id,
        title: updatedRecord.title,
        description: updatedRecord.summary,
        category: 'ordinance',
        createdBy: '',
        createdAt: '',
        updatedAt: '',
      });
      setStaffJustification('');
      setShowStaffConfirmDialog(true);
      return;
    }

    updateLinkedOrdinance(updatedRecord, {
      previousMpaId: selectedOrdinance?.mpaId,
      previousOrdinance: selectedOrdinance ?? undefined,
    });
    saveOrdinances(updatedOrdinances);
    saveOrdinanceRelationships(nextRelationships);
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Ordinance Legal Content Updated',
      target: updatedRecord.number || updatedRecord.id,
      details: 'Updated structured ordinance metadata and linked MPA details.',
      status: 'Success',
      module: 'Ordinance System',
    });
    closeEditDialog();
    toast.success('Ordinance updated successfully.');
  };

  const handleAddOrdinance = (createdOrdinance: Ordinance, relationshipDraft?: OrdinanceRelationshipDraft) => {
    const errors: Record<string, string> = {};
    if (!createdOrdinance.number.trim()) errors.number = 'Ordinance number is required.';
    if (!createdOrdinance.title.trim()) errors.title = 'Ordinance title is required.';
    if (!createdOrdinance.summary.trim()) errors.summary = 'Summary / Purpose is required.';
    if (!createdOrdinance.dateEnacted.trim()) errors.dateEnacted = 'Date enacted / approved is required.';
    if (!createdOrdinance.mpaId) errors.mpaId = 'Related MPA is required.';
    if (createdOrdinance.isActive === createdOrdinance.isRepealed) errors.status = 'Select Active or Repealed.';
    if (hasDuplicateOrdinanceNumber(ordinances, createdOrdinance.number)) {
      errors.number = 'An ordinance with this number already exists.';
    }
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      toast.error(Object.values(errors)[0]);
      return;
    }

    setFormErrors({});
    const payload: Ordinance = {
      ...createdOrdinance,
      id: createdOrdinance.id || `ord-${Math.random().toString(36).slice(2, 10)}`,
      mpaId: createdOrdinance.mpaId,
    };
    const updatedOrdinances = [...ordinances, payload];
    const nextRelationships = applyRelationshipDraft(updatedOrdinances, payload.id, relationshipDraft);
    if (!nextRelationships) return;

    // If staff, create a pending create request instead of applying directly
    if (user?.role === 'staff') {
      setStaffPendingAction('create');
      setStaffPendingData(payload);
      setStaffPendingRelationshipChange(relationshipDraft);
      setStaffPendingRecordId(payload.id);
      setStaffPendingPrevious(null);
      setStaffJustification('');
      setShowStaffConfirmDialog(true);
      closeAddDialog();
      return;
    }

    saveOrdinances(updatedOrdinances);
    saveOrdinanceRelationships(nextRelationships);
    updateLinkedOrdinance(payload, { designateSnapshot: true });
    closeAddDialog();
    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Ordinance Created',
      target: payload.number,
      details: 'Created a structured ordinance and synchronized its linked MPA details.',
      status: 'Success',
      module: 'Ordinance System',
    });
    toast.success('Ordinance added successfully.');
  };

  const openDeleteDialog = (ordinanceId: string) => {
    setDeleteOrdinanceId(ordinanceId);
    setShowDeleteDialog(true);
  };

  const handleDeleteOrdinance = () => {
    if (!deleteOrdinanceId) {
      return;
    }

    const target = ordinances.find((o) => o.id === deleteOrdinanceId);
    if (!target) {
      setShowDeleteDialog(false);
      setDeleteOrdinanceId(null);
      return;
    }

    if (user?.role === 'staff') {
      setStaffPendingAction('delete');
      setStaffPendingData(target);
      setStaffPendingRecordId(deleteOrdinanceId);
      setStaffPendingPrevious({
        id: target.id,
        title: target.title,
        description: target.summary,
        category: 'ordinance',
        createdBy: '',
        createdAt: '',
        updatedAt: '',
      });
      setStaffJustification('');
      setShowStaffConfirmDialog(true);
      setShowDeleteDialog(false);
      setDeleteOrdinanceId(null);
      return;
    }

    const updatedOrdinances = ordinances.filter((ordinance) => ordinance.id !== deleteOrdinanceId);
    try {
      const deleted = deleteOrdinanceRecord(target, updatedOrdinances);
      if (!deleted) {
        toast.error('Permanent deletion is blocked. The ordinance remains unchanged; retire it instead.');
        setShowDeleteDialog(false);
        setDeleteOrdinanceId(null);
        return;
      }
      setOrdinances(updatedOrdinances);
      setShowDeleteDialog(false);
      setDeleteOrdinanceId(null);
      toast.success('Ordinance deleted successfully.');
    } catch (error) {
      console.error("Unable to delete ordinance and synchronize its linked MPA.", error);
      toast.error("The ordinance could not be deleted. No changes were saved.");
    }
  };

  const handleRetireOrdinance = () => {
    if (!deleteOrdinanceId) return;
    const target = ordinances.find((o) => o.id === deleteOrdinanceId);
    if (!target) return;

    if (user?.role === 'staff') {
      setStaffPendingAction('update');
      setStaffPendingData({ ...target, ordinanceLifecycleAction: 'retire' });
      setStaffPendingRecordId(target.id);
      setStaffPendingPrevious({
        id: target.id,
        title: target.title,
        description: target.summary,
        category: 'ordinance',
        createdBy: '',
        createdAt: '',
        updatedAt: '',
      });
      setStaffJustification('');
      setShowStaffConfirmDialog(true);
      setShowDeleteDialog(false);
      setDeleteOrdinanceId(null);
      return;
    }

    const success = retireOrdinance(target.id, 'Retired by administrator');
    setShowDeleteDialog(false);
    setDeleteOrdinanceId(null);
    if (success) {
      toast.success(`${target.number} has been retired and preserved in legal history.`);
      return;
    }
    toast.error('The ordinance could not be retired.');
  };

  const handleReactivateOrdinance = (ordinance: Ordinance) => {
    if (user?.role !== 'admin') return;
    if (reactivateOrdinance(ordinance.id)) {
      toast.success(`${ordinance.number} is active again.`);
    } else {
      toast.error('The ordinance could not be reactivated.');
    }
  };

  const applyChangeRequest = (req: any) => {
    // This function is no longer used; approval logic is in DataContext
  };

  const approveChangeRequest = (id: string) => {
    // This function is no longer used; approval logic is in DataContext/AdminApprovals
  };

  const rejectChangeRequest = (id: string) => {
    // This function is no longer used; rejection logic is in DataContext/AdminApprovals
  };

  const handleConfirmSubmit = () => {
    if (!staffPendingAction || !staffPendingData) return;
    if (!staffJustification.trim()) {
      toast.error('Please provide a reason for this request.');
      return;
    }

    const payloadCommon = {
      ...staffPendingData,
      category: 'ordinance',
      title: staffPendingData.title,
      description: staffPendingData.summary || (staffPendingData as any).description || '',
    } as any;

    if (staffPendingAction === 'create') {
      submitRequest('create', payloadCommon, staffPendingRecordId || undefined, staffPendingPrevious || undefined, staffJustification, staffPendingRelationshipChange);
      toast.success('Ordinance submitted for admin approval.');
    } else if (staffPendingAction === 'update' && staffPendingData.ordinanceLifecycleAction === 'retire') {
      submitRequest('update', payloadCommon, staffPendingRecordId || undefined, staffPendingPrevious || undefined, staffJustification);
      toast.success('Ordinance retirement request submitted for admin approval.');
    } else if (staffPendingAction === 'update') {
      submitRequest('update', payloadCommon, staffPendingRecordId || undefined, staffPendingPrevious || undefined, staffJustification, staffPendingRelationshipChange);
      toast.success('Ordinance update submitted for admin approval.');
    } else if (staffPendingAction === 'delete') {
      submitRequest('delete', payloadCommon, staffPendingRecordId || undefined, staffPendingPrevious || undefined, staffJustification);
      toast.success('Ordinance deletion submitted for admin approval.');
    }

    setShowStaffConfirmDialog(false);
    setStaffPendingAction(null);
    setStaffPendingData(null);
    setStaffPendingRelationshipChange(undefined);
    setStaffPendingRecordId(null);
    setStaffPendingPrevious(null);
    setStaffJustification('');
  };

  if (user && !canViewOrdinances) {
    navigate('/dashboard');
    return null;
  }

  const activeCount = ordinances.filter(o => o.isActive).length;
  const amendedCount = ordinances.filter(o => o.isAmended).length;
  const repealedCount = ordinances.filter(o => o.isRepealed).length;
  const replacedCount = ordinances.filter(o => o.isReplaced).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-3xl font-bold text-gray-900">
            Legal Ordinances Repository
          </h2>
          <p className="text-gray-600 mt-1">
            Digitized city ordinances establishing and governing MPAs
          </p>
        </div>
        {canManageOrdinances && (
          <Button onClick={() => openAddDialog()} className="self-start gap-2">
            <Plus className="w-4 h-4" />
            Add Ordinance
          </Button>
        )}
      </div>

      {/* Statistics */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3 xl:grid-cols-5">
        <Card className="border-l-4 border-l-blue-600">
          <CardHeader className="pb-3">
            <CardDescription>Total Ordinances</CardDescription>
            <CardTitle className="text-3xl">{ordinances.length}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-gray-600">Legal documents digitized</p>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-green-600">
          <CardHeader className="pb-3">
            <CardDescription>Active</CardDescription>
            <CardTitle className="text-3xl text-green-600">{activeCount}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-gray-600">Currently in effect</p>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-amber-600">
          <CardHeader className="pb-3">
            <CardDescription>Amended</CardDescription>
            <CardTitle className="text-3xl text-amber-600">{amendedCount}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-gray-600">Modified ordinances</p>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-red-600">
          <CardHeader className="pb-3">
            <CardDescription>Repealed</CardDescription>
            <CardTitle className="text-3xl text-red-600">{repealedCount}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-gray-600">No longer active</p>
          </CardContent>
        </Card>

        <Card className="border-l-4 border-l-slate-600">
          <CardHeader className="pb-3">
            <CardDescription>Replaced</CardDescription>
            <CardTitle className="text-3xl text-slate-600">{replacedCount}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-gray-600">Superseded by newer ordinance</p>
          </CardContent>
        </Card>
      </div>

      {/* Search and Filter */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-col gap-4 lg:flex-row">
            <div className="flex-1 relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
              <Input
                placeholder="Search by ordinance number, title, or content..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-10"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant={statusFilter === 'all' ? 'default' : 'outline'}
                onClick={() => setStatusFilter('all')}
              >
                All
              </Button>
              <Button
                variant={statusFilter === 'active' ? 'default' : 'outline'}
                onClick={() => setStatusFilter('active')}
              >
                Active
              </Button>
              <Button
                variant={statusFilter === 'amended' ? 'default' : 'outline'}
                onClick={() => setStatusFilter('amended')}
              >
                Amended
              </Button>
              <Button
                variant={statusFilter === 'repealed' ? 'default' : 'outline'}
                onClick={() => setStatusFilter('repealed')}
              >
                Repealed
              </Button>
              <Button
                variant={statusFilter === 'replaced' ? 'default' : 'outline'}
                onClick={() => setStatusFilter('replaced')}
              >
                Replaced
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Ordinances List */}
      <div className="space-y-4">
        {filteredOrdinances.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center">
              <FileText className="w-12 h-12 text-gray-400 mx-auto mb-4" />
              <p className="text-gray-600">No ordinances found matching your search.</p>
            </CardContent>
          </Card>
        ) : (
          filteredOrdinances.map((ordinance) => {
            const linkedMpa = allMpas.find(mpa => mpa.id === ordinance.mpaId);
            const relationshipBadges = relationships.flatMap((relationship) => {
              const source = ordinances.find((candidate) => candidate.id === relationship.sourceOrdinanceId);
              const target = ordinances.find((candidate) => candidate.id === relationship.targetOrdinanceId);
              if (relationship.sourceOrdinanceId === ordinance.id) {
                return [`${relationship.type} ${target?.number || "missing ordinance"}`];
              }
              if (relationship.targetOrdinanceId === ordinance.id) {
                return [`${relationship.type} by ${source?.number || "missing ordinance"}`];
              }
              return [];
            });
            
            return (
              <Card key={ordinance.id} className="hover:shadow-lg transition-shadow">
                <CardContent className="pt-6">
                  <div className="flex items-start gap-4">
                    {/* Icon */}
                    <div className="w-12 h-12 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0">
                      <ScrollText className="w-6 h-6 text-blue-600" />
                    </div>

                    {/* Content */}
                    <div className="flex-1">
                      <div className="flex items-start justify-between mb-2">
                        <div className="flex-1">
                          <div className="flex flex-wrap items-center gap-3 mb-2">
                            <h3 className="text-xl font-bold text-gray-900">
                              {ordinance.number}
                            </h3>
                            <div className="flex flex-wrap gap-2">
                              {getStatusLabels(ordinance).map((label) => (
                                <Badge key={label} className={getStatusBadgeColor(label)}>
                                  {label}
                                </Badge>
                              ))}
                              {relationshipBadges.map((label, index) => <Badge key={`${ordinance.id}-relationship-${index}`} variant="outline">{label}</Badge>)}
                            </div>
                          </div>
                          <h4 className="text-lg text-gray-700 mb-3">{ordinance.title}</h4>
                        </div>
                      </div>

                      <p className="text-gray-600 mb-4 leading-relaxed">
                        {ordinance.summary}
                      </p>

                      <div className="flex flex-wrap items-center gap-6 text-sm">
                        <div className="flex items-center gap-2 text-gray-600">
                          <Calendar className="w-4 h-4" />
                          <span>Enacted: {ordinance.dateEnacted}</span>
                        </div>
                        
                        {linkedMpa && (
                          <div className="flex items-center gap-2 text-gray-600">
                            <MapPin className="w-4 h-4" />
                            <span>Applies to: {linkedMpa.name}</span>
                          </div>
                        )}
                      </div>

                      {linkedMpa && (
                        <div className="mt-4 p-3 bg-gray-50 rounded-lg border border-gray-200">
                          <p className="text-sm font-semibold text-gray-700 mb-2">Linked MPA Details:</p>
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                            <div>
                              <p className="text-gray-600">Area</p>
                              <p className="font-semibold">{formatArea(linkedMpa.area)} ha</p>
                            </div>
                            <div>
                              <p className="text-gray-600">Type</p>
                              <p className="font-semibold capitalize">{linkedMpa.type.replace('-', ' ')}</p>
                            </div>
                            <div>
                              <p className="text-gray-600">Barangay</p>
                              <p className="font-semibold">{linkedMpa.barangay}</p>
                            </div>
                            <div>
                              <p className="text-gray-600">Status</p>
                              <Badge variant="secondary">{linkedMpa.status}</Badge>
                            </div>
                          </div>
                        </div>
                      )}
                      {canManageOrdinances && (
                        <div className="mt-4 flex flex-wrap items-center gap-2">
                          <Button size="sm" variant="outline" onClick={() => { setSelectedOrdinance(ordinance); setShowDetailsDialog(true); }}>View Details</Button>
                          <Button size="sm" variant="outline" className="gap-2" onClick={() => openEditDialog(ordinance)}>
                            <Edit3 className="w-4 h-4" />
                            Edit
                          </Button>
                          {user?.role === 'admin' && ordinance.isRetired && (
                            <Button size="sm" variant="outline" onClick={() => handleReactivateOrdinance(ordinance)}>
                              Reactivate Ordinance
                            </Button>
                          )}
                          <Button size="sm" variant="destructive" className="gap-2" onClick={() => openDeleteDialog(ordinance.id)}>
                            <Trash2 className="w-4 h-4" />
                            Delete
                          </Button>
                        </div>
                      )}
                      {!canManageOrdinances && <Button size="sm" variant="outline" onClick={() => { setSelectedOrdinance(ordinance); setShowDetailsDialog(true); }}>View Details</Button>}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>

      <Dialog open={showDetailsDialog} onOpenChange={setShowDetailsDialog}><DialogContent className="manual-mpa-modal manual-mpa-dark !z-[2000] flex max-h-[90vh] w-[96vw] max-w-6xl flex-col gap-0 overflow-hidden rounded-sm border border-slate-400 bg-white p-0 text-slate-900 shadow-2xl sm:w-[84vw] sm:!max-w-[1100px] [&>button:last-child]:text-slate-700 [&>button:last-child]:opacity-100 [&>button:last-child]:hover:bg-slate-200 [&>button:last-child]:focus-visible:ring-2 [&>button:last-child]:focus-visible:ring-blue-700"><DialogHeader className="shrink-0 border-b border-slate-300 bg-slate-100 px-5 py-4 pr-14 text-left sm:px-7"><DialogTitle className="text-lg font-bold text-slate-900">{selectedOrdinance?.number || 'Ordinance'} details</DialogTitle><DialogDescription className="mt-1 text-sm text-slate-700">Structured ordinance information associated with the linked MPA.</DialogDescription></DialogHeader><div className="min-h-0 flex-1 overflow-y-auto bg-white">{selectedOrdinance && <OrdinanceRecordDetails ordinance={selectedOrdinance} linkedMpa={allMpas.find((mpa) => mpa.id === selectedOrdinance.mpaId)} ordinances={ordinances} relationships={relationships} />}</div></DialogContent></Dialog>

      <OrdinanceRecordEditor
        open={showEditDialog}
        ordinance={selectedOrdinance}
        mpas={allMpas}
        ordinances={ordinances}
        relationships={relationships}
        role={user?.role || 'staff'}
        actorId={user?.id}
        onClose={closeEditDialog}
        onSave={handleSaveEditedOrdinance}
      />

      <Dialog open={false} onOpenChange={(open) => { if (!open) closeEditDialog(); else setShowEditDialog(true); }}>
        <DialogContent className="flex h-[96vh] max-h-[96vh] w-[calc(100%-1rem)] !max-w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:w-[96vw]">
          <DialogHeader className="shrink-0 border-b bg-slate-50/80 px-6 py-5 pr-14 text-left">
            <DialogTitle>Edit Ordinance</DialogTitle>
            <DialogDescription>
              Update ordinance details and save changes for the selected record.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="ordinance-number">Ordinance Number</Label>
              <Input
                id="ordinance-number"
                value={editFormData?.number ?? ''}
                onChange={(e) => handleEditField('number', e.target.value)}
              />
              {formErrors.number && <p className="text-sm text-red-600">{formErrors.number}</p>}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="ordinance-title">Title</Label>
              <Input
                id="ordinance-title"
                value={editFormData?.title ?? ''}
                onChange={(e) => handleEditField('title', e.target.value)}
              />
              {formErrors.title && <p className="text-sm text-red-600">{formErrors.title}</p>}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="ordinance-summary">Summary</Label>
              <Textarea
                id="ordinance-summary"
                value={editFormData?.summary ?? ''}
                onChange={(e) => handleEditField('summary', e.target.value)}
              />
              {formErrors.summary && <p className="text-sm text-red-600">{formErrors.summary}</p>}
            </div>

            <div className="grid gap-2 md:grid-cols-3">
              <div className="grid gap-2">
                <Label htmlFor="ordinance-date">Date Enacted</Label>
                <Input
                  id="ordinance-date"
                  type="date"
                  value={editFormData?.dateEnacted ?? ''}
                  onChange={(e) => handleEditField('dateEnacted', e.target.value)}
                />
                {formErrors.dateEnacted && <p className="text-sm text-red-600">{formErrors.dateEnacted}</p>}
              </div>

              <div className="grid gap-2">
                <Label>Legal Status</Label>
                <div className="space-y-2 md:col-span-2">
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="status-active"
                      checked={editFormData ? !editFormData.isRepealed : false}
                      onCheckedChange={(checked) => {
                        if (!editFormData) return;
                        setEditFormData({
                          ...editFormData,
                          isActive: checked as boolean,
                          isRepealed: false,
                        });
                      }}
                    />
                    <Label htmlFor="status-active" className="font-normal cursor-pointer">
                      Active
                    </Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      id="status-repealed"
                      checked={editFormData?.isRepealed ?? false}
                      onCheckedChange={(checked) => {
                        if (!editFormData) return;
                        setEditFormData({
                          ...editFormData,
                          isRepealed: checked as boolean,
                          isActive: !(checked as boolean),
                        });
                      }}
                    />
                    <Label htmlFor="status-repealed" className="font-normal cursor-pointer">
                      Repealed
                    </Label>
                  </div>
                </div>
                {formErrors.status && <p className="text-sm text-red-600">{formErrors.status}</p>}
              </div>
            </div>

            <div className="grid gap-2">
              <Label>Modifiers</Label>
              <div className="space-y-2">
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="status-amended"
                    checked={editFormData?.isAmended ?? false}
                    onCheckedChange={(checked) => {
                      if (!editFormData) return;
                      setEditFormData({
                        ...editFormData,
                        isAmended: checked as boolean,
                      });
                    }}
                  />
                  <Label htmlFor="status-amended" className="font-normal cursor-pointer">
                    Amended (has been modified or updated)
                  </Label>
                </div>
                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="status-replaced"
                    checked={editFormData?.isReplaced ?? false}
                    onCheckedChange={(checked) => {
                      if (!editFormData) return;
                      setEditFormData({
                        ...editFormData,
                        isReplaced: checked as boolean,
                      });
                    }}
                  />
                  <Label htmlFor="status-replaced" className="font-normal cursor-pointer">
                    Replaced (superseded by newer ordinance)
                  </Label>
                </div>
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="ordinance-mpa">Related MPA</Label>
              <Select
                value={editFormData?.mpaId || undefined}
                onValueChange={(value) => handleEditField('mpaId', value)}
              >
                <SelectTrigger id="ordinance-mpa" className="w-full">
                  <SelectValue placeholder="Select related MPA (optional)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {activeMpas.map((mpa) => (
                    <SelectItem key={mpa.id || `unknown-${mpa.name}`} value={mpa.id || 'unknown'}>{mpa.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="hidden rounded-md border border-slate-200 bg-slate-50 p-3">
              <p className="font-medium text-slate-800">Manual legal reconstruction</p>
              <p className="mt-1 text-xs text-slate-600">Enter verified ordinance sections, restrictions, and linked legal references.</p>

              <div className="mt-4 space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="font-medium">Sections</Label>
                    <Button type="button" variant="outline" size="sm" onClick={() => updateManualArray('edit', 'sections', [...(editFormData?.sections || []), createManualSection()])}>Add section</Button>
                  </div>
                  {(editFormData?.sections || []).map((section, index) => (
                    <div key={section.id} className="rounded-md border border-slate-200 bg-white p-2">
                      <div className="grid gap-2 md:grid-cols-[minmax(8rem,0.25fr)_minmax(0,1fr)]">
                        <Input placeholder="Section number" value={section.number || ''} onChange={(e) => updateManualArray('edit', 'sections', (editFormData?.sections || []).map((item, itemIndex) => itemIndex === index ? { ...item, number: e.target.value } : item))} />
                        <Input placeholder="Section title" value={section.title || ''} onChange={(e) => updateManualArray('edit', 'sections', (editFormData?.sections || []).map((item, itemIndex) => itemIndex === index ? { ...item, title: e.target.value } : item))} />
                      </div>
                      <Textarea placeholder="Section text" className="mt-2 min-h-32 w-full" value={section.content || ''} onChange={(e) => updateManualArray('edit', 'sections', (editFormData?.sections || []).map((item, itemIndex) => itemIndex === index ? { ...item, content: e.target.value } : item))} rows={5} />
                      <div className="mt-2 flex justify-end"><Button type="button" variant="ghost" size="sm" onClick={() => { if (window.confirm(`Delete Section ${section.number || index + 1}? The reviewed section will be removed, but original source evidence remains preserved.`)) updateManualArray('edit', 'sections', (editFormData?.sections || []).filter((_, itemIndex) => itemIndex !== index)); }}>Remove</Button></div>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="font-medium">Prohibited activities</Label>
                    <Button type="button" variant="outline" size="sm" onClick={() => updateManualArray('edit', 'prohibitedActivities', [...(editFormData?.prohibitedActivities || []), createManualRule('prohibited')])}>Add rule</Button>
                  </div>
                  {(editFormData?.prohibitedActivities || []).map((item, index) => (
                    <div key={item.id} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(8rem,0.25fr)_auto]">
                      <Input placeholder="Activity or prohibition" value={item.text || ''} onChange={(e) => updateManualArray('edit', 'prohibitedActivities', (editFormData?.prohibitedActivities || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, text: e.target.value } : entry))} />
                      <Input placeholder="Section" value={item.section || ''} onChange={(e) => updateManualArray('edit', 'prohibitedActivities', (editFormData?.prohibitedActivities || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, section: e.target.value } : entry))} />
                      <Button type="button" variant="ghost" size="sm" onClick={() => { if (window.confirm('Delete this prohibited activity? Original source evidence remains preserved.')) updateManualArray('edit', 'prohibitedActivities', (editFormData?.prohibitedActivities || []).filter((_, entryIndex) => entryIndex !== index)); }}>Remove</Button>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="font-medium">Conditional activities</Label>
                    <Button type="button" variant="outline" size="sm" onClick={() => updateManualArray('edit', 'conditionalActivities', [...(editFormData?.conditionalActivities || []), createManualRule('conditional')])}>Add rule</Button>
                  </div>
                  {(editFormData?.conditionalActivities || []).map((item, index) => (
                    <div key={item.id} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(8rem,0.25fr)_auto]">
                      <Input placeholder="Conditional rule" value={item.text || ''} onChange={(e) => updateManualArray('edit', 'conditionalActivities', (editFormData?.conditionalActivities || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, text: e.target.value } : entry))} />
                      <Input placeholder="Section" value={item.section || ''} onChange={(e) => updateManualArray('edit', 'conditionalActivities', (editFormData?.conditionalActivities || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, section: e.target.value } : entry))} />
                      <Button type="button" variant="ghost" size="sm" onClick={() => { if (window.confirm('Delete this conditional activity? Original source evidence remains preserved.')) updateManualArray('edit', 'conditionalActivities', (editFormData?.conditionalActivities || []).filter((_, entryIndex) => entryIndex !== index)); }}>Remove</Button>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="font-medium">Penalties</Label>
                    <Button type="button" variant="outline" size="sm" onClick={() => updateManualArray('edit', 'penalties', [...(editFormData?.penalties || []), createManualRule('penalty')])}>Add penalty</Button>
                  </div>
                  {(editFormData?.penalties || []).map((item, index) => (
                    <div key={item.id} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(8rem,0.25fr)_auto]">
                      <Input placeholder="Penalty description" value={item.text || ''} onChange={(e) => updateManualArray('edit', 'penalties', (editFormData?.penalties || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, text: e.target.value } : entry))} />
                      <Input placeholder="Section" value={item.section || ''} onChange={(e) => updateManualArray('edit', 'penalties', (editFormData?.penalties || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, section: e.target.value } : entry))} />
                      <Button type="button" variant="ghost" size="sm" onClick={() => updateManualArray('edit', 'penalties', (editFormData?.penalties || []).filter((_, entryIndex) => entryIndex !== index))}>Remove</Button>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="font-medium">Declared areas</Label>
                    <Button type="button" variant="outline" size="sm" onClick={() => updateManualArray('edit', 'areas', [...(editFormData?.areas || []), createManualArea()])}>Add area</Button>
                  </div>
                  {(editFormData?.areas || []).map((item, index) => (
                    <div key={item.id} className="rounded-md border border-slate-200 bg-white p-2">
                      <div className="grid gap-2 md:grid-cols-2">
                        <Input placeholder="Area name" value={item.name || ''} onChange={(e) => updateManualArray('edit', 'areas', (editFormData?.areas || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, name: e.target.value } : entry))} />
                        <Input placeholder="Value" value={item.value || ''} onChange={(e) => updateManualArray('edit', 'areas', (editFormData?.areas || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, value: e.target.value } : entry))} />
                      </div>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        <Input placeholder="Unit" value={item.unit || ''} onChange={(e) => updateManualArray('edit', 'areas', (editFormData?.areas || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, unit: e.target.value } : entry))} />
                        <Input placeholder="Scope" value={item.scope || ''} onChange={(e) => updateManualArray('edit', 'areas', (editFormData?.areas || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, scope: e.target.value } : entry))} />
                      </div>
                      <div className="mt-2 flex justify-end"><Button type="button" variant="ghost" size="sm" onClick={() => updateManualArray('edit', 'areas', (editFormData?.areas || []).filter((_, entryIndex) => entryIndex !== index))}>Remove</Button></div>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="font-medium">Amendment references</Label>
                    <Button type="button" variant="outline" size="sm" onClick={() => updateManualArray('edit', 'amendmentRelationships', [...(editFormData?.amendmentRelationships || []), createManualRelationship()])}>Add reference</Button>
                  </div>
                  {(editFormData?.amendmentRelationships || []).map((item, index) => (
                    <div key={item.id} className="rounded-md border border-slate-200 bg-white p-2">
                      <div className="grid gap-2 md:grid-cols-2">
                        <Input placeholder="Relation type" value={item.type || ''} onChange={(e) => updateManualArray('edit', 'amendmentRelationships', (editFormData?.amendmentRelationships || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, type: e.target.value } : entry))} />
                        <Input placeholder="Ordinance number" value={item.targetNumber || ''} onChange={(e) => updateManualArray('edit', 'amendmentRelationships', (editFormData?.amendmentRelationships || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, targetNumber: e.target.value } : entry))} />
                      </div>
                      <div className="mt-2 grid gap-2 md:grid-cols-2">
                        <Input placeholder="Related title" value={item.targetTitle || ''} onChange={(e) => updateManualArray('edit', 'amendmentRelationships', (editFormData?.amendmentRelationships || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, targetTitle: e.target.value } : entry))} />
                        <Input placeholder="Affected section" value={item.affectedSection || ''} onChange={(e) => updateManualArray('edit', 'amendmentRelationships', (editFormData?.amendmentRelationships || []).map((entry, entryIndex) => entryIndex === index ? { ...entry, affectedSection: e.target.value } : entry))} />
                      </div>
                      <div className="mt-2 flex justify-end"><Button type="button" variant="ghost" size="sm" onClick={() => updateManualArray('edit', 'amendmentRelationships', (editFormData?.amendmentRelationships || []).filter((_, entryIndex) => entryIndex !== index))}>Remove</Button></div>
                    </div>
                  ))}
                </div>
                {editFormData && <ManualSpecialFields data={editFormData} update={handleEditField} />}
              </div>
            </div>
            </div>
          </div>
          <DialogFooter className="shrink-0 border-t bg-white px-6 py-4 gap-2 sm:justify-end">
            <Button variant="outline" onClick={closeEditDialog}>Cancel</Button>
            <Button onClick={handleSaveChanges}>Save Changes</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <OrdinanceRecordEditor
        open={showAddDialog}
        ordinance={addFormData}
        mpas={activeMpas}
        ordinances={ordinances}
        relationships={relationships}
        role={user?.role || 'staff'}
        actorId={user?.id}
        mode="create"
        onClose={closeAddDialog}
        onSave={handleAddOrdinance}
      />

      <Dialog open={showDeleteDialog} onOpenChange={(open) => {
        if (!open) {
          setShowDeleteDialog(false);
          setDeleteOrdinanceId(null);
        } else {
          setShowDeleteDialog(true);
        }
      }}>
        <DialogContent className="manual-mpa-modal manual-mpa-dark !z-[2200] w-[calc(100%-2rem)] max-w-md rounded-sm border border-slate-400 bg-white text-slate-900 shadow-2xl [&>button:last-child]:text-slate-300 [&>button:last-child]:opacity-100 [&>button:last-child]:hover:bg-slate-700 [&>button:last-child]:focus-visible:ring-2 [&>button:last-child]:focus-visible:ring-blue-400">
          <DialogHeader className="pr-8 text-left">
            <DialogTitle className="text-lg font-bold text-slate-100">
              {user?.role === 'staff' ? 'Request ordinance retirement?' : 'Delete or retire ordinance?'}
            </DialogTitle>
            <DialogDescription className="text-slate-300">
              {user?.role === 'staff'
                ? 'Your request will be sent to an administrator. The ordinance remains active until approved.'
                : 'Permanent deletion is irreversible. Retiring preserves this ordinance and its legal and spatial history.'}
            </DialogDescription>
          </DialogHeader>
          {ordinancePendingDelete && (
            <div className="space-y-1 rounded-md border border-slate-700 bg-slate-900 p-3 text-sm text-slate-200">
              <p className="font-semibold">{ordinancePendingDelete.number} — {ordinancePendingDelete.title}</p>
              {linkedMpaPendingDelete && <p className="text-slate-300">Linked MPA: {linkedMpaPendingDelete.name}</p>}
            </div>
          )}
          <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" className="border-slate-600 bg-slate-800 text-slate-100 hover:!bg-slate-700 hover:!text-white" onClick={() => { setShowDeleteDialog(false); setDeleteOrdinanceId(null); }}>
              Cancel
            </Button>
            <Button type="button" variant="secondary" className="bg-amber-600 text-white hover:!bg-amber-500" onClick={handleRetireOrdinance}>
              {user?.role === 'staff' ? 'Request Retirement' : 'Retire Ordinance'}
            </Button>
            {user?.role === 'admin' && <Button type="button" variant="destructive" className="bg-red-700 text-white hover:!bg-red-600 hover:!text-white" onClick={handleDeleteOrdinance}>
              Delete Permanently
            </Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Staff Confirmation Dialog for requests */}
      <Dialog open={showStaffConfirmDialog} onOpenChange={(open) => setShowStaffConfirmDialog(open)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Submit Request for Approval</DialogTitle>
            <DialogDescription>
              This change will be sent to the Administrator for review and approval before it is applied.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="staffJustification">Reason for Request</Label>
              <Textarea
                id="staffJustification"
                value={staffJustification}
                onChange={(e) => setStaffJustification(e.target.value)}
                placeholder="Explain why this ordinance should be added, updated, or deleted."
                rows={5}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setShowStaffConfirmDialog(false);
              setStaffPendingAction(null);
              setStaffPendingData(null);
              setStaffPendingRecordId(null);
              setStaffPendingPrevious(null);
              setStaffJustification('');
            }}>Cancel</Button>
            <Button onClick={handleConfirmSubmit}>Submit Request</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Timeline View */}
      <Card>
        <CardHeader>
          <CardTitle>Ordinance Timeline</CardTitle>
          <CardDescription>Chronological view of MPA-related legislation</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="relative">
            {/* Timeline line */}
            <div className="absolute left-6 top-0 bottom-0 w-0.5 bg-gray-200"></div>
            
            <div className="space-y-8">
              {[...ordinances]
                .sort((a, b) => new Date(b.dateEnacted).getTime() - new Date(a.dateEnacted).getTime())
                .map((ordinance, index) => (
                  <div key={ordinance.id} className="relative pl-16">
                    {/* Timeline dot */}
                    <div className="absolute left-3.5 top-1 w-5 h-5 rounded-full bg-white border-4 border-blue-600 z-10"></div>
                    
                    <div className="bg-gray-50 p-4 rounded-lg border border-gray-200">
                      <div className="flex items-start justify-between mb-2">
                        <div className="flex-1">
                          <div className="flex flex-wrap items-center gap-2 mb-1">
                            <span className="font-bold text-blue-600">{ordinance.number}</span>
                            <div className="flex flex-wrap gap-1">
                              {getStatusLabels(ordinance).map((label) => (
                                <Badge key={label} className={`${getStatusBadgeColor(label)} text-xs`}>
                                  {label}
                                </Badge>
                              ))}
                            </div>
                          </div>
                          <p className="font-semibold text-gray-900">{ordinance.title}</p>
                        </div>
                      </div>
                      <p className="text-sm text-gray-600 mb-2">{ordinance.summary}</p>
                      <div className="flex items-center gap-2 text-xs text-gray-500">
                        <Calendar className="w-3 h-3" />
                        <span>{new Date(ordinance.dateEnacted).toLocaleDateString('en-US', {
                          year: 'numeric',
                          month: 'long',
                          day: 'numeric'
                        })}</span>
                      </div>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Integration Notice */}
      <Card className="border-2 border-blue-200 bg-blue-50">
        <CardContent className="pt-6">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 bg-blue-600 rounded-lg flex items-center justify-center flex-shrink-0">
              <FileText className="w-5 h-5 text-white" />
            </div>
            <div>
              <h4 className="font-semibold text-blue-900 mb-2">From Text to Map</h4>
              <p className="text-sm text-blue-800 mb-3">
                This system digitizes physical ordinances into legally-accurate digital boundaries. 
                Each ordinance is linked to its corresponding MPA, ensuring that legal policies are 
                directly connected to spatial data for transparent governance.
              </p>
              <ul className="text-sm text-blue-800 space-y-1">
                <li>• Legal documents are preserved in digital format</li>
                <li>• Boundaries are plotted based on ordinance descriptions</li>
                <li>• Changes in legislation automatically update the map</li>
                <li>• Full traceability from law to geographic coordinates</li>
              </ul>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
