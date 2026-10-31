import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Eye, Minus, Plus, TrendingDown, TrendingUp } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis, Radar, RadarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { toast } from 'sonner';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../components/ui/dialog';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Slider } from '../components/ui/slider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Textarea } from '../components/ui/textarea';
import { useAuth } from '../contexts/AuthContext';
import { useMpa } from '../contexts/MpaContext';
import { useSystemSettings } from '../lib/systemSettings';
import { getApiErrorMessage } from '../api/errors';
import {
  createMeatDraft,
  getMeatAssessment,
  listMeatAssessments,
  listMeatItems,
  returnMeatAssessment as returnMeatAssessmentApi,
  reviewMeatAssessment as reviewMeatAssessmentApi,
  saveMeatResponses,
  submitMeatAssessment,
  updateMeatDraft,
  type MeatAssessmentWriteInput,
} from '../api/meat';
import {
  calculateOverallScore,
  calculateIndicatorScores,
  CRITERIA_DEFINITIONS,
  EffectivenessAssessment,
  AssessmentCriteria,
  CriterionAssessment,
  getComparableAssessments,
  getOfficialAssessments,
  getPeriodLabel,
  getScoreChanges,
  hasDuplicateAssessment,
  loadEffectivenessAssessments,
  saveEffectivenessAssessments,
} from '../lib/effectivenessStorage';
import { MeatAssessmentForm } from '../components/MeatAssessmentForm';
import { MeatAssessmentResults } from '../components/MeatAssessmentResults';
import { countAnsweredMeatItems, evaluateMeatAssessment, type MeatAssessment, type MeatItemDefinition } from '../lib/meatAssessment';

const frequencies = ['Monthly', 'Quarterly', 'Semi-Annual', 'Annual'] as const;
type Frequency = typeof frequencies[number];
const periods: Record<Frequency, string[]> = {
  Monthly: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  Quarterly: ['Q1', 'Q2', 'Q3', 'Q4'],
  'Semi-Annual': ['First Half', 'Second Half'],
  Annual: ['Full Year'],
};
const statuses = ['All', 'Draft', 'Submitted', 'Reviewed', 'Returned'] as const;
type StatusFilter = typeof statuses[number];

type FormState = {
  id?: string;
  mpaId: string;
  frequency: Frequency;
  period: string;
  year: string;
  assessmentDate: string;
  criteria: AssessmentCriteria;
  notes: string;
};

const today = () => new Date().toISOString().slice(0, 10);
const blankForm = (mpaId: string): FormState => ({
  mpaId,
  frequency: 'Quarterly',
  period: 'Q1',
  year: String(new Date().getFullYear()),
  assessmentDate: today(),
  criteria: Object.keys(CRITERIA_DEFINITIONS).reduce((result, indicator) => {
    result[indicator as keyof AssessmentCriteria] = CRITERIA_DEFINITIONS[indicator as keyof typeof CRITERIA_DEFINITIONS].reduce((criteria, [key]) => {
      criteria[key] = { score: 3, observation: '' };
      return criteria;
    }, {} as Record<string, CriterionAssessment>);
    return result;
  }, {} as AssessmentCriteria),
  notes: '',
});

function scoreClass(score: number) {
  return score >= 85 ? 'text-green-600' : score >= 70 ? 'text-teal-600' : score >= 50 ? 'text-amber-600' : 'text-red-600';
}

function statusBadge(status: EffectivenessAssessment['status']) {
  const colors: Record<EffectivenessAssessment['status'], string> = {
    Draft: 'bg-slate-100 text-slate-700',
    Submitted: 'bg-blue-100 text-blue-800',
    Reviewed: 'bg-green-100 text-green-800',
    Returned: 'bg-amber-100 text-amber-800',
  };
  return <Badge className={colors[status]}>{status}</Badge>;
}

export function ManagementEffectiveness() {
  const { user, isStaff, isAdmin, managedUsers } = useAuth();
  const { activeMpas } = useMpa();
  const settings = useSystemSettings();
  const [searchParams, setSearchParams] = useSearchParams();
  const availableFrequencies = frequencies.filter((frequency) => settings.effectiveness.enabledFrequencies.includes(frequency));
  const mpas = activeMpas;
  const [assessments, setAssessments] = useState<EffectivenessAssessment[]>([]);
  const [selectedMpa, setSelectedMpa] = useState(isAdmin ? '' : mpas[0]?.id || '');
  const [frequencyFilter, setFrequencyFilter] = useState<Frequency | 'all'>('Quarterly');
  const [yearFilter, setYearFilter] = useState('all');
  const [periodFilter, setPeriodFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('All');
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(() => blankForm(mpas[0]?.id || ''));
  const [formBaseline, setFormBaseline] = useState('');
  const [viewedAssessment, setViewedAssessment] = useState<EffectivenessAssessment | null>(null);
  const [returningId, setReturningId] = useState<string | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [meatAssessments, setMeatAssessments] = useState<MeatAssessment[]>([]);
  const [meatCatalog, setMeatCatalog] = useState<MeatItemDefinition[]>([]);
  const [meatFormOpen, setMeatFormOpen] = useState(false);
  const [meatEditing, setMeatEditing] = useState<MeatAssessment | null>(null);
  const [meatReadOnly, setMeatReadOnly] = useState(false);
  const [meatViewTab, setMeatViewTab] = useState<'results' | 'details'>('results');
  const [meatReturningId, setMeatReturningId] = useState<string | null>(null);
  const [meatReturnReason, setMeatReturnReason] = useState('');

  useEffect(() => {
    const reload = () => setAssessments(loadEffectivenessAssessments());
    reload();
    window.addEventListener('effectiveness-assessments-updated', reload);
    return () => window.removeEventListener('effectiveness-assessments-updated', reload);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const loadMeat = async () => {
      try {
        const catalog = await listMeatItems(controller.signal);
        const records = await listMeatAssessments(catalog, controller.signal);
        if (active) {
          setMeatCatalog(catalog);
          setMeatAssessments(records);
        }
      } catch (error) {
        if (active && !controller.signal.aborted) {
          toast.error(`Unable to load MEAT assessments: ${getApiErrorMessage(error)}`);
        }
      }
    };
    void loadMeat();
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    if (isAdmin) return;
    if (mpas.length === 0) setSelectedMpa('');
    else if (!mpas.some((mpa) => mpa.id === selectedMpa)) setSelectedMpa(mpas[0].id);
  }, [isAdmin, mpas, selectedMpa]);

  useEffect(() => {
    if (frequencyFilter !== 'all' && !availableFrequencies.includes(frequencyFilter)) {
      setFrequencyFilter(availableFrequencies[0] || 'all');
    }
  }, [availableFrequencies, frequencyFilter]);

  useEffect(() => {
    if (isStaff && searchParams.get('new') === '1' && mpas.length && meatCatalog.length > 0) {
      setMeatEditing(null);
      setMeatReadOnly(false);
      setMeatViewTab('details');
      setMeatFormOpen(true);
      setSearchParams({}, { replace: true });
    }
  }, [isStaff, mpas, meatCatalog.length, searchParams, setSearchParams]);

  const filtered = useMemo(() => assessments.filter((assessment) => (
    (!selectedMpa || assessment.mpaId === selectedMpa) &&
    (frequencyFilter === 'all' || assessment.reportingFrequency === frequencyFilter) &&
    (yearFilter === 'all' || String(assessment.year) === yearFilter) &&
    (periodFilter === 'all' || assessment.reportingPeriod.startsWith(periodFilter)) &&
    (statusFilter === 'All' || assessment.status === statusFilter)
  )), [assessments, selectedMpa, frequencyFilter, yearFilter, periodFilter, statusFilter]);

  const officialAssessments = useMemo(() => getOfficialAssessments(assessments), [assessments]);
  const completedForMpa = useMemo(
    () => officialAssessments.filter((item) => !selectedMpa || item.mpaId === selectedMpa),
    [officialAssessments, selectedMpa],
  );
  const latest = useMemo(() => [...completedForMpa].sort((a, b) =>
    `${b.year}-${b.periodNumber ?? 0}-${b.assessmentDate}`.localeCompare(
      `${a.year}-${a.periodNumber ?? 0}-${a.assessmentDate}`,
    )), [completedForMpa])[0];
  const previous = latest ? getComparableAssessments(officialAssessments, latest)[0] : undefined;
  const changes = latest ? getScoreChanges(latest, previous) : null;
  const selectedMpaData = mpas.find((mpa) => mpa.id === selectedMpa);
  const reviewerName = meatEditing?.reviewedByName || (meatEditing?.reviewedBy ? managedUsers.find((candidate) => candidate.id === meatEditing.reviewedBy)?.name : undefined);
  const editingAssessment = form.id ? assessments.find((assessment) => assessment.id === form.id) : undefined;
  const lowestIndicator = latest ? Object.entries(latest.scores).sort(([, first], [, second]) => first - second)[0] : undefined;

  const trendRecords = useMemo(() => [...officialAssessments]
    .filter((item) => (!selectedMpa || item.mpaId === selectedMpa) &&
      (frequencyFilter === 'all' || item.reportingFrequency === frequencyFilter))
    .sort((a, b) => `${a.year}-${a.periodNumber ?? 0}-${a.assessmentDate}`.localeCompare(
      `${b.year}-${b.periodNumber ?? 0}-${b.assessmentDate}`,
    )), [officialAssessments, selectedMpa, frequencyFilter]);

  const comparison = useMemo(() => mpas.map((mpa) => {
    const records = officialAssessments.filter((item) => item.mpaId === mpa.id &&
      (frequencyFilter === 'all' || item.reportingFrequency === frequencyFilter));
    const record = [...records].sort((a, b) => b.assessmentDate.localeCompare(a.assessmentDate))[0];
    return record ? { mpa, record } : null;
  }).filter((item): item is { mpa: typeof mpas[number]; record: EffectivenessAssessment } => Boolean(item)), [officialAssessments, mpas, frequencyFilter]);

  const averages = useMemo(() => {
    if (!completedForMpa.length) return null;
    const average = (key: keyof EffectivenessAssessment['scores']) =>
      completedForMpa.reduce((sum, item) => sum + item.scores[key], 0) / completedForMpa.length;
    return {
      overall: completedForMpa.reduce((sum, item) => sum + item.overall, 0) / completedForMpa.length,
      management: average('management'),
      enforcement: average('enforcement'),
      community: average('community'),
      ecological: average('ecological'),
    };
  }, [completedForMpa]);

  const saveAssessment = (submit: boolean) => {
    if (!isStaff || !user) return toast.error('Only Staff users can save assessments.');
    const year = Number(form.year);
    if (!form.mpaId || !Number.isInteger(year) || year < 2000 || !form.period || !form.assessmentDate) {
      return toast.error('MPA, year, period, and assessment date are required.');
    }
    const existing = form.id ? assessments.find((item) => item.id === form.id) : undefined;
    if (existing && existing.status !== 'Draft' && existing.status !== 'Returned') {
      return toast.error('Only Draft or Returned assessments can be edited.');
    }
    const reportingPeriod = getPeriodLabel(form.frequency, year, form.period);
    if (hasDuplicateAssessment(assessments, {
      mpaId: form.mpaId,
      year,
      reportingFrequency: form.frequency,
      reportingPeriod,
    }, form.id)) {
      return toast.error('An assessment already exists for this MPA and reporting period.');
    }
    const mpa = mpas.find((item) => item.id === form.mpaId);
    const scores = calculateIndicatorScores(form.criteria);
    const record: EffectivenessAssessment = {
      id: form.id || `assessment-${Date.now()}`,
      mpaId: form.mpaId,
      mpaName: mpa?.name || 'Unknown MPA',
      reportingFrequency: form.frequency,
      reportingPeriod,
      year,
      periodNumber: periods[form.frequency].indexOf(form.period) + 1,
      quarter: form.frequency === 'Quarterly' ? periods.Quarterly.indexOf(form.period) + 1 : 0,
      assessmentDate: form.assessmentDate,
      submittedBy: existing?.submittedBy || user.id,
      submittedByName: existing?.submittedByName || user.name,
      status: submit ? 'Submitted' : 'Draft',
      notes: form.notes.trim(),
      criteria: form.criteria,
      adminFeedback: submit ? undefined : existing?.adminFeedback,
      reviewedBy: submit ? undefined : existing?.reviewedBy,
      reviewedByName: submit ? undefined : existing?.reviewedByName,
      reviewedAt: submit ? undefined : existing?.reviewedAt,
      scores,
      overall: calculateOverallScore(scores),
    };
    const next = existing
      ? assessments.map((item) => item.id === existing.id ? record : item)
      : [...assessments, record];
    saveEffectivenessAssessments(next);
    setAssessments(next);
    setFormOpen(false);
    toast.success(submit ? 'Assessment submitted for Admin review.' : 'Assessment saved as Draft.');
  };

  const refreshMeatAssessments = async () => {
    const records = await listMeatAssessments(meatCatalog);
    setMeatAssessments(records);
    return records;
  };

  const saveMeatAssessment = async (
    record: MeatAssessment,
    submit: boolean,
    onDraftCreated: (assessment: MeatAssessment) => void,
  ) => {
    const input: MeatAssessmentWriteInput = {
      mpaId: record.mpaId,
      assessmentDate: record.assessmentDate,
      evaluatorName: record.evaluatorName,
      evaluatorOrganization: record.evaluatorOrganization,
      evaluatorRole: record.evaluatorRole,
      notes: record.remarks,
    };
    const metadata = record.id
      ? await updateMeatDraft(record.id, input, meatCatalog)
      : await createMeatDraft(input, meatCatalog);
    onDraftCreated(metadata);
    await saveMeatResponses(metadata.id, record.answers, meatCatalog);
    if (submit) await submitMeatAssessment(metadata.id, meatCatalog);
    await refreshMeatAssessments();
    setMeatFormOpen(false);
    setMeatEditing(null);
    setMeatReadOnly(false);
    setMeatViewTab('results');
    toast.success(submit ? 'MEAT assessment submitted for Admin review.' : 'MEAT assessment saved as Draft.');
  };

  const closeMeatForm = () => {
    setMeatFormOpen(false);
    setMeatEditing(null);
    setMeatReadOnly(false);
  };

  const reviewMeatAssessment = async (assessment: MeatAssessment) => {
    if (!isAdmin || !user || assessment.status !== 'Submitted') return;
    try {
      await reviewMeatAssessmentApi(assessment.id, meatCatalog);
      await refreshMeatAssessments();
      toast.success('MEAT assessment marked as Reviewed.');
    } catch (error) {
      toast.error(`Unable to review the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  };

  const returnMeatAssessment = async () => {
    if (!isAdmin || !user || !meatReturningId || !meatReturnReason.trim()) {
      return toast.error('A return reason is required for the MEAT assessment.');
    }
    try {
      await returnMeatAssessmentApi(meatReturningId, meatReturnReason.trim(), meatCatalog);
      await refreshMeatAssessments();
      setMeatReturningId(null);
      setMeatReturnReason('');
      toast.success('MEAT assessment returned to Staff.');
    } catch (error) {
      toast.error(`Unable to return the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  };

  const openMeatAssessment = useCallback(async (assessment: MeatAssessment, readOnly: boolean) => {
    try {
      const detailed = await getMeatAssessment(assessment.id, meatCatalog);
      setMeatEditing(detailed);
      setMeatReadOnly(readOnly);
      setMeatFormOpen(true);
    } catch (error) {
      toast.error(`Unable to load the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  }, [meatCatalog]);

  useEffect(() => {
    const assessmentId = searchParams.get('meatAssessmentId');
    if (!assessmentId || meatCatalog.length === 0) return;
    const assessment = meatAssessments.find((item) => item.id === assessmentId);
    if (!assessment) return;
    void openMeatAssessment(
      assessment,
      searchParams.get('meatAssessmentMode') !== 'edit',
    );
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('meatAssessmentId');
    nextParams.delete('meatAssessmentMode');
    setSearchParams(nextParams, { replace: true });
  }, [meatAssessments, meatCatalog.length, searchParams, setSearchParams, openMeatAssessment]);

  const requestFormClose = () => {
    const hasUnsavedChanges = formBaseline !== JSON.stringify(form);
    if (hasUnsavedChanges && !window.confirm('You have unsaved changes. Discard them and close this assessment?')) {
      return;
    }
    setFormOpen(false);
  };

  const editAssessment = (assessment: EffectivenessAssessment) => {
    if (!isStaff || !['Draft', 'Returned'].includes(assessment.status)) return;
    const period = periods[assessment.reportingFrequency].find((item) =>
      assessment.reportingPeriod.startsWith(item),
    ) || periods[assessment.reportingFrequency][0];
    setForm({
      id: assessment.id,
      mpaId: assessment.mpaId,
      frequency: assessment.reportingFrequency,
      period,
      year: String(assessment.year),
      assessmentDate: assessment.assessmentDate,
      criteria: assessment.criteria || blankForm(assessment.mpaId).criteria,
      notes: assessment.notes,
    });
    setFormBaseline(JSON.stringify({
      id: assessment.id,
      mpaId: assessment.mpaId,
      frequency: assessment.reportingFrequency,
      period,
      year: String(assessment.year),
      assessmentDate: assessment.assessmentDate,
      criteria: assessment.criteria || blankForm(assessment.mpaId).criteria,
      notes: assessment.notes,
    }));
    setFormOpen(true);
  };

  const reviewAssessment = (assessment: EffectivenessAssessment) => {
    if (!isAdmin || !user || assessment.status !== 'Submitted') return;
    const next = assessments.map((item) => item.id === assessment.id ? {
      ...item,
      status: 'Reviewed' as const,
      reviewedBy: user.id,
      reviewedByName: user.name,
      reviewedAt: today(),
      adminFeedback: 'Reviewed by Admin.',
    } : item);
    saveEffectivenessAssessments(next);
    setAssessments(next);
    toast.success('Assessment marked as Reviewed.');
  };

  const returnAssessment = () => {
    if (!isAdmin || !user || !returningId || !returnReason.trim()) {
      return toast.error('A return reason is required.');
    }
    const next = assessments.map((item) => item.id === returningId ? {
      ...item,
      status: 'Returned' as const,
      reviewedBy: user.id,
      reviewedByName: user.name,
      reviewedAt: today(),
      adminFeedback: returnReason.trim(),
    } : item);
    saveEffectivenessAssessments(next);
    setAssessments(next);
    setReturningId(null);
    setReturnReason('');
    toast.success('Assessment returned to Staff.');
  };

  const trendData = trendRecords.map((item) => ({
    period: item.reportingPeriod,
    overall: item.overall,
    ...item.scores,
  }));
  const formScores = calculateIndicatorScores(form.criteria);
  const formOverall = calculateOverallScore(formScores);
  const formPrevious = officialAssessments
    .filter((item) => item.mpaId === form.mpaId && item.reportingFrequency === form.frequency && item.id !== form.id)
    .sort((a, b) => `${b.year}-${b.periodNumber ?? 0}`.localeCompare(`${a.year}-${a.periodNumber ?? 0}`))[0];
  const radarData = latest ? Object.entries(latest.scores).map(([category, score]) => ({
    category: category[0].toUpperCase() + category.slice(1),
    score,
  })) : [];
  const trendCounts = officialAssessments.reduce((counts, item) => {
    const prior = getComparableAssessments(officialAssessments, item)[0];
    const difference = getScoreChanges(item, prior)?.overall || 0;
    if (difference > 0) counts.improving += 1;
    else if (difference < 0) counts.declining += 1;
    else counts.stable += 1;
    return counts;
  }, { improving: 0, declining: 0, stable: 0 });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-3xl font-bold text-gray-900">Management Effectiveness Tracking</h2>
          <p className="mt-1 text-gray-600">Periodic MPA assessments, review, and performance trends</p>
        </div>
        {isStaff && <Button disabled={!meatCatalog.length} onClick={() => { setMeatEditing(null); setMeatReadOnly(false); setMeatViewTab('details'); setMeatFormOpen(true); }} className="bg-gradient-to-r from-blue-600 to-teal-600"><Plus className="mr-2 h-4 w-4" />New Assessment</Button>}
      </div>

      <section aria-labelledby="periodic-effectiveness-heading">
        <h3 id="periodic-effectiveness-heading" className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-600">Periodic Effectiveness Assessments</h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {(['Assessments', 'Drafts', 'Submitted', 'Reviewed', 'Returned'] as const).map((label) => {
          const value = label === 'Assessments' ? assessments.length : assessments.filter((item) => item.status === label.slice(0, -1) || item.status === label).length;
          return <Card key={label} className="min-w-0"><CardHeader className="min-w-0 p-3 text-center sm:p-6"><CardDescription className="break-words leading-tight">{label}</CardDescription><CardTitle className="break-words text-2xl leading-none tabular-nums sm:text-3xl">{value}</CardTitle></CardHeader></Card>;
        })}
        </div>
      </section>

      <Card><CardHeader><CardTitle>MPA MEAT Assessments (2011 Tool)</CardTitle><CardDescription>{meatAssessments.length === 0 ? 'Official MEAT assessment catalog. No MEAT assessments yet — Staff can start one with New Assessment.' : `${meatAssessments.length} MEAT record(s).`}</CardDescription></CardHeader>{meatAssessments.length > 0 && <CardContent><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="px-3 py-3">MPA</th><th className="px-3 py-3">Evaluation Date</th><th className="px-3 py-3">Evaluator</th><th className="px-3 py-3">Progress</th><th className="px-3 py-3">Status</th><th className="px-3 py-3">Actions</th></tr></thead><tbody>{meatAssessments.map((assessment) => { const progress = countAnsweredMeatItems(assessment, meatCatalog); return <tr key={assessment.id} className="border-b align-top"><td className="px-3 py-3 font-medium">{assessment.mpaName}</td><td className="px-3 py-3 whitespace-nowrap">{assessment.assessmentDate}</td><td className="px-3 py-3">{assessment.evaluatorName || assessment.submittedByName}</td><td className="px-3 py-3">{progress.answered} / {progress.total} items</td><td className="px-3 py-3">{statusBadge(assessment.status)}{assessment.adminFeedback && <p className="mt-1 max-w-[220px] text-xs text-amber-800">{assessment.adminFeedback}</p>}</td><td className="px-3 py-3"><div className="flex flex-wrap gap-1">{isStaff && (assessment.status === 'Draft' || assessment.status === 'Returned') && <Button size="sm" variant="outline" onClick={() => { void openMeatAssessment(assessment, false); }}>Continue</Button>}{isAdmin && assessment.status === 'Submitted' && <Button size="sm" variant="outline" onClick={() => { void reviewMeatAssessment(assessment); }}>Review</Button>}{isAdmin && assessment.status === 'Submitted' && <Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(assessment.id); setMeatReturnReason(''); }}>Return</Button>}<Button size="sm" variant="ghost" onClick={() => { void openMeatAssessment(assessment, true); }}><Eye className="mr-1 h-3 w-3" />View</Button></div></td></tr>; })}</tbody></table></div>{meatReturningId && <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4"><p className="text-sm font-semibold text-amber-900">Return MEAT assessment to Staff</p><Textarea value={meatReturnReason} onChange={(event) => setMeatReturnReason(event.target.value)} placeholder="Add a reason for the return so staff can revise the assessment." rows={3} className="mt-3" /><div className="mt-3 flex flex-wrap gap-2"><Button size="sm" onClick={() => { void returnMeatAssessment(); }}>Return Assessment</Button><Button size="sm" variant="outline" onClick={() => { setMeatReturningId(null); setMeatReturnReason(''); }}>Cancel</Button></div></div>}</CardContent>}</Card>

      <Dialog open={meatFormOpen} onOpenChange={(open) => { if (!open) closeMeatForm(); }}>
        <DialogContent className="manual-mpa-modal manual-mpa-dark flex h-[96vh] max-h-[96vh] w-[calc(100%-1rem)] !max-w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:w-[96vw]">
          {meatEditing && (meatEditing.status === 'Submitted' || meatEditing.status === 'Reviewed') ? (
            <>
              <DialogHeader className="shrink-0 border-b border-slate-700 bg-slate-900 px-5 py-4 pr-14 text-left sm:px-7">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><DialogTitle className="text-xl font-semibold text-slate-100">MPA MEAT Assessment</DialogTitle><DialogDescription className="mt-1 text-sm text-slate-300">Calculated result summary and read-only assessment details.</DialogDescription></div>
                  {isAdmin && meatEditing.status === 'Submitted' && <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => { void reviewMeatAssessment(meatEditing); closeMeatForm(); }}>Review</Button><Button size="sm" variant="secondary" onClick={() => { setMeatReturningId(meatEditing.id); setMeatReturnReason(''); closeMeatForm(); }}>Return</Button></div>}
                </div>
              </DialogHeader>
              <Tabs value={meatViewTab} onValueChange={(value) => setMeatViewTab(value as 'results' | 'details')} className="flex min-h-0 flex-1 flex-col space-y-3">
                <TabsList className="mx-4 mt-3 grid w-[calc(100%-2rem)] grid-cols-2 border border-slate-700 bg-slate-900 text-slate-300 sm:mx-6 sm:w-[calc(100%-3rem)]"><TabsTrigger className="text-slate-300 hover:bg-slate-800 hover:text-white data-[state=active]:bg-sky-800 data-[state=active]:text-white focus-visible:ring-sky-400" value="results">Results Summary</TabsTrigger><TabsTrigger className="text-slate-300 hover:bg-slate-800 hover:text-white data-[state=active]:bg-sky-800 data-[state=active]:text-white focus-visible:ring-sky-400" value="details">Assessment Details</TabsTrigger></TabsList>
                <TabsContent value="results" className="min-h-0 flex-1 overflow-hidden"><MeatAssessmentResults assessment={meatEditing} reviewerName={reviewerName} mpa={mpas.find((mpa) => mpa.id === meatEditing.mpaId)} result={evaluateMeatAssessment(meatEditing.answers, meatEditing.assessmentDate, mpas.find((mpa) => mpa.id === meatEditing.mpaId)?.dateEstablished, meatCatalog)} catalog={meatCatalog} /></TabsContent>
                <TabsContent value="details" className="min-h-0 flex-1 overflow-hidden"><div className="flex h-full min-h-0 flex-col"><MeatAssessmentForm initial={meatEditing} mpas={mpas} catalog={meatCatalog} readOnly userId={user?.id || ''} userName={user?.name || ''} onSave={saveMeatAssessment} onCancel={closeMeatForm} /></div></TabsContent>
              </Tabs>
            </>
          ) : (
            <MeatAssessmentForm initial={meatEditing} mpas={mpas} catalog={meatCatalog} readOnly={meatReadOnly || !isStaff} userId={user?.id || ''} userName={user?.name || ''} onSave={saveMeatAssessment} onCancel={closeMeatForm} />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={isStaff && formOpen} onOpenChange={(open) => { if (!open) requestFormClose(); }}>
        <DialogContent className="flex max-h-[92vh] w-[calc(100%-1rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0 sm:w-[85vw]">
          <DialogHeader className="shrink-0 border-b bg-slate-50/80 px-6 py-5 pr-14 text-left"><div className="flex flex-wrap items-start justify-between gap-3"><div><DialogTitle className="text-xl text-slate-950">{form.id ? 'Continue Management Effectiveness Assessment' : 'New Management Effectiveness Assessment'}</DialogTitle><DialogDescription className="mt-2 max-w-2xl">Complete the periodic assessment criteria, review the calculated summary, then save a draft or submit it for Admin review.</DialogDescription></div>{editingAssessment && statusBadge(editingAssessment.status)}</div><div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600"><span className="font-semibold text-slate-900">{mpas.find((mpa) => mpa.id === form.mpaId)?.name || 'Select an MPA'}</span><span aria-hidden="true">•</span><span>{form.frequency} · {form.period} {form.year}</span><span aria-hidden="true">•</span><span>Assessment date {form.assessmentDate}</span></div></DialogHeader>
          <CardContent className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
        {editingAssessment?.adminFeedback && <div className="rounded-lg border border-amber-300 bg-amber-50 p-4"><p className="text-xs font-bold uppercase tracking-wide text-amber-900">Returned for Revision · Admin Feedback</p><p className="mt-2 text-sm leading-6 text-amber-800">{editingAssessment.adminFeedback}</p></div>}
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"><div className="mb-4"><h3 className="text-sm font-semibold uppercase tracking-wide text-slate-900">Assessment Information</h3><p className="mt-1 text-sm text-slate-500">Confirm the reporting context before rating the indicators.</p></div><div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2"><Label>MPA</Label><Select value={form.mpaId} onValueChange={(value) => setForm({ ...form, mpaId: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{mpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-2"><Label>Reporting Frequency</Label><Select value={form.frequency} onValueChange={(value) => { const frequency = value as Frequency; setForm({ ...form, frequency, period: periods[frequency][0] }); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{availableFrequencies.map((frequency) => <SelectItem key={frequency} value={frequency}>{frequency}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-2"><Label>Reporting Period</Label><Select value={form.period} onValueChange={(value) => setForm({ ...form, period: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{periods[form.frequency].map((period) => <SelectItem key={period} value={period}>{period}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-2"><Label>Assessment Year</Label><Input type="number" min="2000" max="2100" value={form.year} onChange={(event) => setForm({ ...form, year: event.target.value })} /></div>
        </div><div className="mt-4 grid gap-4 md:grid-cols-2"><div className="space-y-2"><Label>Assessment Date</Label><Input type="date" value={form.assessmentDate} onChange={(event) => setForm({ ...form, assessmentDate: event.target.value })} /></div><div className="rounded-md bg-slate-50 px-4 py-2.5 text-sm"><p className="text-xs text-slate-500">Staff submitter</p><p className="mt-1 font-medium text-slate-900">{editingAssessment?.submittedByName || user?.name || 'Current Staff user'}</p></div></div></section>
        <div className="space-y-5">{(Object.keys(CRITERIA_DEFINITIONS) as Array<keyof AssessmentCriteria>).map((indicator) => { const indicatorScore = calculateIndicatorScores(form.criteria)[indicator]; return <Card key={indicator} className="overflow-hidden border-slate-200 shadow-sm"><CardHeader className="border-b bg-slate-50/70 px-5 py-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><CardTitle className="text-base capitalize tracking-wide text-slate-950">{indicator}</CardTitle><CardDescription className="mt-1">Prototype criteria for this indicator. The criteria are configurable and are not presented as an official validated framework.</CardDescription></div><div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-right"><p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Indicator score</p><p className="text-xl font-bold text-blue-700">{indicatorScore.toFixed(1)} <span className="text-sm font-medium text-slate-500">/ 100</span></p></div></div></CardHeader><CardContent className="space-y-3 p-4 sm:p-5">{CRITERIA_DEFINITIONS[indicator].map(([key, label]) => { const criterion = form.criteria[indicator][key]; return <div key={key} className="space-y-3 rounded-lg border border-slate-100 bg-slate-50/50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><Label className="text-sm font-semibold text-slate-900">{label}</Label><span className="rounded-full bg-blue-50 px-2.5 py-1 text-sm font-semibold text-blue-700">{criterion.score} / 5</span></div><div className="space-y-1.5"><Slider value={[criterion.score]} onValueChange={(value) => setForm({ ...form, criteria: { ...form.criteria, [indicator]: { ...form.criteria[indicator], [key]: { ...criterion, score: value[0] } } } })} min={1} max={5} step={1} /><div className="flex justify-between text-[11px] text-slate-500"><span>1 Very Poor</span><span>2 Poor</span><span>3 Fair</span><span>4 Good</span><span>5 Excellent</span></div></div><Textarea value={criterion.observation} onChange={(event) => setForm({ ...form, criteria: { ...form.criteria, [indicator]: { ...form.criteria[indicator], [key]: { ...criterion, observation: event.target.value } } } })} placeholder="Optional observation, reference number, or activity count" rows={2} /></div>; })}</CardContent></Card>; })}</div>
        <section className="rounded-xl border border-blue-200 bg-blue-50/70 p-5"><div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-blue-800">Assessment Summary</p><p className="mt-1 text-sm text-blue-900">Calculated from the current 1–5 criterion ratings.</p></div><div className="rounded-lg bg-white px-5 py-3 text-center shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Overall effectiveness</p><p className="text-3xl font-bold text-blue-700">{formOverall.toFixed(1)} <span className="text-base font-medium text-slate-500">/ 100</span></p></div></div><div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[['Management', formScores.management], ['Enforcement', formScores.enforcement], ['Community', formScores.community], ['Ecological', formScores.ecological]].map(([label, value]) => <div key={label as string} className="rounded-md border border-blue-100 bg-white px-3 py-2"><p className="text-xs text-slate-500">{label}</p><p className="text-lg font-bold text-slate-900">{Number(value).toFixed(1)} <span className="text-xs font-medium text-slate-500">/ 100</span></p></div>)}</div>{formPrevious ? <div className="mt-4 rounded-md border border-blue-100 bg-white p-3 text-sm text-blue-900"><p className="font-semibold">Previous Reviewed Assessment · {formPrevious.reportingPeriod}</p><p className="mt-1">Previous score {formPrevious.overall.toFixed(1)} / 100 · Current score {formOverall.toFixed(1)} / 100 · Change {(formOverall - formPrevious.overall) >= 0 ? '+' : ''}{(formOverall - formPrevious.overall).toFixed(1)} points</p></div> : <p className="mt-4 text-sm text-blue-800">No previous reviewed assessment available for comparison.</p>}<p className="mt-3 text-xs text-blue-700">Scale: 1 Poor, 2 Fair, 3 Good, 4 Very Good, 5 Excellent. Each indicator averages its criteria and converts to 0–100.</p></section>
        <div className="space-y-2"><Label>Notes and Observations</Label><Textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Key observations, evidence, challenges, and recommendations..." rows={4} /></div>
        <div className="sticky bottom-0 -mx-4 flex flex-col-reverse gap-2 border-t bg-white/95 px-4 py-4 backdrop-blur sm:-mx-6 sm:flex-row sm:justify-end sm:px-6"><Button variant="ghost" onClick={requestFormClose}>Cancel</Button><Button variant="outline" onClick={() => saveAssessment(false)}>Save Draft</Button><Button onClick={() => saveAssessment(true)}>Submit Assessment</Button></div>
          </CardContent>
        </DialogContent>
      </Dialog>

      <Card><CardHeader><CardTitle>Assessment Filters</CardTitle><CardDescription>Filter history, charts, and review records.</CardDescription></CardHeader><CardContent><div className="grid gap-3 md:grid-cols-5">
        <Select value={selectedMpa || 'all'} onValueChange={(value) => setSelectedMpa(value === 'all' ? '' : value)}><SelectTrigger><SelectValue placeholder="MPA" /></SelectTrigger><SelectContent><SelectItem value="all">All MPAs</SelectItem>{mpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent></Select>
        <Select value={yearFilter} onValueChange={setYearFilter}><SelectTrigger><SelectValue placeholder="Year" /></SelectTrigger><SelectContent><SelectItem value="all">All Years</SelectItem>{Array.from(new Set(assessments.map((item) => String(item.year)))).sort().map((year) => <SelectItem key={year} value={year}>{year}</SelectItem>)}</SelectContent></Select>
        <Select value={frequencyFilter} onValueChange={(value) => { setFrequencyFilter(value as Frequency | 'all'); setPeriodFilter('all'); }}><SelectTrigger><SelectValue placeholder="Frequency" /></SelectTrigger><SelectContent><SelectItem value="all">All Frequencies</SelectItem>{availableFrequencies.map((frequency) => <SelectItem key={frequency} value={frequency}>{frequency}</SelectItem>)}</SelectContent></Select>
        <Select value={periodFilter} onValueChange={setPeriodFilter}><SelectTrigger><SelectValue placeholder="Period" /></SelectTrigger><SelectContent><SelectItem value="all">All Periods</SelectItem>{(frequencyFilter === 'all' ? periods.Quarterly : periods[frequencyFilter]).map((period) => <SelectItem key={period} value={period}>{period}</SelectItem>)}</SelectContent></Select>
        <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as StatusFilter)}><SelectTrigger><SelectValue placeholder="Status" /></SelectTrigger><SelectContent>{statuses.map((status) => <SelectItem key={status} value={status}>{status === 'All' ? 'All Statuses' : status}</SelectItem>)}</SelectContent></Select>
      </div></CardContent></Card>

      {latest && <Card><CardHeader><CardTitle>Latest Assessment: {latest.reportingPeriod}</CardTitle><CardDescription>{selectedMpaData?.name || latest.mpaName} · {latest.reportingFrequency} · {latest.status}</CardDescription></CardHeader><CardContent><div className="grid gap-4 md:grid-cols-4"><div><p className="text-sm text-gray-600">Overall</p><p className={`text-3xl font-bold ${scoreClass(latest.overall)}`}>{latest.overall.toFixed(1)}%</p></div><div><p className="text-sm text-gray-600">Previous Comparable</p><p className="font-semibold">{previous ? `${previous.reportingPeriod}: ${previous.overall.toFixed(1)}%` : 'None'}</p></div><div><p className="text-sm text-gray-600">Change</p><p className={`font-semibold ${(changes?.overall || 0) >= 0 ? 'text-green-600' : 'text-red-600'}`}>{changes?.overall === undefined ? 'No comparable period' : `${changes.overall > 0 ? '+' : ''}${changes.overall.toFixed(1)} points`}</p></div><div><p className="text-sm text-gray-600">Trend</p><p className="flex items-center gap-2 font-semibold">{(changes?.overall || 0) > 0 ? <TrendingUp className="h-4 w-4 text-green-600" /> : (changes?.overall || 0) < 0 ? <TrendingDown className="h-4 w-4 text-red-600" /> : <Minus className="h-4 w-4" />}{(changes?.overall || 0) > 0 ? 'Improving' : (changes?.overall || 0) < 0 ? 'Declining' : 'Stable'}</p></div></div></CardContent></Card>}
      {latest && lowestIndicator && <Card className="border-amber-200 bg-amber-50"><CardHeader><CardTitle className="text-base">Lowest-scoring indicator</CardTitle><CardDescription>Potential focus area based on the current Reviewed assessment.</CardDescription></CardHeader><CardContent><p className="text-xl font-bold capitalize">{lowestIndicator[0]} · {lowestIndicator[1]} / 100</p></CardContent></Card>}

      {viewedAssessment && <Card className="border-2 border-slate-300"><CardHeader><div className="flex items-start justify-between gap-4"><div><CardTitle>Assessment Details</CardTitle><CardDescription>{viewedAssessment.mpaName} · {viewedAssessment.reportingPeriod} · submitted by {viewedAssessment.submittedByName}</CardDescription></div><Button variant="ghost" onClick={() => setViewedAssessment(null)}>Close</Button></div></CardHeader><CardContent className="space-y-4"><div className="grid gap-3 md:grid-cols-5"><div><p className="text-xs text-gray-500">Frequency</p><p className="font-medium">{viewedAssessment.reportingFrequency}</p></div><div><p className="text-xs text-gray-500">Assessment Date</p><p className="font-medium">{viewedAssessment.assessmentDate}</p></div><div><p className="text-xs text-gray-500">Overall</p><p className={`font-bold ${scoreClass(viewedAssessment.overall)}`}>{viewedAssessment.overall.toFixed(1)}%</p></div><div><p className="text-xs text-gray-500">Status</p>{statusBadge(viewedAssessment.status)}</div><div><p className="text-xs text-gray-500">Reviewed By</p><p className="font-medium">{viewedAssessment.reviewedByName || 'Not reviewed'}</p></div></div><div className="grid gap-3 md:grid-cols-4">{Object.entries(viewedAssessment.scores).map(([label, score]) => <div key={label} className="rounded bg-slate-50 p-3"><p className="text-xs capitalize text-gray-500">{label}</p><p className="text-xl font-bold">{score}%</p></div>)}</div><div><p className="text-sm font-medium">Notes and Observations</p><p className="mt-1 whitespace-pre-wrap text-sm text-gray-700">{viewedAssessment.notes || 'No notes provided.'}</p></div>{viewedAssessment.adminFeedback && <div className="rounded bg-amber-50 p-3"><p className="text-sm font-medium text-amber-900">Admin Feedback</p><p className="mt-1 text-sm text-amber-800">{viewedAssessment.adminFeedback}</p></div>}</CardContent></Card>}
      {viewedAssessment && <Card className="border-2 border-slate-300"><CardHeader><div className="flex items-start justify-between gap-4"><div><CardTitle>Assessment Details</CardTitle><CardDescription>{viewedAssessment.mpaName} · {viewedAssessment.reportingPeriod} · submitted by {viewedAssessment.submittedByName}</CardDescription></div><Button variant="ghost" onClick={() => setViewedAssessment(null)}>Close</Button></div></CardHeader><CardContent className="space-y-4"><div className="grid gap-3 md:grid-cols-5"><div><p className="text-xs text-gray-500">Frequency</p><p className="font-medium">{viewedAssessment.reportingFrequency}</p></div><div><p className="text-xs text-gray-500">Assessment Date</p><p className="font-medium">{viewedAssessment.assessmentDate}</p></div><div><p className="text-xs text-gray-500">Overall</p><p className={`font-bold ${scoreClass(viewedAssessment.overall)}`}>{viewedAssessment.overall.toFixed(1)}%</p></div><div><p className="text-xs text-gray-500">Status</p>{statusBadge(viewedAssessment.status)}</div><div><p className="text-xs text-gray-500">Reviewed By</p><p className="font-medium">{viewedAssessment.reviewedByName || 'Not reviewed'}</p></div></div>{(Object.keys(CRITERIA_DEFINITIONS) as Array<keyof AssessmentCriteria>).map((indicator) => <div key={indicator} className="rounded border p-3"><div className="flex justify-between"><p className="font-semibold capitalize">{indicator}</p><p className="font-bold">{viewedAssessment.scores[indicator]} / 100</p></div><div className="mt-2 space-y-2 text-sm">{CRITERIA_DEFINITIONS[indicator].map(([key, label]) => <div key={key} className="border-t pt-2"><div className="flex justify-between"><span>{label}</span><span className="font-medium">{viewedAssessment.criteria?.[indicator]?.[key]?.score || '-'} / 5</span></div><p className="text-xs text-gray-600">{viewedAssessment.criteria?.[indicator]?.[key]?.observation || 'No observation provided.'}</p></div>)}</div></div>)}<div><p className="text-sm font-medium">Notes and Observations</p><p className="mt-1 whitespace-pre-wrap text-sm text-gray-700">{viewedAssessment.notes || 'No notes provided.'}</p></div>{viewedAssessment.adminFeedback && <div className="rounded bg-amber-50 p-3"><p className="text-sm font-medium text-amber-900">Admin Feedback</p><p className="mt-1 text-sm text-amber-800">{viewedAssessment.adminFeedback}</p></div>}</CardContent></Card>}

      <Tabs defaultValue="history" className="space-y-6"><TabsList className="grid w-full grid-cols-4"><TabsTrigger value="history">Assessment History</TabsTrigger><TabsTrigger value="individual">Current Analysis</TabsTrigger><TabsTrigger value="comparison">MPA Comparison</TabsTrigger><TabsTrigger value="trends">Historical Trends</TabsTrigger></TabsList>
        <TabsContent value="history"><Card><CardHeader><CardTitle>{isAdmin ? 'Assessment Review Queue' : 'Assessment History'}</CardTitle><CardDescription>{filtered.length} record(s) match the filters.</CardDescription></CardHeader><CardContent><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="px-3 py-3">MPA</th><th className="px-3 py-3">Period</th><th className="px-3 py-3">Frequency</th><th className="px-3 py-3">Overall</th><th className="px-3 py-3">Indicators</th><th className="px-3 py-3">Status</th><th className="px-3 py-3">Date</th><th className="px-3 py-3">Actions</th></tr></thead><tbody>{filtered.map((assessment) => <tr key={assessment.id} className="border-b align-top"><td className="px-3 py-3 font-medium">{assessment.mpaName}</td><td className="px-3 py-3">{assessment.reportingPeriod}</td><td className="px-3 py-3">{assessment.reportingFrequency}</td><td className={`px-3 py-3 font-bold ${scoreClass(assessment.overall)}`}>{assessment.overall.toFixed(1)}%</td><td className="px-3 py-3">{assessment.scores.management} / {assessment.scores.enforcement} / {assessment.scores.community} / {assessment.scores.ecological}</td><td className="px-3 py-3">{statusBadge(assessment.status)}<Badge className="ml-1 bg-slate-100 text-slate-500">Legacy format</Badge>{assessment.adminFeedback && <p className="mt-1 max-w-[220px] text-xs text-amber-800">{assessment.adminFeedback}</p>}</td><td className="whitespace-nowrap px-3 py-3">{assessment.assessmentDate}</td><td className="px-3 py-3"><div className="flex flex-wrap gap-1"><Button size="sm" variant="ghost" onClick={() => { setViewedAssessment(assessment); setSelectedMpa(assessment.mpaId); setFrequencyFilter(assessment.reportingFrequency); }}><Eye className="mr-1 h-3 w-3" />View</Button>{isStaff && (assessment.status === 'Draft' || assessment.status === 'Returned') && <Button size="sm" variant="outline" onClick={() => editAssessment(assessment)}>Edit</Button>}{isAdmin && assessment.status === 'Submitted' && <><Button size="sm" onClick={() => reviewAssessment(assessment)}>Review</Button><Button size="sm" variant="outline" onClick={() => setReturningId(assessment.id)}>Return</Button></>}</div></td></tr>)}</tbody></table>{!filtered.length && <p className="py-10 text-center text-gray-500">No assessments match these filters.</p>}</div></CardContent></Card></TabsContent>
        <TabsContent value="individual" className="space-y-6"><div className="grid gap-6 lg:grid-cols-2"><Card><CardHeader><CardTitle>{selectedMpaData?.name || 'Selected MPA'}</CardTitle><CardDescription>Latest comparable assessment breakdown</CardDescription></CardHeader><CardContent><ResponsiveContainer width="100%" height={300}><RadarChart data={radarData}><PolarGrid /><PolarAngleAxis dataKey="category" /><PolarRadiusAxis domain={[0, 100]} /><Radar dataKey="score" stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.6} /></RadarChart></ResponsiveContainer></CardContent></Card><Card><CardHeader><CardTitle>Average Scores</CardTitle><CardDescription>Across completed assessments for this MPA</CardDescription></CardHeader><CardContent className="space-y-4">{averages ? <><div className="flex justify-between border-b pb-2"><span>Overall Average</span><strong>{averages.overall.toFixed(1)}%</strong></div>{[['Management', averages.management], ['Enforcement', averages.enforcement], ['Community', averages.community], ['Ecological', averages.ecological]].map(([label, value]) => <div key={label as string} className="flex justify-between border-b pb-2"><span>{label}</span><strong>{Number(value).toFixed(1)}%</strong></div>)}{previous && changes && <div className="rounded bg-slate-50 p-3 text-sm"><p>Previous comparable: {previous.overall.toFixed(1)}%</p><p>Change: {changes.overall > 0 ? '+' : ''}{changes.overall.toFixed(1)} points ({((changes.overall / previous.overall) * 100).toFixed(1)}%)</p></div>}</> : <p className="text-gray-500">No completed assessments for this MPA.</p>}</CardContent></Card></div></TabsContent>
        <TabsContent value="comparison"><Card><CardHeader><CardTitle>Latest MPA Comparison</CardTitle><CardDescription>Latest non-draft score for each MPA using the selected frequency.</CardDescription></CardHeader><CardContent><ResponsiveContainer width="100%" height={350}><BarChart data={comparison.map(({ mpa, record }) => ({ name: mpa.name.split(' ')[0], score: record.overall }))}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="name" /><YAxis domain={[0, 100]} /><Tooltip /><Bar dataKey="score" fill="#0ea5e9" /></BarChart></ResponsiveContainer><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="px-3 py-2">MPA</th><th className="px-3 py-2">Management</th><th className="px-3 py-2">Enforcement</th><th className="px-3 py-2">Community</th><th className="px-3 py-2">Ecological</th><th className="px-3 py-2">Overall</th></tr></thead><tbody>{comparison.map(({ mpa, record }) => <tr key={record.id} className="border-b"><td className="px-3 py-2">{mpa.name}</td><td className="px-3 py-2">{record.scores.management}</td><td className="px-3 py-2">{record.scores.enforcement}</td><td className="px-3 py-2">{record.scores.community}</td><td className="px-3 py-2">{record.scores.ecological}</td><td className="px-3 py-2 font-bold">{record.overall.toFixed(1)}</td></tr>)}</tbody></table></div></CardContent></Card></TabsContent>
        <TabsContent value="trends"><Card><CardHeader><CardTitle>Assessment Trend: {selectedMpaData?.name || 'Selected MPA'}</CardTitle><CardDescription>Only the same MPA and reporting frequency are compared.</CardDescription></CardHeader><CardContent><ResponsiveContainer width="100%" height={400}><LineChart data={trendData}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="period" /><YAxis domain={[0, 100]} /><Tooltip /><Legend /><Line type="monotone" dataKey="overall" stroke="#0ea5e9" strokeWidth={3} name="Overall" /><Line type="monotone" dataKey="management" stroke="#3b82f6" name="Management" /><Line type="monotone" dataKey="enforcement" stroke="#14b8a6" name="Enforcement" /><Line type="monotone" dataKey="community" stroke="#22c55e" name="Community" /><Line type="monotone" dataKey="ecological" stroke="#f97316" name="Ecological" /></LineChart></ResponsiveContainer></CardContent></Card></TabsContent>
      </Tabs>

      {isAdmin && <Card><CardHeader><CardTitle>Effectiveness Overview</CardTitle><CardDescription>Calculated from Reviewed records only.</CardDescription></CardHeader><CardContent><div className="grid gap-4 md:grid-cols-5"><div><p className="text-sm text-gray-600">Overall Average</p><p className="text-2xl font-bold">{officialAssessments.length ? (officialAssessments.reduce((sum, item) => sum + item.overall, 0) / officialAssessments.length).toFixed(1) : '0.0'}%</p></div><div><p className="text-sm text-gray-600">MPAs Assessed</p><p className="text-2xl font-bold">{new Set(officialAssessments.map((item) => item.mpaId)).size}</p></div><div><p className="text-sm text-gray-600">Improving</p><p className="text-2xl font-bold text-green-600">{trendCounts.improving}</p></div><div><p className="text-sm text-gray-600">Declining</p><p className="text-2xl font-bold text-red-600">{trendCounts.declining}</p></div><div><p className="text-sm text-gray-600">Stable</p><p className="text-2xl font-bold">{trendCounts.stable}</p></div></div></CardContent></Card>}

      {returningId && <Card className="border-2 border-amber-400"><CardHeader><CardTitle>Return Assessment to Staff</CardTitle><CardDescription>A reason is required so Staff can correct and resubmit it.</CardDescription></CardHeader><CardContent className="space-y-3"><Textarea value={returnReason} onChange={(event) => setReturnReason(event.target.value)} placeholder="Reason for return" rows={3} /><div className="flex gap-2"><Button onClick={returnAssessment}>Return Assessment</Button><Button variant="outline" onClick={() => { setReturningId(null); setReturnReason(''); }}>Cancel</Button></div></CardContent></Card>}
    </div>
  );
}
