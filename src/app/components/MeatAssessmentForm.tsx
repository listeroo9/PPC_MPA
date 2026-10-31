import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { getApiErrorMessage } from '../api/errors';
import { Star } from 'lucide-react';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { RadioGroup, RadioGroupItem } from './ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { Textarea } from './ui/textarea';
import type { MPA } from '../data/mockData';
import { formatArea } from '../lib/formatArea';
import {
  countAnsweredMeatItems,
  createEmptyMeatAnswers,
  evaluateMeatAssessment,
  getMeatSubmissionValidation,
  MEAT_LEVELS,
  type MeatAssessment,
  type MeatItemAnswer,
  type MeatItemDefinition,
  type MeatScoringResult,
} from '../lib/meatAssessment';

const today = () => new Date().toISOString().slice(0, 10);

const mpaTypeLabel = (type: MPA['type']) => type.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

interface MeatAssessmentFormProps {
  initial: MeatAssessment | null;
  mpas: MPA[];
  readOnly?: boolean;
  userId: string;
  userName: string;
  onSave: (
    assessment: MeatAssessment,
    submit: boolean,
    onDraftCreated: (assessment: MeatAssessment) => void,
  ) => Promise<void>;
  onCancel: () => void;
  catalog: MeatItemDefinition[];
}

function MeatItemCard({
  item,
  answer,
  readOnly,
  onAnswer,
}: {
  item: MeatItemDefinition;
  answer: MeatItemAnswer;
  readOnly: boolean;
  onAnswer: (itemId: string, answer: MeatItemAnswer) => void;
}) {
  const options = [0, item.allowablePoints];
  return (
    <div className={`space-y-3 rounded-lg border p-4 ${item.threshold ? 'border-amber-500/70 bg-amber-950/20' : 'border-slate-700 bg-slate-900'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-100">
            <span className="font-mono text-slate-400">{item.id}</span> — {item.criterion}
          </p>
          {item.threshold && (
            <Badge className="mt-1.5 border border-amber-500/70 bg-amber-950 text-amber-200 hover:bg-amber-900">
              <Star className="mr-1 h-3 w-3 fill-amber-400 text-amber-400" aria-hidden />
              ★ Threshold Requirement
            </Badge>
          )}
        </div>
        <span className="shrink-0 rounded-full border border-slate-600 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200">
          Allowable: 0 or {item.allowablePoints} pt{item.allowablePoints === 1 ? '' : 's'}
        </span>
      </div>

      <div className="space-y-1 text-xs leading-5 text-slate-300">
        <p><span className="font-semibold text-slate-200">Guide question:</span> {item.guideQuestion}</p>
        <p><span className="font-semibold text-slate-200">Example means of verification:</span> {item.verification}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">Actual Points</span>
        <RadioGroup
          value={answer.points === null ? '' : String(answer.points)}
          onValueChange={(value) => onAnswer(item.id, { ...answer, points: Number(value) as 0 | 1 | 3 })}
          className="flex items-center gap-2"
          disabled={readOnly}
        >
          {options.map((value) => (
            <label
              key={value}
              htmlFor={`${item.id}-${value}`}
              className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-sky-400 ${answer.points === value ? 'border-sky-400 bg-sky-900 text-sky-100' : 'border-slate-600 bg-slate-800 text-slate-100 hover:border-slate-400 hover:bg-slate-700'} ${readOnly ? 'cursor-not-allowed opacity-70' : ''}`}
            >
              <RadioGroupItem value={String(value)} id={`${item.id}-${value}`} disabled={readOnly} className="border-slate-400 text-sky-300 focus-visible:ring-sky-400 data-[state=checked]:border-sky-400" />
              {value}
            </label>
          ))}
        </RadioGroup>
        {!readOnly && answer.points !== null && (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-slate-300 hover:bg-slate-700 hover:text-white" onClick={() => onAnswer(item.id, { ...answer, points: null })}>
            Clear
          </Button>
        )}
        {readOnly && <span className="text-xs text-slate-400">{answer.points === null ? 'Not answered' : `${answer.points} / ${item.allowablePoints}`}</span>}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${item.id}-remarks`} className="text-xs font-semibold text-slate-200">Remarks / Means of Verification</Label>
        <Textarea
          id={`${item.id}-remarks`}
          value={answer.remarks}
          onChange={(event) => onAnswer(item.id, { ...answer, remarks: event.target.value })}
          placeholder="Evidence references, remarks, or verification notes..."
          rows={2}
          disabled={readOnly}
          className="min-h-20 border-slate-600 bg-slate-950 text-sm text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400"
        />
      </div>
    </div>
  );
}

export function MeatAssessmentForm({ initial, mpas, readOnly = false, userId, userName, onSave, onCancel, catalog }: MeatAssessmentFormProps) {
  const [assessmentId, setAssessmentId] = useState(initial?.id || '');
  const [mpaId, setMpaId] = useState(initial?.mpaId || mpas[0]?.id || '');
  const [assessmentDate, setAssessmentDate] = useState(initial?.assessmentDate || today());
  const [evaluatorName, setEvaluatorName] = useState(initial?.evaluatorName || userName);
  const [evaluatorOrganization, setEvaluatorOrganization] = useState(initial?.evaluatorOrganization || '');
  const [evaluatorRole, setEvaluatorRole] = useState(initial?.evaluatorRole || 'Staff');
  const [remarks, setRemarks] = useState(initial?.remarks || '');
  const [answers, setAnswers] = useState<Record<string, MeatItemAnswer>>(() => initial?.answers ? { ...createEmptyMeatAnswers(catalog), ...initial.answers } : createEmptyMeatAnswers(catalog));
  const [reviewResult, setReviewResult] = useState<MeatScoringResult | null>(null);
  const [submissionIssues, setSubmissionIssues] = useState<{ message: string; missingItems: string[]; invalidItemIds: string[] } | null>(null);

  const selectedMpa = useMemo(() => mpas.find((mpa) => mpa.id === mpaId), [mpas, mpaId]);
  const progress = useMemo(() => countAnsweredMeatItems({ answers }, catalog), [answers, catalog]);
  const totalAvailablePoints = useMemo(() => catalog.reduce((sum, item) => sum + item.allowablePoints, 0), [catalog]);
  const maxPointsForLevel = (level: number) => catalog
    .filter((item) => item.level === level)
    .reduce((sum, item) => sum + item.allowablePoints, 0);
  const levelProgress = useMemo(
    () => MEAT_LEVELS.map((level) => {
      const items = catalog.filter((item) => item.level === level.level);
      return { level: level.level, answered: items.filter((item) => answers[item.id]?.points !== null && answers[item.id]?.points !== undefined).length, total: items.length };
    }),
    [answers, catalog],
  );

  const setAnswer = (itemId: string, answer: MeatItemAnswer) => setAnswers((current) => ({ ...current, [itemId]: answer }));

  const save = async (submit: boolean, confirmed = false) => {
    if (!submit && (!mpaId || !assessmentDate)) {
      toast.error('Select an MPA and evaluation date before saving.');
      return;
    }
    const establishmentDate = selectedMpa?.dateEstablished || '';
    if (submit) {
      const validation = getMeatSubmissionValidation(answers, assessmentDate, establishmentDate, mpaId, catalog);
      if (!validation.valid) {
        const message = validation.missingItems.length
          ? `Submission blocked: ${validation.missingItems.length} MEAT item${validation.missingItems.length === 1 ? '' : 's'} are unanswered.`
          : validation.invalidItemIds.length
            ? `Submission blocked: ${validation.invalidItemIds.length} invalid MEAT point value${validation.invalidItemIds.length === 1 ? '' : 's'}.`
            : validation.message;
        setSubmissionIssues({ message, missingItems: validation.missingItems, invalidItemIds: validation.invalidItemIds });
        toast.error(message);
        setReviewResult(null);
        return;
      }
      setSubmissionIssues(null);
      const result = evaluateMeatAssessment(answers, assessmentDate, establishmentDate, catalog);
      if (!confirmed) {
        setReviewResult(result);
        return;
      }
    }
    const now = new Date().toISOString();
    const record: MeatAssessment = {
      id: assessmentId,
      schema: 'mpa-meat-2011',
      mpaId,
      mpaName: selectedMpa?.name || initial?.mpaName || 'Unknown MPA',
      assessmentDate,
      evaluatorName: evaluatorName.trim(),
      evaluatorOrganization: evaluatorOrganization.trim(),
      evaluatorRole: evaluatorRole.trim(),
      remarks: remarks.trim(),
      answers,
      status: submit ? 'Submitted' : initial?.status === 'Returned' ? 'Returned' : 'Draft',
      submittedBy: initial?.submittedBy || userId,
      submittedByName: initial?.submittedByName || userName,
      createdAt: initial?.createdAt || now,
      updatedAt: now,
      adminFeedback: initial?.adminFeedback,
      reviewedBy: initial?.reviewedBy,
      reviewedAt: initial?.reviewedAt,
      returnedBy: initial?.returnedBy,
      returnedAt: initial?.returnedAt,
    };
    try {
      await onSave(record, submit, (created) => setAssessmentId(created.id));
      setReviewResult(null);
    } catch (error) {
      toast.error(`Unable to save the MEAT assessment: ${getApiErrorMessage(error)}`);
    }
  };

  return (
    <>
      <DialogHeader className="shrink-0 border-b border-slate-300 bg-slate-100 px-5 py-4 pr-14 text-left sm:px-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <DialogTitle className="text-xl font-semibold text-slate-100">{initial ? 'Continue MPA MEAT Assessment' : 'New MPA MEAT Assessment'}</DialogTitle>
            <DialogDescription className="mt-1 max-w-2xl text-sm text-slate-300">
              MPA Management Effectiveness Assessment Tool (MPA MEAT, 2011) — 48 official assessment items across four management levels.
            </DialogDescription>
          </div>
          <Badge className="shrink-0 border border-sky-500/50 bg-sky-950 px-3 py-1 text-sky-100 hover:bg-sky-950">{progress.answered} / {progress.total} items answered</Badge>
        </div>
        {initial?.adminFeedback && (
          <div className="mt-3 rounded-lg border border-amber-500/60 bg-amber-950/60 p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-amber-200">Returned for Revision · Admin Feedback</p>
            <p className="mt-1 text-sm leading-6 text-amber-100">{initial.adminFeedback}</p>
          </div>
        )}
      </DialogHeader>

      {submissionIssues && (
        <div className="mx-4 mt-4 shrink-0 rounded-lg border border-red-800 bg-red-950/70 p-3 text-sm text-red-100 sm:mx-6">
          <p className="font-semibold">{submissionIssues.message}</p>
          {submissionIssues.missingItems.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-xs font-semibold">Show unanswered item IDs</summary><p className="mt-2 break-words text-xs leading-5">{submissionIssues.missingItems.join(', ')}</p></details>}
          {submissionIssues.invalidItemIds.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-xs font-semibold">Show invalid item IDs</summary><p className="mt-2 break-words text-xs leading-5">{submissionIssues.invalidItemIds.join(', ')}</p></details>}
        </div>
      )}

      <div className="manual-mpa-modal manual-mpa-dark min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <Tabs defaultValue="info" className="space-y-5">
          <TabsList className="flex h-auto w-full min-w-0 flex-nowrap justify-start gap-1 overflow-x-auto rounded-md border border-slate-700 bg-slate-900 p-1 text-slate-300 whitespace-nowrap">
            <TabsTrigger value="info" className="min-w-[11rem] shrink-0 rounded-sm text-slate-300 hover:bg-slate-800 hover:text-white data-[state=active]:border-slate-600 data-[state=active]:bg-sky-800 data-[state=active]:text-white data-[state=active]:shadow-sm focus-visible:ring-sky-400 whitespace-nowrap">Assessment Information</TabsTrigger>
            {MEAT_LEVELS.map((level) => {
              const progressForLevel = levelProgress.find((entry) => entry.level === level.level);
              return (
                <TabsTrigger key={level.level} value={`level-${level.level}`} className="min-w-[7rem] shrink-0 rounded-sm text-slate-300 hover:bg-slate-800 hover:text-white data-[state=active]:border-slate-600 data-[state=active]:bg-sky-800 data-[state=active]:text-white data-[state=active]:shadow-sm focus-visible:ring-sky-400 whitespace-nowrap">
                  Level {level.level}
                  <span className="ml-1 text-[10px] text-slate-300">{progressForLevel?.answered}/{progressForLevel?.total}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>

          <TabsContent value="info" className="space-y-4">
            <section className="rounded-md border border-slate-700 bg-slate-900 p-4 shadow-sm sm:p-5">
              <h3 className="border-b border-slate-700 pb-3 text-sm font-semibold uppercase tracking-wide text-slate-100">MPA / Assessment Information</h3>
              <p className="mt-2 text-sm text-slate-300">Existing MPA record data is reused automatically. Confirm the evaluation context before answering the MEAT items.</p>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label className="text-slate-200">MPA</Label>
                  <Select value={mpaId} onValueChange={setMpaId} disabled={readOnly}>
                    <SelectTrigger className="h-10 border-slate-600 bg-slate-950 text-slate-100 hover:bg-slate-800 focus-visible:border-sky-400 focus-visible:ring-sky-400/40"><SelectValue placeholder="Select MPA" /></SelectTrigger>
                    <SelectContent className="manual-mpa-select-content">{mpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meat-date" className="text-slate-200">Evaluation Date</Label>
                  <Input id="meat-date" type="date" value={assessmentDate} onChange={(event) => setAssessmentDate(event.target.value)} disabled={readOnly} className="h-10 border-slate-600 bg-slate-950 text-slate-100 [color-scheme:dark] hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" />
                </div>
              </div>

              <div className="mt-4 grid gap-3 rounded-md border border-slate-700 bg-slate-800/80 p-4 sm:grid-cols-2 lg:grid-cols-3">
                <div><p className="text-xs text-slate-400">MPA Name</p><p className="mt-0.5 text-sm font-medium text-slate-100">{selectedMpa?.name || 'Not selected'}</p></div>
                <div><p className="text-xs text-slate-400">Location</p><p className="mt-0.5 text-sm font-medium text-slate-100">{selectedMpa?.barangay ? `${selectedMpa.barangay}, Puerto Princesa City` : 'Not available'}</p></div>
                <div><p className="text-xs text-slate-400">MPA Type</p><p className="mt-0.5 text-sm font-medium text-slate-100">{selectedMpa ? mpaTypeLabel(selectedMpa.type) : 'Not available'}</p></div>
                <div><p className="text-xs text-slate-400">Size</p><p className="mt-0.5 text-sm font-medium text-slate-100">{selectedMpa && Number.isFinite(selectedMpa.area) ? `${formatArea(selectedMpa.area)} hectares` : 'Not available'}</p></div>
                <div><p className="text-xs text-slate-400">Year Established</p><p className="mt-0.5 text-sm font-medium text-slate-100">{selectedMpa?.dateEstablished ? selectedMpa.dateEstablished.slice(0, 4) : 'Not available'}</p></div>
                <div><p className="text-xs text-slate-400">Legislation / Ordinance</p><p className="mt-0.5 text-sm font-medium text-slate-100">{selectedMpa?.ordinanceNumber || 'Not linked'}</p></div>
              </div>

              <div className="mt-4 grid gap-4 md:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="meat-evaluator" className="text-slate-200">Evaluator Name</Label>
                  <Input id="meat-evaluator" value={evaluatorName} onChange={(event) => setEvaluatorName(event.target.value)} disabled={readOnly} placeholder="Name of evaluator" className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meat-organization" className="text-slate-200">Organization</Label>
                  <Input id="meat-organization" value={evaluatorOrganization} onChange={(event) => setEvaluatorOrganization(event.target.value)} disabled={readOnly} placeholder="e.g., City Agriculture Office" className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meat-role" className="text-slate-200">Role</Label>
                  <Input id="meat-role" value={evaluatorRole} onChange={(event) => setEvaluatorRole(event.target.value)} disabled={readOnly} placeholder="e.g., Field Staff" className="h-10 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" />
                </div>
              </div>

              <div className="mt-4 space-y-2">
                <Label htmlFor="meat-remarks" className="text-slate-200">Assessment Remarks</Label>
                <Textarea id="meat-remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} disabled={readOnly} rows={3} placeholder="Overall context, scope of the evaluation, participants, and general remarks..." className="min-h-24 border-slate-600 bg-slate-950 text-slate-100 placeholder:text-slate-400 hover:border-slate-500 focus-visible:border-sky-400 focus-visible:ring-sky-400/40 disabled:border-slate-700 disabled:bg-slate-900 disabled:text-slate-400" />
              </div>
            </section>
          </TabsContent>

          {MEAT_LEVELS.map((level) => {
            const levelItems = catalog.filter((item) => item.level === level.level);
            const sections = Array.from(new Map(levelItems.map((item) => [item.section, item.sectionTitle])).entries());
            return (
              <TabsContent key={level.level} value={`level-${level.level}`} className="space-y-5">
                <div className="rounded-md border border-slate-700 bg-slate-900 p-4">
                  <p className="text-sm font-semibold text-slate-100">{level.name}</p>
                  <p className="mt-1 text-xs text-slate-300">{levelItems.length} items · Maximum available points: {levelItems.reduce((sum, item) => sum + item.allowablePoints, 0)}</p>
                </div>
                {sections.map(([sectionNumber, sectionTitle]) => (
                  <div key={sectionNumber} className="space-y-3">
                    <div className="border-b border-slate-700 pb-1.5">
                      <p className="text-sm font-semibold text-slate-200">{sectionNumber} — {sectionTitle}</p>
                    </div>
                    {levelItems.filter((item) => item.section === sectionNumber).map((item) => (
                      <MeatItemCard
                        key={item.id}
                        item={item}
                        answer={answers[item.id] || { points: null, remarks: '' }}
                        readOnly={readOnly}
                        onAnswer={setAnswer}
                      />
                    ))}
                  </div>
                ))}
              </TabsContent>
            );
          })}
        </Tabs>
      </div>

      {reviewResult && (
        <div className="mx-4 mb-4 space-y-4 rounded-md border border-sky-700 bg-slate-900 p-4 sm:mx-6">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Review before submission</h3>
            <p className="mt-1 text-xs text-slate-300">Confirm the calculated MEAT result before submitting this assessment for Admin review.</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {[
              ['Level 1', `${reviewResult.level1Score} / ${maxPointsForLevel(1)}`],
              ['Level 2', `${reviewResult.level2Score} / ${maxPointsForLevel(2)}`],
              ['Level 3', `${reviewResult.level3Score} / ${maxPointsForLevel(3)}`],
              ['Level 4', `${reviewResult.level4Score} / ${maxPointsForLevel(4)}`],
              ['Total Cumulative Score', `${reviewResult.totalCumulativeScore} / ${totalAvailablePoints}`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-md border border-slate-700 bg-slate-800 px-3 py-2">
                <p className="text-[11px] text-slate-400">{label}</p>
                <p className="text-sm font-bold text-slate-100">{value}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-md border border-slate-700 bg-slate-800 px-3 py-2"><p className="text-[11px] text-slate-400">Overall Rating</p><p className="text-sm font-semibold text-slate-100">{reviewResult.overallRating}</p></div>
            <div className="rounded-md border border-slate-700 bg-slate-800 px-3 py-2"><p className="text-[11px] text-slate-400">Management Level Achieved</p><p className="text-sm font-semibold text-slate-100">{reviewResult.managementLevelAchieved}</p></div>
            <div className="rounded-md border border-slate-700 bg-slate-800 px-3 py-2"><p className="text-[11px] text-slate-400">Age Eligibility</p><p className="text-sm font-semibold text-slate-100">{reviewResult.ageEligibility.years} completed year(s)</p></div>
            <div className="rounded-md border border-slate-700 bg-slate-800 px-3 py-2"><p className="text-[11px] text-slate-400">Threshold Status</p><p className="text-sm font-semibold text-slate-100">{([1, 2, 3, 4] as const).map((level) => `L${level}: ${reviewResult.thresholdStatus[String(level) as '1' | '2' | '3' | '4'].satisfied ? 'Pass' : 'Not met'}`).join(' · ')}</p></div>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setReviewResult(null)}>Back to assessment</Button>
            <Button onClick={() => save(true, true)}>Confirm and Submit</Button>
          </div>
        </div>
      )}

      <div className="sticky bottom-0 flex shrink-0 flex-col-reverse gap-2 border-t border-slate-700 bg-slate-950/95 px-4 py-4 backdrop-blur sm:flex-row sm:justify-end sm:px-6">
        {readOnly ? (
          <Button variant="ghost" className="text-slate-200 hover:bg-slate-800 hover:text-white" onClick={onCancel}>Close</Button>
        ) : (
          <>
            <Button variant="ghost" className="text-slate-200 hover:bg-slate-800 hover:text-white" onClick={onCancel}>Cancel</Button>
            <Button variant="outline" className="border-slate-600 bg-slate-900 text-slate-100 hover:bg-slate-800 hover:text-white" onClick={() => save(false)}>Save Draft</Button>
            <Button className="bg-sky-700 text-white hover:bg-sky-600 focus-visible:ring-sky-400" onClick={() => save(true)}>Submit Assessment</Button>
          </>
        )}
      </div>
    </>
  );
}
