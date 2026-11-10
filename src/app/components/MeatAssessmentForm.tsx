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
    <div className={`space-y-3 rounded-lg border p-4 ${item.threshold ? 'border-warning-line bg-warning-bg' : 'border-line-strong bg-surface'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-fg">
            <span className="font-mono text-fg-muted">{item.id}</span> — {item.criterion}
          </p>
          {item.threshold && (
            <Badge className="mt-1.5 border border-warning-line bg-warning-bg text-warning hover:bg-warning-bg">
              <Star className="mr-1 h-3 w-3 fill-current text-warning" aria-hidden />
              ★ Threshold Requirement
            </Badge>
          )}
        </div>
        <span className="shrink-0 rounded-full border border-line-strong bg-surface px-2.5 py-1 text-xs font-semibold text-fg-secondary">
          Allowable: 0 or {item.allowablePoints} pt{item.allowablePoints === 1 ? '' : 's'}
        </span>
      </div>

      <div className="space-y-1 text-xs leading-5 text-fg-secondary">
        <p><span className="font-semibold text-fg-secondary">Guide question:</span> {item.guideQuestion}</p>
        <p><span className="font-semibold text-fg-secondary">Example means of verification:</span> {item.verification}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs font-semibold uppercase tracking-wide text-fg-secondary">Actual Points</span>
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
              className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-info-line ${answer.points === value ? 'border-info-line bg-info-bg text-info' : 'border-line-strong bg-surface text-fg hover:border-line-strong hover:bg-surface'} ${readOnly ? 'cursor-not-allowed opacity-70' : ''}`}
            >
              <RadioGroupItem value={String(value)} id={`${item.id}-${value}`} disabled={readOnly} className="border-line-strong text-info focus-visible:ring-info-line data-[state=checked]:border-info-line" />
              {value}
            </label>
          ))}
        </RadioGroup>
        {!readOnly && answer.points !== null && (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-fg-secondary hover:bg-surface hover:text-fg" onClick={() => onAnswer(item.id, { ...answer, points: null })}>
            Clear
          </Button>
        )}
        {readOnly && <span className="text-xs text-fg-muted">{answer.points === null ? 'Not answered' : `${answer.points} / ${item.allowablePoints}`}</span>}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${item.id}-remarks`} className="text-xs font-semibold text-fg-secondary">Remarks / Means of Verification</Label>
        <Textarea
          id={`${item.id}-remarks`}
          value={answer.remarks}
          onChange={(event) => onAnswer(item.id, { ...answer, remarks: event.target.value })}
          placeholder="Evidence references, remarks, or verification notes..."
          rows={2}
          disabled={readOnly}
          className="min-h-20 border-line-strong bg-surface text-sm text-fg placeholder:text-fg-muted hover:border-line-strong focus-visible:border-info-line focus-visible:ring-info-line disabled:border-line-strong disabled:bg-surface disabled:text-fg-muted"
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
      <DialogHeader className="shrink-0 border-b border-line bg-surface-raised px-5 py-4 pr-14 text-left sm:px-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <DialogTitle className="text-xl font-semibold text-fg">{initial ? 'Continue MPA MEAT Assessment' : 'New MPA MEAT Assessment'}</DialogTitle>
            <DialogDescription className="mt-1 max-w-2xl text-sm text-fg-secondary">
              MPA Management Effectiveness Assessment Tool (MPA MEAT, 2011) — 48 official assessment items across four management levels.
            </DialogDescription>
          </div>
          <Badge className="shrink-0 border border-info-line bg-info-bg px-3 py-1 text-info hover:bg-info-bg">{progress.answered} / {progress.total} items answered</Badge>
        </div>
        {initial?.adminFeedback && (
          <div className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3">
            <p className="text-xs font-bold uppercase tracking-wide text-warning">Returned for Revision · Admin Feedback</p>
            <p className="mt-1 text-sm leading-6 text-warning">{initial.adminFeedback}</p>
          </div>
        )}
      </DialogHeader>

      {submissionIssues && (
        <div className="mx-4 mt-4 shrink-0 rounded-lg border border-danger-line bg-danger-bg p-3 text-sm text-danger sm:mx-6">
          <p className="font-semibold">{submissionIssues.message}</p>
          {submissionIssues.missingItems.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-xs font-semibold">Show unanswered item IDs</summary><p className="mt-2 break-words text-xs leading-5">{submissionIssues.missingItems.join(', ')}</p></details>}
          {submissionIssues.invalidItemIds.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-xs font-semibold">Show invalid item IDs</summary><p className="mt-2 break-words text-xs leading-5">{submissionIssues.invalidItemIds.join(', ')}</p></details>}
        </div>
      )}

      <div className="manual-mpa-modal manual-mpa-dark min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
        <Tabs defaultValue="info" className="space-y-5">
          <TabsList className="flex h-auto w-full min-w-0 flex-nowrap justify-start gap-1 overflow-x-auto rounded-md border border-line-strong bg-surface p-1 text-fg-secondary whitespace-nowrap">
            <TabsTrigger value="info" className="min-w-[11rem] shrink-0 rounded-sm text-fg-secondary hover:bg-surface hover:text-fg data-[state=active]:border-line-strong data-[state=active]:bg-info-bg data-[state=active]:text-fg data-[state=active]:shadow-sm focus-visible:ring-info-line whitespace-nowrap">Assessment Information</TabsTrigger>
            {MEAT_LEVELS.map((level) => {
              const progressForLevel = levelProgress.find((entry) => entry.level === level.level);
              return (
                <TabsTrigger key={level.level} value={`level-${level.level}`} className="min-w-[7rem] shrink-0 rounded-sm text-fg-secondary hover:bg-surface hover:text-fg data-[state=active]:border-line-strong data-[state=active]:bg-info-bg data-[state=active]:text-fg data-[state=active]:shadow-sm focus-visible:ring-info-line whitespace-nowrap">
                  Level {level.level}
                  <span className="ml-1 text-[10px] text-fg-secondary">{progressForLevel?.answered}/{progressForLevel?.total}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>

          <TabsContent value="info" className="space-y-4">
            <section className="rounded-md border border-line-strong bg-surface p-4 shadow-sm sm:p-5">
              <h3 className="border-b border-line-strong pb-3 text-sm font-semibold uppercase tracking-wide text-fg">MPA / Assessment Information</h3>
              <p className="mt-2 text-sm text-fg-secondary">Existing MPA record data is reused automatically. Confirm the evaluation context before answering the MEAT items.</p>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label className="text-fg-secondary">MPA</Label>
                  <Select value={mpaId} onValueChange={setMpaId} disabled={readOnly}>
                    <SelectTrigger aria-label="MPA" className="h-10 border-line-strong bg-surface text-fg hover:bg-surface focus-visible:border-info-line focus-visible:ring-info-line"><SelectValue placeholder="Select MPA" /></SelectTrigger>
                    <SelectContent className="manual-mpa-select-content">{mpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meat-date" className="text-fg-secondary">Evaluation Date</Label>
                  <Input id="meat-date" type="date" value={assessmentDate} onChange={(event) => setAssessmentDate(event.target.value)} disabled={readOnly} className="h-10 border-line-strong bg-surface text-fg [color-scheme:dark] hover:border-line-strong focus-visible:border-info-line focus-visible:ring-info-line disabled:border-line-strong disabled:bg-surface disabled:text-fg-muted" />
                </div>
              </div>

              <div className="mt-4 grid gap-3 rounded-md border border-line-strong bg-surface p-4 sm:grid-cols-2 lg:grid-cols-3">
                <div><p className="text-xs text-fg-muted">MPA Name</p><p className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.name || 'Not selected'}</p></div>
                <div><p className="text-xs text-fg-muted">Location</p><p className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.barangay ? `${selectedMpa.barangay}, Puerto Princesa City` : 'Not available'}</p></div>
                <div><p className="text-xs text-fg-muted">MPA Type</p><p className="mt-0.5 text-sm font-medium text-fg">{selectedMpa ? mpaTypeLabel(selectedMpa.type) : 'Not available'}</p></div>
                <div><p className="text-xs text-fg-muted">Size</p><p className="mt-0.5 text-sm font-medium text-fg">{selectedMpa && Number.isFinite(selectedMpa.area) ? `${formatArea(selectedMpa.area)} hectares` : 'Not available'}</p></div>
                <div><p className="text-xs text-fg-muted">Year Established</p><p className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.dateEstablished ? selectedMpa.dateEstablished.slice(0, 4) : 'Not available'}</p></div>
                <div><p className="text-xs text-fg-muted">Legislation / Ordinance</p><p className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.ordinanceNumber || 'Not linked'}</p></div>
              </div>

              <div className="mt-4 grid gap-4 md:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="meat-evaluator" className="text-fg-secondary">Evaluator Name</Label>
                  <Input id="meat-evaluator" value={evaluatorName} onChange={(event) => setEvaluatorName(event.target.value)} disabled={readOnly} placeholder="Name of evaluator" className="h-10 border-line-strong bg-surface text-fg placeholder:text-fg-muted hover:border-line-strong focus-visible:border-info-line focus-visible:ring-info-line disabled:border-line-strong disabled:bg-surface disabled:text-fg-muted" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meat-organization" className="text-fg-secondary">Organization</Label>
                  <Input id="meat-organization" value={evaluatorOrganization} onChange={(event) => setEvaluatorOrganization(event.target.value)} disabled={readOnly} placeholder="e.g., City Agriculture Office" className="h-10 border-line-strong bg-surface text-fg placeholder:text-fg-muted hover:border-line-strong focus-visible:border-info-line focus-visible:ring-info-line disabled:border-line-strong disabled:bg-surface disabled:text-fg-muted" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="meat-role" className="text-fg-secondary">Role</Label>
                  <Input id="meat-role" value={evaluatorRole} onChange={(event) => setEvaluatorRole(event.target.value)} disabled={readOnly} placeholder="e.g., Field Staff" className="h-10 border-line-strong bg-surface text-fg placeholder:text-fg-muted hover:border-line-strong focus-visible:border-info-line focus-visible:ring-info-line disabled:border-line-strong disabled:bg-surface disabled:text-fg-muted" />
                </div>
              </div>

              <div className="mt-4 space-y-2">
                <Label htmlFor="meat-remarks" className="text-fg-secondary">Assessment Remarks</Label>
                <Textarea id="meat-remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} disabled={readOnly} rows={3} placeholder="Overall context, scope of the evaluation, participants, and general remarks..." className="min-h-24 border-line-strong bg-surface text-fg placeholder:text-fg-muted hover:border-line-strong focus-visible:border-info-line focus-visible:ring-info-line disabled:border-line-strong disabled:bg-surface disabled:text-fg-muted" />
              </div>
            </section>
          </TabsContent>

          {MEAT_LEVELS.map((level) => {
            const levelItems = catalog.filter((item) => item.level === level.level);
            const sections = Array.from(new Map(levelItems.map((item) => [item.section, item.sectionTitle])).entries());
            return (
              <TabsContent key={level.level} value={`level-${level.level}`} className="space-y-5">
                <div className="rounded-md border border-line-strong bg-surface p-4">
                  <p className="text-sm font-semibold text-fg">{level.name}</p>
                  <p className="mt-1 text-xs text-fg-secondary">{levelItems.length} items · Maximum available points: {levelItems.reduce((sum, item) => sum + item.allowablePoints, 0)}</p>
                </div>
                {sections.map(([sectionNumber, sectionTitle]) => (
                  <div key={sectionNumber} className="space-y-3">
                    <div className="border-b border-line-strong pb-1.5">
                      <p className="text-sm font-semibold text-fg-secondary">{sectionNumber} — {sectionTitle}</p>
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
        <div className="mx-4 mb-4 space-y-4 rounded-md border border-info-line bg-surface p-4 sm:mx-6">
          <div>
            <h3 className="text-sm font-semibold text-fg">Review before submission</h3>
            <p className="mt-1 text-xs text-fg-secondary">Confirm the calculated MEAT result before submitting this assessment for Admin review.</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {[
              ['Level 1', `${reviewResult.level1Score} / ${maxPointsForLevel(1)}`],
              ['Level 2', `${reviewResult.level2Score} / ${maxPointsForLevel(2)}`],
              ['Level 3', `${reviewResult.level3Score} / ${maxPointsForLevel(3)}`],
              ['Level 4', `${reviewResult.level4Score} / ${maxPointsForLevel(4)}`],
              ['Total Cumulative Score', `${reviewResult.totalCumulativeScore} / ${totalAvailablePoints}`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-md border border-line-strong bg-surface px-3 py-2">
                <p className="text-[11px] text-fg-muted">{label}</p>
                <p className="text-sm font-bold text-fg">{value}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-md border border-line-strong bg-surface px-3 py-2"><p className="text-[11px] text-fg-muted">Overall Rating</p><p className="text-sm font-semibold text-fg">{reviewResult.overallRating}</p></div>
            <div className="rounded-md border border-line-strong bg-surface px-3 py-2"><p className="text-[11px] text-fg-muted">Management Level Achieved</p><p className="text-sm font-semibold text-fg">{reviewResult.managementLevelAchieved}</p></div>
            <div className="rounded-md border border-line-strong bg-surface px-3 py-2"><p className="text-[11px] text-fg-muted">Age Eligibility</p><p className="text-sm font-semibold text-fg">{reviewResult.ageEligibility.years} completed year(s)</p></div>
            <div className="rounded-md border border-line-strong bg-surface px-3 py-2"><p className="text-[11px] text-fg-muted">Threshold Status</p><p className="text-sm font-semibold text-fg">{([1, 2, 3, 4] as const).map((level) => `L${level}: ${reviewResult.thresholdStatus[String(level) as '1' | '2' | '3' | '4'].satisfied ? 'Pass' : 'Not met'}`).join(' · ')}</p></div>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setReviewResult(null)}>Back to assessment</Button>
            <Button onClick={() => save(true, true)}>Confirm and Submit</Button>
          </div>
        </div>
      )}

      <div className="sticky bottom-0 flex shrink-0 flex-col-reverse gap-2 border-t border-line-strong bg-surface px-4 py-4 backdrop-blur sm:flex-row sm:justify-end sm:px-6">
        {readOnly ? (
          <Button variant="ghost" className="text-fg-secondary hover:bg-surface hover:text-fg" onClick={onCancel}>Close</Button>
        ) : (
          <>
            <Button variant="ghost" className="text-fg-secondary hover:bg-surface hover:text-fg" onClick={onCancel}>Cancel</Button>
            <Button variant="outline" className="border-line-strong bg-surface text-fg hover:bg-surface hover:text-fg" onClick={() => save(false)}>Save Draft</Button>
            <Button className="bg-brand text-brand-fg hover:bg-brand/90 focus-visible:ring-info-line" onClick={() => save(true)}>Submit Assessment</Button>
          </>
        )}
      </div>
    </>
  );
}
