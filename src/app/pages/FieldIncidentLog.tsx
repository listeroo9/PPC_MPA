import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../contexts/AuthContext';
import { useMpa } from '../contexts/MpaContext';
import { logAuditEvent } from '../services/auditLogger';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Label } from '../components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Shield, Camera, MapPin, Save, ArrowLeft, Zap, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';

const FIELD_INCIDENTS_KEY = 'field_incidents';

type PriorityLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface FieldIncident {
  id: string;
  violationType: string;
  severity: string;
  suspects: string;
  evidence: string;
  location: string;
  latitude?: number;
  longitude?: number;
  notes: string;
  createdAt: string;
  createdBy: string;
  createdByEmail?: string;
  status: string;
  priority: PriorityLevel;
  mpaId?: string;
  mpaName?: string;
  ruleBasedAnalysis: RuleBasedAnalysis;
}

export interface RuleBasedAnalysis {
  summary: string;
  detectedRiskFactors: string[];
  recommendedAction: string;
  priorityLevel: PriorityLevel;
  suggestedSeverity: string;
}

const normalizeText = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const extractKeywords = (value: string) =>
  Array.from(new Set(normalizeText(value).split(' ').filter((word) => word.length > 3)));

const scoreTextOverlap = (textA: string, textB: string) => {
  const a = new Set(extractKeywords(textA));
  const b = new Set(extractKeywords(textB));
  if (!a.size || !b.size) return 0;
  const intersection = Array.from(a).filter((word) => b.has(word));
  const union = new Set([...a, ...b]);
  return intersection.length / union.size;
};

const mapViolationToCategory = (violationType?: string) => {
  const normalized = (violationType || '').toLowerCase();
  if (normalized.includes('illegal fishing')) return 'Illegal Fishing';
  if (normalized.includes('coral')) return 'Coral Damage';
  if (normalized.includes('pollution')) return 'Marine Pollution';
  if (normalized.includes('poaching') || normalized.includes('wildlife')) return 'Wildlife Disturbance';
  return 'Other Environmental Issue';
};

const getDaysDifference = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return Infinity;
  return Math.abs(Math.floor((Date.now() - date.getTime()) / (1000 * 60 * 60 * 24)));
};

const calculateRuleBasedAnalysis = (formData: typeof initialFormData): RuleBasedAnalysis => {
  const normalizedText = normalizeText(
    [formData.violationType, formData.suspects, formData.evidence, formData.location, formData.notes]
      .join(' ')
      .trim()
  );

  const riskKeywords = [
    { phrase: 'cyanide', label: 'Poisonous fishing method detected' },
    { phrase: 'dynamite', label: 'Explosive fishing detected' },
    { phrase: 'trawling', label: 'Destructive trawling detected' },
    { phrase: 'oil spill', label: 'Oil spill pollution detected' },
    { phrase: 'coral', label: 'Coral reef sensitivity increased' },
    { phrase: 'poaching', label: 'Wildlife poaching behavior detected' },
    { phrase: 'illegal nets', label: 'Illegal net fishing detected' },
    { phrase: 'multiple boats', label: 'Multiple vessel activity present' },
    { phrase: 'night operation', label: 'Night operation carries enforcement risk' },
    { phrase: 'illegal fishing', label: 'Illegal fishing risk observed' },
  ];

  const detectedRiskFactors = riskKeywords
    .filter((item) => normalizedText.includes(item.phrase))
    .map((item) => item.label);

  if (formData.suspects.toLowerCase().includes('boat') || formData.suspects.toLowerCase().includes('vessel')) {
    if (!detectedRiskFactors.includes('Multiple vessel activity present')) {
      detectedRiskFactors.push('Multiple vessel activity present');
    }
  }

  const hasRiskSignals = detectedRiskFactors.length > 0;
  const manualSeverityWeight = formData.severity === 'Critical' ? 4 : formData.severity === 'High' ? 3 : formData.severity === 'Medium' ? 2 : formData.severity === 'Low' ? 1 : 0;
  const naturalSeveritySignals = ['cyanide', 'dynamite', 'oil spill', 'poaching', 'trawling', 'coral', 'illegal nets', 'multiple boats', 'night operation'];
  const signalCount = naturalSeveritySignals.filter((phrase) => normalizedText.includes(phrase)).length;
  const computedSeverityScore = Math.min(4, manualSeverityWeight + Math.min(signalCount, 3));

  const suggestedSeverity = computedSeverityScore >= 4 ? 'Critical' : computedSeverityScore === 3 ? 'High' : computedSeverityScore === 2 ? 'Medium' : 'Low';

  let priorityLevel: PriorityLevel = 'LOW';
  let priorityScore = computedSeverityScore * 20 + detectedRiskFactors.length * 8 + (formData.suspects ? 6 : 0);
  if (priorityScore >= 80 || computedSeverityScore >= 4 || normalizedText.includes('dynamite') || normalizedText.includes('cyanide')) {
    priorityLevel = 'CRITICAL';
  } else if (priorityScore >= 60 || computedSeverityScore === 3) {
    priorityLevel = 'HIGH';
  } else if (priorityScore >= 35 || computedSeverityScore === 2) {
    priorityLevel = 'MEDIUM';
  }

  const recommendedAction = detectedRiskFactors.some((factor) => factor.includes('Explosive') || factor.includes('Poisonous'))
    ? 'Immediate patrol coordination recommended.'
    : detectedRiskFactors.some((factor) => factor.includes('Oil spill'))
    ? 'Dispatch a pollution response team and monitor water quality.'
    : detectedRiskFactors.some((factor) => factor.includes('Coral reef'))
    ? 'Coordinate reef protection and compliance patrols.'
    : detectedRiskFactors.some((factor) => factor.includes('Wildlife poaching'))
    ? 'Notify wildlife enforcement and secure the perimeter.'
    : 'Review field details and assign a coordinated patrol response.';

  const summaryParts = [];
  if (formData.violationType) summaryParts.push(formData.violationType);
  if (detectedRiskFactors.length) summaryParts.push(detectedRiskFactors[0]);
  const summaryBase = summaryParts.length ? `${summaryParts.join('; ')}.` : 'Field incident recorded.';

  const summary = `${summaryBase} ${hasRiskSignals ? 'High-risk activity flagged for operations.' : 'Incident appears routine but should be monitored.'}`;

  return {
    summary,
    detectedRiskFactors,
    recommendedAction,
    priorityLevel,
    suggestedSeverity,
  };
};

const getPriorityBadgeClass = (level: PriorityLevel) => {
  switch (level) {
    case 'CRITICAL':
      return 'bg-red-100 text-red-800';
    case 'HIGH':
      return 'bg-orange-100 text-orange-800';
    case 'MEDIUM':
      return 'bg-yellow-100 text-yellow-800';
    default:
      return 'bg-green-100 text-green-800';
  }
};

const initialFormData = {
  violationType: undefined as string | undefined,
  severity: undefined as string | undefined,
  suspects: '',
  evidence: '',
  location: '',
  latitude: undefined as number | undefined,
  longitude: undefined as number | undefined,
  notes: '',
  mpaId: undefined as string | undefined,
  mpaName: undefined as string | undefined,
};

export default function FieldIncidentLog() {
  const { user } = useAuth();
  const { activeMpas } = useMpa();
  const navigate = useNavigate();
  const [formData, setFormData] = useState(initialFormData);
  const [existingIncidents, setExistingIncidents] = useState<FieldIncident[]>([]);

  const ruleBasedAnalysis = useMemo(() => calculateRuleBasedAnalysis(formData), [formData]);

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(FIELD_INCIDENTS_KEY) || '[]') as FieldIncident[];
      setExistingIncidents(stored);
    } catch {
      setExistingIncidents([]);
    }
  }, []);

  const duplicateWarning = useMemo(() => {
    if (!formData.violationType || !formData.location || !formData.notes) return null;
    const normalizedCurrent = normalizeText([formData.violationType, formData.location, formData.notes].join(' '));

    const match = existingIncidents.find((incident) => {
      const typeMatch = incident.violationType === formData.violationType;
      const locationMatch = normalizeText(incident.location) === normalizeText(formData.location);
      const textOverlap = scoreTextOverlap(normalizedCurrent, normalizeText([incident.notes, incident.evidence, incident.location].join(' ')));
      const isRecent = getDaysDifference(incident.createdAt) <= 2;
      return typeMatch && locationMatch && textOverlap >= 0.4 && isRecent;
    });

    return match ? `A similar field incident was logged recently (ID ${match.id}). Confirm before submitting.` : null;
  }, [existingIncidents, formData.notes, formData.location, formData.violationType]);

  const severitySuggestionLabel = formData.severity
    ? formData.severity !== ruleBasedAnalysis.suggestedSeverity
      ? `Rule-based assessment suggests: ${ruleBasedAnalysis.suggestedSeverity}`
      : 'Severity aligns with rule-based assessment.'
    : `Suggested severity: ${ruleBasedAnalysis.suggestedSeverity}`;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const incidentId = `INC-${Date.now()}`;
    const createdAt = new Date().toISOString();

    const newIncident: FieldIncident = {
      id: incidentId,
      violationType: formData.violationType || 'Unspecified Violation',
      severity: formData.severity || ruleBasedAnalysis.suggestedSeverity,
      suspects: formData.suspects,
      evidence: formData.evidence,
      location: formData.location,
      latitude: formData.latitude,
      longitude: formData.longitude,
      notes: formData.notes,
      createdAt,
      createdBy: user?.name || 'Unknown',
      createdByEmail: user?.email,
      status: 'Open',
      priority: ruleBasedAnalysis.priorityLevel,
      mpaId: formData.mpaId,
      mpaName: formData.mpaName,
      ruleBasedAnalysis,
    };

    try {
      const stored = JSON.parse(localStorage.getItem(FIELD_INCIDENTS_KEY) || '[]') as FieldIncident[];
      const updated = [...stored, newIncident];
      localStorage.setItem(FIELD_INCIDENTS_KEY, JSON.stringify(updated));
      setExistingIncidents(updated);
    } catch {
      localStorage.setItem(FIELD_INCIDENTS_KEY, JSON.stringify([newIncident]));
      setExistingIncidents([newIncident]);
    }

    logAuditEvent({
      user: user?.email ?? 'unknown',
      role: user?.role,
      action: 'Field Incident Logged',
      target: incidentId,
      details: `Logged field incident ${incidentId} for ${newIncident.violationType}${newIncident.mpaName ? ` in MPA: ${newIncident.mpaName}` : ''}`,
      status: 'Success',
      module: 'Reporting System',
    });

    toast.success('Incident logged successfully', {
      description: `Case ID: ${incidentId}`,
    });

    navigate('/dashboard');
  };

  const violationTypes = [
    'Illegal Fishing - Dynamite',
    'Illegal Fishing - Cyanide',
    'Illegal Fishing - Trawling',
    'Unauthorized Entry',
    'Coral Destruction',
    'Marine Pollution',
    'Wildlife Poaching',
  ];

  const severityLevels = ['Low', 'Medium', 'High', 'Critical'];

  return (
    <div className="space-y-6">
      <div>
        <div className="mb-2 flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate('/dashboard')}
            className="gap-2"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Dashboard
          </Button>
        </div>
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-red-100 p-3">
            <Shield className="h-6 w-6 text-red-600" />
          </div>
          <div>
            <h2 className="text-3xl font-bold text-gray-900">Field Incident Log</h2>
            <p className="text-gray-600">Staff: {user?.name}</p>
          </div>
        </div>
      </div>

        <Card>
          <CardHeader>
            <CardTitle>Incident Report</CardTitle>
            <CardDescription>Document enforcement activities and violations</CardDescription>
          </CardHeader>
          <CardContent>
            {duplicateWarning && (
              <Alert className="border-amber-200 bg-amber-50 mb-4">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <div className="space-y-1">
                  <AlertTitle>Possible duplicate</AlertTitle>
                  <AlertDescription>{duplicateWarning}</AlertDescription>
                </div>
              </Alert>
            )}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="mpa">Marine Protected Area</Label>
                <Select
                  value={formData.mpaId || ''}
                  onValueChange={(v) => {
                    const selectedMpa = activeMpas.find(m => m.id === v);
                    setFormData({ 
                      ...formData, 
                      mpaId: v,
                      mpaName: selectedMpa?.name
                    });
                  }}
                >
                  <SelectTrigger id="mpa">
                    <SelectValue placeholder="Select MPA (optional)" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeMpas.map((mpa) => (
                      <SelectItem key={mpa.id} value={mpa.id}>
                        {mpa.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {formData.mpaName && (
                  <p className="text-xs text-slate-600">Incident will be linked to: <strong>{formData.mpaName}</strong></p>
                )}
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="violation">Violation Type *</Label>
                  <Select
                    value={formData.violationType || undefined}
                    onValueChange={(v) => setFormData({ ...formData, violationType: v })}
                  >
                    <SelectTrigger id="violation">
                      <SelectValue placeholder="Select violation" />
                    </SelectTrigger>
                    <SelectContent>
                      {violationTypes.map((v) => (
                          <SelectItem key={v || 'unknown'} value={v || 'unknown'}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="severity">Severity *</Label>
                  <Select
                    value={formData.severity || undefined}
                    onValueChange={(v) => setFormData({ ...formData, severity: v })}
                  >
                    <SelectTrigger id="severity">
                      <SelectValue placeholder="Select severity" />
                    </SelectTrigger>
                    <SelectContent>
                      {severityLevels.map((s) => (
                          <SelectItem key={s || 'unknown'} value={s || 'unknown'}>
                          {s}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="suspects">Suspects / Involved Parties</Label>
                <Input
                  id="suspects"
                  value={formData.suspects}
                  onChange={(e) => setFormData({ ...formData, suspects: e.target.value })}
                  placeholder="Names, vessel information, etc."
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="location">Location Description *</Label>
                <Input
                  id="location"
                  value={formData.location}
                  onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                  placeholder="Area name, landmark, or description"
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="latitude">Latitude</Label>
                  <Input
                    id="latitude"
                    type="number"
                    step="0.00001"
                    value={formData.latitude ?? ''}
                    onChange={(e) => setFormData({ 
                      ...formData, 
                      latitude: e.target.value ? parseFloat(e.target.value) : undefined 
                    })}
                    placeholder="e.g., 9.7880"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="longitude">Longitude</Label>
                  <Input
                    id="longitude"
                    type="number"
                    step="0.00001"
                    value={formData.longitude ?? ''}
                    onChange={(e) => setFormData({ 
                      ...formData, 
                      longitude: e.target.value ? parseFloat(e.target.value) : undefined 
                    })}
                    placeholder="e.g., 118.7545"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="evidence">Evidence Collected</Label>
                <Textarea
                  id="evidence"
                  value={formData.evidence}
                  onChange={(e) => setFormData({ ...formData, evidence: e.target.value })}
                  placeholder="Description of evidence, items confiscated..."
                  rows={3}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="notes">Staff Notes *</Label>
                <Textarea
                  id="notes"
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  placeholder="Detailed description of the incident..."
                  rows={5}
                />
              </div>

              <div className="space-y-2">
                <Label>Attach Evidence Photos</Label>
                <Button type="button" variant="outline" className="w-full gap-2">
                  <Camera className="h-4 w-4" />
                  Upload Photos / Documents
                </Button>
              </div>

              <div className="flex gap-2 pt-4">
                <Button type="submit" className="flex-1 gap-2">
                  <Save className="h-4 w-4" />
                  Save Incident Report
                </Button>
                <Button type="button" variant="outline" onClick={() => navigate('/dashboard')}>
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
  );
}
