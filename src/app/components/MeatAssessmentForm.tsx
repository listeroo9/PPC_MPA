import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { getApiErrorMessage } from '../api/errors';
import { Star } from 'lucide-react';
import { Button } from './ui/button';
import { DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Field } from './ds/Field';
import { InlineAlert } from './ds/InlineAlert';
import { StatusBadge } from './ds/StatusBadge';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { RadioGroup, RadioGroupItem } from './ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { SegmentedTabs, type SegmentedTabItem } from './ds/SegmentedTabs';
import { PagedRegion } from './ds/PagedRegion';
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

/** The stages in order: moving to a higher one slides the content in from the right, to a lower one from the left. */
const STAGE_ORDER = ['info', 'level-1', 'level-2', 'level-3', 'level-4'];

/** The next stage mounts only after the previous one has finished leaving: wait for the control instead of assuming it already exists. */
function focusWhenMounted(find: () => HTMLElement | null, centre: boolean) {
  let frames = 0;
  const tick = () => {
    const target = find();
    if (target && !target.closest('[inert]')) {
      if (centre) target.scrollIntoView({ block: 'center' });
      target.focus();
    } else if (frames++ < 90) window.requestAnimationFrame(tick);
  };
  window.requestAnimationFrame(tick);
}

/** Back to the top of the scrolling region that holds the stage (the assessment content only; never the page behind the dialog). */
function resetScroll(element: HTMLElement | null) {
  for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) { node.scrollTo({ top: 0 }); return; }
  }
}

const mpaTypeLabel = (type: MPA['type']) => type.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

interface MeatAssessmentFormProps {
  initial: MeatAssessment | null;
  mpas: MPA[];
  readOnly?: boolean;
  /** Rendered inside a host that already supplies the dialog header and footer (the read-only details tab). */
  embedded?: boolean;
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
  problem,
  onAnswer,
}: {
  item: MeatItemDefinition;
  answer: MeatItemAnswer;
  readOnly: boolean;
  /** Set after a blocked submission while the item is still unanswered / invalid. */
  problem?: 'missing' | 'invalid';
  onAnswer: (itemId: string, answer: MeatItemAnswer) => void;
}) {
  const options = [0, item.allowablePoints];
  const titleId = `${item.id}-title`;
  const errorId = `${item.id}-error`;
  const answerText = answer.points === null ? 'Not answered' : `${answer.points} of ${item.allowablePoints} pt${item.allowablePoints === 1 ? '' : 's'}`;
  return (
    <div
      id={`meat-item-${item.id}`}
      role="group"
      aria-labelledby={titleId}
      className={`space-y-3 border-b border-line py-4 last:border-b-0 ${item.threshold ? 'border-l-2 border-l-warning-line bg-warning-bg/40 pl-3 sm:pl-4' : ''}`}
    >
      <div className="space-y-2">
        <p id={titleId} className="text-sm font-semibold text-fg">
          <span className="font-mono text-fg-secondary">{item.id}</span> — {item.criterion}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {item.threshold && (
            <span className="inline-flex items-center gap-1 rounded-full border border-warning-line bg-warning-bg px-2.5 py-0.5 font-semibold text-warning">
              <Star className="size-3.5 fill-current" aria-hidden="true" />
              ★ Threshold Requirement
            </span>
          )}
          <span className="rounded-full border border-line-strong px-2.5 py-0.5 font-medium text-fg-secondary">
            Allowable: 0 or {item.allowablePoints} pt{item.allowablePoints === 1 ? '' : 's'}
          </span>
        </div>
      </div>

      <div className="space-y-1 text-sm leading-6 text-fg-secondary">
        <p><span className="font-semibold text-fg">Guide question:</span> {item.guideQuestion}</p>
        <p><span className="font-semibold text-fg">Example means of verification:</span> {item.verification}</p>
      </div>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-3">
          <span id={`${item.id}-points-label`} className="text-sm font-semibold text-fg">Actual points</span>
          {!readOnly && <span className="text-xs text-fg-muted">Required to submit</span>}
          {readOnly ? (
            <span className="text-sm font-medium text-fg">{answerText}</span>
          ) : (
            <>
              <RadioGroup
                value={answer.points === null ? '' : String(answer.points)}
                onValueChange={(value) => onAnswer(item.id, { ...answer, points: Number(value) as 0 | 1 | 3 })}
                className="flex items-center gap-2"
                aria-labelledby={`${item.id}-title ${item.id}-points-label`}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? errorId : undefined}
              >
                {options.map((value) => (
                  <label
                    key={value}
                    htmlFor={`${item.id}-${value}`}
                    className={`flex min-h-10 min-w-16 cursor-pointer items-center justify-center gap-2 rounded-md border px-4 text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-info-line pointer-coarse:min-h-12 pointer-coarse:min-w-20 ${answer.points === value ? 'border-info-line bg-info-bg text-fg' : 'border-line-strong bg-surface text-fg hover:bg-hover'}`}
                  >
                    <RadioGroupItem value={String(value)} id={`${item.id}-${value}`} className="border-line-strong text-info focus-visible:ring-info-line data-[state=checked]:border-info-line" />
                    {value}
                  </label>
                ))}
              </RadioGroup>
              {answer.points !== null && (
                <Button type="button" size="sm" variant="ghost" className="text-fg-secondary" aria-label={`Clear answer for item ${item.id}`} onClick={() => onAnswer(item.id, { ...answer, points: null })}>
                  Clear
                </Button>
              )}
              <span className="text-sm text-fg-secondary" aria-live="polite">Current answer: {answerText}</span>
            </>
          )}
        </div>
        {problem && !readOnly && (
          <p id={errorId} className="text-sm font-medium text-danger">
            {problem === 'missing' ? `Item ${item.id} still needs an answer.` : `Item ${item.id} has an invalid point value. Choose 0 or ${item.allowablePoints}.`}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={`${item.id}-remarks`} className="text-sm font-semibold text-fg">Remarks / Means of Verification{readOnly ? '' : <span className="ml-1 font-normal text-fg-muted">(optional)</span>}</Label>
        {readOnly ? (
          <p id={`${item.id}-remarks`} className="min-h-10 select-text whitespace-pre-wrap break-words rounded-md border border-line bg-surface-raised px-3 py-2 text-sm text-fg">{answer.remarks.trim() || 'No remarks recorded'}</p>
        ) : (
          <Textarea
            id={`${item.id}-remarks`}
            value={answer.remarks}
            onChange={(event) => onAnswer(item.id, { ...answer, remarks: event.target.value })}
            placeholder="Evidence references, remarks, or verification notes..."
            rows={2}
            className="min-h-20 text-sm"
          />
        )}
      </div>
    </div>
  );
}

type SubmissionIssues = { message: string; kind: 'missing' | 'invalid' | 'other'; missingItems: string[]; invalidItemIds: string[] };

export function MeatAssessmentForm({ initial, mpas, readOnly = false, embedded = false, userId, userName, onSave, onCancel, catalog }: MeatAssessmentFormProps) {
  const [assessmentId, setAssessmentId] = useState(initial?.id || '');
  const [mpaId, setMpaId] = useState(initial?.mpaId || mpas[0]?.id || '');
  const [assessmentDate, setAssessmentDate] = useState(initial?.assessmentDate || today());
  const [evaluatorName, setEvaluatorName] = useState(initial?.evaluatorName || userName);
  const [evaluatorOrganization, setEvaluatorOrganization] = useState(initial?.evaluatorOrganization || '');
  const [evaluatorRole, setEvaluatorRole] = useState(initial?.evaluatorRole || 'Staff');
  const [remarks, setRemarks] = useState(initial?.remarks || '');
  const [answers, setAnswers] = useState<Record<string, MeatItemAnswer>>(() => initial?.answers ? { ...createEmptyMeatAnswers(catalog), ...initial.answers } : createEmptyMeatAnswers(catalog));
  const [reviewResult, setReviewResult] = useState<MeatScoringResult | null>(null);
  const [submissionIssues, setSubmissionIssues] = useState<SubmissionIssues | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState('info');
  // Stage order is the slide direction: a higher stage slides in from the right (the current one leaves left), a lower one from the left.
  const previousTab = useRef(activeTab);
  const slide: 'next' | 'previous' | 'none' = (() => {
    const from = STAGE_ORDER.indexOf(previousTab.current);
    const to = STAGE_ORDER.indexOf(activeTab);
    return from === to || from < 0 || to < 0 ? 'none' : to > from ? 'next' : 'previous';
  })();
  useEffect(() => { previousTab.current = activeTab; });
  const reviewRef = useRef<HTMLDivElement>(null);
  const formErrorRef = useRef<HTMLDivElement>(null);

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

  // Items flagged by a blocked submission stay flagged only while they are still unanswered.
  const unanswered = (id: string) => answers[id]?.points === null || answers[id]?.points === undefined;
  const liveMissing = submissionIssues?.missingItems.filter(unanswered) ?? [];
  const liveInvalid = submissionIssues?.invalidItemIds.filter(unanswered) ?? [];
  const issuesVisible = Boolean(submissionIssues) && (submissionIssues?.kind === 'other' || liveMissing.length > 0 || liveInvalid.length > 0);
  const issueMessage = !submissionIssues ? '' : submissionIssues.kind === 'missing'
    ? `Submission blocked: ${liveMissing.length} MEAT item${liveMissing.length === 1 ? '' : 's'} are unanswered.`
    : submissionIssues.kind === 'invalid'
      ? `Submission blocked: ${liveInvalid.length} invalid MEAT point value${liveInvalid.length === 1 ? '' : 's'}.`
      : submissionIssues.message;
  const problemFor = (id: string): 'missing' | 'invalid' | undefined => !submissionIssues ? undefined
    : liveMissing.includes(id) ? 'missing' : liveInvalid.includes(id) ? 'invalid' : undefined;

  useEffect(() => { if (formError) formErrorRef.current?.focus(); }, [formError]);
  useEffect(() => { if (reviewResult) reviewRef.current?.focus(); }, [reviewResult]);
  useEffect(() => { if (formError) setFormError(null); }, [mpaId, assessmentDate]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Open the level that holds `itemId` and put focus on its first answer control (the stage mounts after the previous one has left). */
  const goToItem = (itemId: string) => {
    const level = catalog.find((item) => item.id === itemId)?.level;
    if (!level) return;
    setActiveTab(`level-${level}`);
    focusWhenMounted(() => document.getElementById(`${itemId}-0`) ?? document.getElementById(`meat-item-${itemId}`), true);
  };

  const save = async (submit: boolean, confirmed = false) => {
    if (!submit && (!mpaId || !assessmentDate)) {
      const message = 'Select an MPA and evaluation date before saving.';
      setFormError(message);
      setActiveTab('info');
      focusWhenMounted(() => document.getElementById(!mpaId ? 'meat-mpa' : 'meat-date'), false);
      return;
    }
    setFormError(null);
    const establishmentDate = selectedMpa?.dateEstablished || '';
    if (submit) {
      const validation = getMeatSubmissionValidation(answers, assessmentDate, establishmentDate, mpaId, catalog);
      if (!validation.valid) {
        const kind = validation.missingItems.length ? 'missing' : validation.invalidItemIds.length ? 'invalid' : 'other';
        const message = validation.missingItems.length
          ? `Submission blocked: ${validation.missingItems.length} MEAT item${validation.missingItems.length === 1 ? '' : 's'} are unanswered.`
          : validation.invalidItemIds.length
            ? `Submission blocked: ${validation.invalidItemIds.length} invalid MEAT point value${validation.invalidItemIds.length === 1 ? '' : 's'}.`
            : validation.message;
        setSubmissionIssues({ message, kind, missingItems: validation.missingItems, invalidItemIds: validation.invalidItemIds });
        setReviewResult(null);
        const firstProblem = validation.missingItems[0] ?? validation.invalidItemIds[0];
        if (firstProblem) goToItem(firstProblem);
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
      lifecycleStatus: initial?.lifecycleStatus ?? 'active',
      reviewedBy: initial?.reviewedBy,
      reviewedAt: initial?.reviewedAt,
      returnedBy: initial?.returnedBy,
      returnedAt: initial?.returnedAt,
    };
    try {
      await onSave(record, submit, (created) => setAssessmentId(created.id));
      setReviewResult(null);
    } catch (error) {
      const message = `Unable to save the MEAT assessment: ${getApiErrorMessage(error)}`;
      setFormError(message);
      toast.error(message);
    }
  };

  const stageItems: SegmentedTabItem[] = [
    { value: 'info', label: 'Assessment Information' },
    ...MEAT_LEVELS.map((level) => {
      const progressForLevel = levelProgress.find((entry) => entry.level === level.level);
      return { value: `level-${level.level}`, label: `Level ${level.level}`, count: `${progressForLevel?.answered}/${progressForLevel?.total}` };
    }),
  ];
  const statusLabel = initial ? undefined : 'New';
  /** Read-only is not disabled: normal contrast and selectable text on the raised surface, no editing affordance. */
  const roClass = 'border-line bg-surface-raised text-fg';

  /** The content of ONE stage. It renders inside the paged region, so the stage that is leaving is a frozen copy; the answers live in THIS component, not in the stage. */
  const renderStage = (tab: string) => {
    const level = MEAT_LEVELS.find((entry) => `level-${entry.level}` === tab);
    const levelItems = level ? catalog.filter((item) => item.level === level.level) : [];
    const sections = Array.from(new Map(levelItems.map((item) => [item.section, item.sectionTitle])).entries());
    return (
      <div role="tabpanel" id="meat-stage-panel" aria-labelledby={`meat-tab-${tab}`} className="space-y-6">
        {!level ? (
          <>
              <section aria-labelledby="meat-info-heading" className="space-y-4">
                <div className="border-b border-line pb-2">
                  <h3 id="meat-info-heading" className="text-base font-semibold text-fg">MPA / Assessment Information</h3>
                  <p className="mt-1 text-sm text-fg-secondary">Existing MPA record data is reused automatically. Confirm the evaluation context before answering the MEAT items.</p>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="meat-mpa" className="leading-snug">MPA{!readOnly && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
                    {readOnly
                      ? <p id="meat-mpa" className="min-h-10 select-text rounded-md border border-line bg-surface-raised px-3 py-2 text-sm text-fg">{selectedMpa?.name || 'Not selected'}</p>
                      : (
                        <Select value={mpaId} onValueChange={setMpaId}>
                          <SelectTrigger id="meat-mpa" aria-label="MPA" aria-invalid={formError && !mpaId ? true : undefined} className="h-10 w-full pointer-coarse:h-11"><SelectValue placeholder="Select MPA" /></SelectTrigger>
                          <SelectContent className="manual-mpa-select-content">{mpas.map((mpa) => <SelectItem key={mpa.id} value={mpa.id}>{mpa.name}</SelectItem>)}</SelectContent>
                        </Select>
                      )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="meat-date" className="leading-snug">Evaluation Date{!readOnly && <span aria-hidden="true" className="ml-0.5 text-danger">*</span>}</Label>
                    <Input id="meat-date" type="date" value={assessmentDate} onChange={(event) => setAssessmentDate(event.target.value)} readOnly={readOnly} aria-invalid={formError && !assessmentDate ? true : undefined} className={`h-10 pointer-coarse:h-11 ${readOnly ? roClass : ""}`} />
                  </div>
                </div>

                <dl className="grid gap-x-6 gap-y-3 border-y border-line py-4 sm:grid-cols-2 lg:grid-cols-3">
                  <div><dt className="text-sm text-fg-secondary">MPA Name</dt><dd className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.name || 'Not selected'}</dd></div>
                  <div><dt className="text-sm text-fg-secondary">Location</dt><dd className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.barangay ? `${selectedMpa.barangay}, Puerto Princesa City` : 'Not available'}</dd></div>
                  <div><dt className="text-sm text-fg-secondary">MPA Type</dt><dd className="mt-0.5 text-sm font-medium text-fg">{selectedMpa ? mpaTypeLabel(selectedMpa.type) : 'Not available'}</dd></div>
                  <div><dt className="text-sm text-fg-secondary">Size</dt><dd className="mt-0.5 text-sm font-medium text-fg">{selectedMpa && Number.isFinite(selectedMpa.area) ? `${formatArea(selectedMpa.area)} hectares` : 'Not available'}</dd></div>
                  <div><dt className="text-sm text-fg-secondary">Year Established</dt><dd className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.dateEstablished ? selectedMpa.dateEstablished.slice(0, 4) : 'Not available'}</dd></div>
                  <div><dt className="text-sm text-fg-secondary">Legislation / Ordinance</dt><dd className="mt-0.5 text-sm font-medium text-fg">{selectedMpa?.ordinanceNumber || 'Not linked'}</dd></div>
                </dl>

                <div className="grid gap-4 md:grid-cols-3">
                  <Field id="meat-evaluator" label="Evaluator Name" optional={!readOnly}>
                    <Input id="meat-evaluator" value={evaluatorName} onChange={(event) => setEvaluatorName(event.target.value)} readOnly={readOnly} placeholder="Name of evaluator" className={`h-10 pointer-coarse:h-11 ${readOnly ? roClass : ""}`} />
                  </Field>
                  <Field id="meat-organization" label="Organization" optional={!readOnly}>
                    <Input id="meat-organization" value={evaluatorOrganization} onChange={(event) => setEvaluatorOrganization(event.target.value)} readOnly={readOnly} placeholder="e.g., City Agriculture Office" className={`h-10 pointer-coarse:h-11 ${readOnly ? roClass : ""}`} />
                  </Field>
                  <Field id="meat-role" label="Role" optional={!readOnly}>
                    <Input id="meat-role" value={evaluatorRole} onChange={(event) => setEvaluatorRole(event.target.value)} readOnly={readOnly} placeholder="e.g., Field Staff" className={`h-10 pointer-coarse:h-11 ${readOnly ? roClass : ""}`} />
                  </Field>
                </div>

                <Field id="meat-remarks" label="Assessment Remarks" optional={!readOnly}>
                  <Textarea id="meat-remarks" value={remarks} onChange={(event) => setRemarks(event.target.value)} readOnly={readOnly} rows={3} placeholder="Overall context, scope of the evaluation, participants, and general remarks..." className={`min-h-24 ${readOnly ? roClass : ""}`} />
                </Field>
              </section>
          </>
        ) : (
          <>
            <div className="border-b border-line pb-3">
              <h3 className="text-base font-semibold text-fg">{level.name}</h3>
              <p className="mt-1 text-sm text-fg-secondary">{levelItems.length} items · Maximum available points: {levelItems.reduce((sum, item) => sum + item.allowablePoints, 0)}</p>
            </div>
            {sections.map(([sectionNumber, sectionTitle]) => (
              <section key={sectionNumber} aria-labelledby={`meat-section-${level.level}-${sectionNumber}`} className="space-y-1">
                <h4 id={`meat-section-${level.level}-${sectionNumber}`} className="text-sm font-semibold uppercase tracking-wide text-fg-secondary">{sectionNumber} — {sectionTitle}</h4>
                <div>
                  {levelItems.filter((item) => item.section === sectionNumber).map((item) => (
                    <MeatItemCard
                      key={item.id}
                      item={item}
                      answer={answers[item.id] || { points: null, remarks: '' }}
                      readOnly={readOnly}
                      problem={problemFor(item.id)}
                      onAnswer={setAnswer}
                    />
                  ))}
                </div>
              </section>
            ))}
          </>
        )}
      </div>
    );
  };

  const selector = (
    <SegmentedTabs items={stageItems} value={activeTab} onValueChange={setActiveTab} ariaLabel="MEAT assessment sections" idPrefix="meat" panelId="meat-stage-panel" />
  );

  /** The stage region: only this slides when the stage changes; the dialog frame, header, progress, selector and footer stay still. */
  const stage = (
    <PagedRegion pageKey={activeTab} direction={slide} onPageShown={(_, element) => resetScroll(element)}>
      {renderStage(activeTab)}
    </PagedRegion>
  );

  const reviewPanel = (
    <>
        {reviewResult && (
          <section ref={reviewRef} tabIndex={-1} aria-labelledby="meat-review-heading" className="space-y-4 border-t border-line pt-6 outline-none">
            <div>
              <h3 id="meat-review-heading" className="text-base font-semibold text-fg">Review before submission</h3>
              <p className="mt-1 text-sm text-fg-secondary">Confirm the calculated MEAT result before submitting this assessment for Admin review.</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {[
                ['Level 1', `${reviewResult.level1Score} / ${maxPointsForLevel(1)}`],
                ['Level 2', `${reviewResult.level2Score} / ${maxPointsForLevel(2)}`],
                ['Level 3', `${reviewResult.level3Score} / ${maxPointsForLevel(3)}`],
                ['Level 4', `${reviewResult.level4Score} / ${maxPointsForLevel(4)}`],
                ['Total Cumulative Score', `${reviewResult.totalCumulativeScore} / ${totalAvailablePoints}`],
              ].map(([label, value]) => (
                <div key={label} className="rounded-md border border-line bg-surface-raised px-3 py-2">
                  <p className="text-sm text-fg-secondary">{label}</p>
                  <p className="text-sm font-bold text-fg">{value}</p>
                </div>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-md border border-line bg-surface-raised px-3 py-2"><p className="text-sm text-fg-secondary">Overall Rating</p><p className="text-sm font-semibold text-fg">{reviewResult.overallRating}</p></div>
              <div className="rounded-md border border-line bg-surface-raised px-3 py-2"><p className="text-sm text-fg-secondary">Management Level Achieved</p><p className="text-sm font-semibold text-fg">{reviewResult.managementLevelAchieved}</p></div>
              <div className="rounded-md border border-line bg-surface-raised px-3 py-2"><p className="text-sm text-fg-secondary">Age Eligibility</p><p className="text-sm font-semibold text-fg">{reviewResult.ageEligibility.years} completed year(s)</p></div>
              <div className="rounded-md border border-line bg-surface-raised px-3 py-2"><p className="text-sm text-fg-secondary">Threshold Status</p><p className="text-sm font-semibold text-fg">{([1, 2, 3, 4] as const).map((level) => `L${level}: ${reviewResult.thresholdStatus[String(level) as '1' | '2' | '3' | '4'].satisfied ? 'Pass' : 'Not met'}`).join(' · ')}</p></div>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setReviewResult(null)}>Back to assessment</Button>
              <Button onClick={() => save(true, true)}>Confirm and Submit</Button>
            </div>
          </section>
        )}
    </>
  );

  const body = (
    <div className="space-y-6">
      {selector}
      {stage}
      {reviewPanel}
    </div>
  );

  if (embedded) return <div className="px-4 py-5 sm:px-6">{body}</div>;

  return (
    <>
      <DialogHeader className="text-left">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <DialogTitle className="text-lg font-semibold leading-snug text-fg">{initial ? 'Continue MPA MEAT Assessment' : 'New MPA MEAT Assessment'}</DialogTitle>
            <DialogDescription className="mt-1 max-w-2xl text-sm text-fg-secondary">
              MPA Management Effectiveness Assessment Tool (MPA MEAT, 2011) — 48 official assessment items across four management levels.
            </DialogDescription>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <StatusBadge status={initial?.status ?? 'draft'} label={statusLabel} />
            {readOnly && <span className="text-sm text-fg-secondary">Read-only</span>}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div role="progressbar" aria-label="Items answered" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.answered} className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-raised">
            <div className="h-full bg-brand" style={{ width: `${progress.total ? (progress.answered / progress.total) * 100 : 0}%` }} />
          </div>
          <span className="shrink-0 text-sm font-medium text-fg">{progress.answered} / {progress.total} items answered</span>
        </div>
        {initial?.adminFeedback && (
          <InlineAlert tone="warning">
            <p className="font-semibold">Returned for Revision · Admin Feedback</p>
            <p>{initial.adminFeedback}</p>
          </InlineAlert>
        )}
      </DialogHeader>

      {/* The stage selector is NOT part of the scrolling body: it stays where it is while the assessment content below it changes and scrolls. */}
      <div className="shrink-0 border-b border-line px-4 py-3 sm:px-6">{selector}</div>

      {/* `scrollbar-gutter: stable`: this viewport always reserves the width of its scrollbar, so a stage that needs no scrolling (Assessment
          Information) and one that does (a level) have exactly the same content width and the content never stretches or snaps when it appears. */}
      <DialogBody className="manual-mpa-modal manual-mpa-dark px-4 [scrollbar-gutter:stable] sm:px-6">
        <div className="space-y-6">
          {stage}
          {reviewPanel}
        </div>
      </DialogBody>

      <DialogFooter className="flex-col !items-stretch gap-2 sm:flex-col sm:gap-3">
          {issuesVisible && submissionIssues && (
          <InlineAlert tone="danger" role="alert" motion="enter" className="max-h-40 overflow-y-auto py-2">
            <p className="font-semibold">{issueMessage}</p>
            {liveMissing.length > 0 && (
              <>
                <Button type="button" size="sm" variant="secondary" onClick={() => goToItem(liveMissing[0])}>Go to first unanswered item ({liveMissing[0]})</Button>
                <details><summary className="cursor-pointer font-semibold">Show unanswered item IDs</summary><p className="mt-2 break-words">{liveMissing.join(', ')}</p></details>
              </>
            )}
            {liveInvalid.length > 0 && <details><summary className="cursor-pointer font-semibold">Show invalid item IDs</summary><p className="mt-2 break-words">{liveInvalid.join(', ')}</p></details>}
          </InlineAlert>
        )}
        {formError && (
          <div ref={formErrorRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-info-line">
            <InlineAlert tone="danger" role="alert" motion="enter" className="py-2">{formError}</InlineAlert>
          </div>
        )}
        {/* read-only: the X and Escape close the dialog, so there is no footer button to duplicate them */}
        {!readOnly && (
          <div className="flex flex-wrap gap-2 sm:justify-end max-sm:[&>button]:min-h-11 max-sm:[&>button]:flex-1 max-sm:[&>button]:basis-[7rem]">
            <Button variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button variant="secondary" onClick={() => save(false)}>Save Draft</Button>
            <Button onClick={() => save(true)}>Submit Assessment</Button>
          </div>
        )}
      </DialogFooter>
    </>
  );
}
