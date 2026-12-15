/**
 * MPA Management Effectiveness Assessment Tool (MPA MEAT, 2011)
 *
 * The static definitions below are scoring-test fixtures and presentation
 * metadata only. Live assessment items are loaded from the backend catalog.
 */

export type MeatManagementFocus =
  | 'management-plan'
  | 'management-body'
  | 'legal-instrument'
  | 'community-participation'
  | 'financing'
  | 'iec'
  | 'enforcement'
  | 'monitoring-evaluation'
  | 'site-development';

export const MEAT_FOCUS_CATEGORIES: Array<{ id: MeatManagementFocus; label: string }> = [
  { id: 'management-plan', label: 'Management Plan' },
  { id: 'management-body', label: 'Management Body' },
  { id: 'legal-instrument', label: 'Legal Instrument' },
  { id: 'community-participation', label: 'Community Participation' },
  { id: 'financing', label: 'Financing' },
  { id: 'iec', label: 'IEC' },
  { id: 'enforcement', label: 'Enforcement' },
  { id: 'monitoring-evaluation', label: 'Monitoring & Evaluation' },
  { id: 'site-development', label: 'Site Development' },
];

export interface MeatLevelInfo {
  level: 1 | 2 | 3 | 4;
  name: string;
  itemCount: number;
  maxPoints: number;
}

export const MEAT_LEVELS: MeatLevelInfo[] = [
  { level: 1, name: 'Level 1 - MPA is Established', itemCount: 17, maxPoints: 27 },
  { level: 2, name: 'Level 2 - MPA Management is Effectively Strengthened', itemCount: 9, maxPoints: 15 },
  { level: 3, name: 'Level 3 - Effectively Sustained for at Least 5 Years', itemCount: 11, maxPoints: 21 },
  { level: 4, name: 'Level 4 - Effectively Institutionalized for at Least 7 Years', itemCount: 11, maxPoints: 21 },
];

export interface MeatItemDefinition {
  id: string;
  level: 1 | 2 | 3 | 4;
  section: string;
  sectionTitle: string;
  criterion: string;
  guideQuestion: string;
  verification: string;
  allowablePoints: 1 | 3;
  threshold: boolean;
  focus: MeatManagementFocus;
}

export const MEAT_ITEMS: MeatItemDefinition[] = [
  { id: '1.1.1', level: 1, section: '1.1', sectionTitle: 'Establishment based on Participatory Process', criterion: 'MPA concept explained to stakeholders', guideQuestion: 'Was the MPA concept, objectives, and expected benefits explained to community members and other stakeholders before establishment?', verification: 'Consultation or IEC minutes, attendance sheets, photographs.', allowablePoints: 1, threshold: false, focus: 'community-participation' },
  { id: '1.1.2', level: 1, section: '1.1', sectionTitle: 'Establishment based on Participatory Process', criterion: 'MPA accepted and approved by the community or local government', guideQuestion: 'Did the community or the local government formally accept and approve the establishment of the MPA?', verification: 'Community resolution, barangay or municipal resolution, public hearing records.', allowablePoints: 1, threshold: false, focus: 'community-participation' },
  { id: '1.1.3', level: 1, section: '1.1', sectionTitle: 'Establishment based on Participatory Process', criterion: 'Baseline assessment conducted', guideQuestion: 'Was a biophysical and/or socioeconomic baseline assessment conducted before or at MPA establishment?', verification: 'Baseline assessment report, monitoring data, maps.', allowablePoints: 3, threshold: true, focus: 'monitoring-evaluation' },
  { id: '1.2.1', level: 1, section: '1.2', sectionTitle: 'Adoption of a Legitimate Management Plan', criterion: 'Management Plan drafted', guideQuestion: 'Has a management plan for the MPA been drafted?', verification: 'Draft management plan document.', allowablePoints: 1, threshold: false, focus: 'management-plan' },
  { id: '1.2.2', level: 1, section: '1.2', sectionTitle: 'Adoption of a Legitimate Management Plan', criterion: 'MPA plan prepared in a consultative and participatory manner', guideQuestion: 'Was the management plan prepared with the participation of stakeholders and the community?', verification: 'Workshop minutes, consultation records, stakeholder lists.', allowablePoints: 1, threshold: false, focus: 'community-participation' },
  { id: '1.2.3', level: 1, section: '1.2', sectionTitle: 'Adoption of a Legitimate Management Plan', criterion: 'Functions of MPA management body explained through IEC', guideQuestion: 'Were the roles and functions of the MPA management body explained to the public through information, education, and communication (IEC) activities?', verification: 'IEC materials, posters, media records, IEC activity reports.', allowablePoints: 1, threshold: false, focus: 'iec' },
  { id: '1.2.4', level: 1, section: '1.2', sectionTitle: 'Adoption of a Legitimate Management Plan', criterion: 'Management Plan adopted', guideQuestion: 'Has the MPA management plan been formally adopted by the appropriate authority?', verification: 'Adopted management plan, adoption resolution.', allowablePoints: 3, threshold: true, focus: 'management-plan' },
  { id: '1.3.1', level: 1, section: '1.3', sectionTitle: 'Legislations', criterion: 'Legal instrument declaring the MPA has been drafted', guideQuestion: 'Has a legal instrument (e.g., an ordinance) declaring the MPA been drafted?', verification: 'Draft ordinance or legal instrument.', allowablePoints: 1, threshold: false, focus: 'legal-instrument' },
  { id: '1.3.2', level: 1, section: '1.3', sectionTitle: 'Legislations', criterion: 'Consultations on legal instrument with stakeholders conducted', guideQuestion: 'Were consultations with stakeholders conducted on the draft legal instrument?', verification: 'Public hearing records, consultation minutes.', allowablePoints: 1, threshold: false, focus: 'community-participation' },
  { id: '1.3.3', level: 1, section: '1.3', sectionTitle: 'Legislations', criterion: 'Legal instrument approved', guideQuestion: 'Has the legal instrument declaring the MPA been approved and enacted?', verification: 'Approved ordinance or legal instrument, official records.', allowablePoints: 3, threshold: true, focus: 'legal-instrument' },
  { id: '1.4.1', level: 1, section: '1.4', sectionTitle: 'Management Body Formed and Functional', criterion: 'Management body determined and identified', guideQuestion: 'Has a management body responsible for the MPA been determined and its members identified?', verification: 'Management body list, appointment documents.', allowablePoints: 1, threshold: false, focus: 'management-body' },
  { id: '1.4.2', level: 1, section: '1.4', sectionTitle: 'Management Body Formed and Functional', criterion: 'Management body formed and roles clarified', guideQuestion: 'Has the management body been formally formed and its roles and responsibilities clarified?', verification: 'Formation resolution, terms of reference, organizational structure.', allowablePoints: 3, threshold: true, focus: 'management-body' },
  { id: '1.4.3', level: 1, section: '1.4', sectionTitle: 'Management Body Formed and Functional', criterion: 'Budget allocated for at least one year', guideQuestion: 'Has a budget been allocated for MPA management activities for at least one year?', verification: 'Approved budget, financial statements, LGU budget allocation.', allowablePoints: 3, threshold: true, focus: 'financing' },
  { id: '1.4.4', level: 1, section: '1.4', sectionTitle: 'Management Body Formed and Functional', criterion: 'IEC activities coordinated by the management body', guideQuestion: 'Are IEC activities for the MPA coordinated by the management body?', verification: 'IEC activity reports, coordination meeting minutes.', allowablePoints: 1, threshold: false, focus: 'iec' },
  { id: '1.4.5', level: 1, section: '1.4', sectionTitle: 'Management Body Formed and Functional', criterion: 'MPA boundaries delineated', guideQuestion: 'Have the MPA boundaries been delineated and marked (e.g., buoys, markers, maps)?', verification: 'Boundary maps, marker/buoy records, photographs.', allowablePoints: 1, threshold: false, focus: 'site-development' },
  { id: '1.4.6', level: 1, section: '1.4', sectionTitle: 'Management Body Formed and Functional', criterion: 'MPA enforcers identified', guideQuestion: 'Have enforcers (e.g., rangers, fish wardens, bantay dagat) been identified for the MPA?', verification: 'Enforcer list, designation orders, training records.', allowablePoints: 1, threshold: false, focus: 'enforcement' },
  { id: '1.4.7', level: 1, section: '1.4', sectionTitle: 'Management Body Formed and Functional', criterion: 'Biophysical monitoring activities coordinated by the management body', guideQuestion: 'Are biophysical monitoring activities coordinated by the management body?', verification: 'Monitoring plans, monitoring reports.', allowablePoints: 1, threshold: false, focus: 'monitoring-evaluation' },
  { id: '2.1.1', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Enforcement plan, or its equivalent, in place', guideQuestion: 'Is an enforcement plan or equivalent arrangement in place for the MPA?', verification: 'Enforcement plan, patrol schedule, MOU with enforcement agencies.', allowablePoints: 1, threshold: false, focus: 'enforcement' },
  { id: '2.1.2', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Marine enforcement group trained', guideQuestion: 'Has the marine enforcement group received training?', verification: 'Training certificates, training reports.', allowablePoints: 1, threshold: false, focus: 'enforcement' },
  { id: '2.1.3', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Patrolling and surveillance conducted regularly', guideQuestion: 'Are patrolling and surveillance activities conducted regularly in the MPA?', verification: 'Patrol logs, surveillance reports, duty rosters.', allowablePoints: 3, threshold: true, focus: 'enforcement' },
  { id: '2.1.4', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Violations documented', guideQuestion: 'Are violations of MPA rules documented?', verification: 'Violation records, incident reports, photographs.', allowablePoints: 3, threshold: true, focus: 'enforcement' },
  { id: '2.1.5', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Cases filed or violators penalized', guideQuestion: 'Have cases been filed or violators penalized for violations in the MPA?', verification: 'Case files, penalty records, court documents.', allowablePoints: 3, threshold: true, focus: 'enforcement' },
  { id: '2.1.6', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Funds accessed and used', guideQuestion: 'Have funds been accessed and used for MPA management activities?', verification: 'Financial statements, disbursement records.', allowablePoints: 1, threshold: false, focus: 'financing' },
  { id: '2.1.7', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Infrastructures maintained', guideQuestion: 'Are MPA infrastructures (markers, patrol posts, facilities) maintained?', verification: 'Maintenance records, photographs.', allowablePoints: 1, threshold: false, focus: 'site-development' },
  { id: '2.1.8', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'IEC program conducted to sustain public awareness and compliance', guideQuestion: 'Is an IEC program conducted to sustain public awareness and compliance?', verification: 'IEC activity reports, materials, media records.', allowablePoints: 1, threshold: false, focus: 'iec' },
  { id: '2.1.9', level: 2, section: '2.1', sectionTitle: 'Strengthened MPA Management', criterion: 'Participatory biophysical monitoring in the last 3 years', guideQuestion: 'Has participatory biophysical monitoring been conducted in the last 3 years?', verification: 'Monitoring reports, community monitoring records.', allowablePoints: 1, threshold: false, focus: 'monitoring-evaluation' },
  { id: '3.1.1', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Management plan and ordinance reviewed and updated', guideQuestion: 'Have the management plan and ordinance been reviewed and updated as needed?', verification: 'Updated plan/ordinance, review meeting minutes.', allowablePoints: 1, threshold: false, focus: 'management-plan' },
  { id: '3.1.2', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Funds generated or accessed for last 2 years', guideQuestion: 'Have funds been generated or accessed for the MPA during the last two years?', verification: 'Financial statements, funding agreements.', allowablePoints: 3, threshold: true, focus: 'financing' },
  { id: '3.1.3', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Management body able to supervise management activities of the MPA and access technical assistance, if necessary', guideQuestion: 'Is the management body able to supervise MPA management activities and access technical assistance when necessary?', verification: 'Supervision records, technical assistance reports.', allowablePoints: 1, threshold: false, focus: 'management-body' },
  { id: '3.1.4', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Enforcement system fully operational in the last five consecutive years', guideQuestion: 'Has the enforcement system been fully operational during the last five consecutive years?', verification: 'Patrol logs, enforcement records covering five years.', allowablePoints: 3, threshold: true, focus: 'enforcement' },
  { id: '3.1.5', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'IEC program enhanced', guideQuestion: 'Has the IEC program been enhanced or expanded?', verification: 'Updated IEC materials, enhanced program reports.', allowablePoints: 1, threshold: false, focus: 'iec' },
  { id: '3.1.6', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Performance monitoring of the management body conducted regularly', guideQuestion: 'Is performance monitoring of the management body conducted regularly?', verification: 'Performance reports, evaluation minutes.', allowablePoints: 3, threshold: true, focus: 'monitoring-evaluation' },
  { id: '3.1.7', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Regular participatory monitoring conducted', guideQuestion: 'Is regular participatory monitoring conducted with community involvement?', verification: 'Monitoring reports, community participation records.', allowablePoints: 3, threshold: true, focus: 'monitoring-evaluation' },
  { id: '3.1.8', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Socioeconomic monitoring conducted regularly', guideQuestion: 'Is socioeconomic monitoring conducted regularly?', verification: 'Socioeconomic survey reports.', allowablePoints: 1, threshold: false, focus: 'monitoring-evaluation' },
  { id: '3.1.9', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Sustainable financing strategy established', guideQuestion: 'Has a sustainable financing strategy been established for the MPA?', verification: 'Financing strategy document, revenue records.', allowablePoints: 1, threshold: false, focus: 'financing' },
  { id: '3.1.10', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Violators prosecuted and sanctioned', guideQuestion: 'Have violators been prosecuted and sanctioned in accordance with the law?', verification: 'Prosecution records, sanction records, court outcomes.', allowablePoints: 3, threshold: true, focus: 'enforcement' },
  { id: '3.1.11', level: 3, section: '3.1', sectionTitle: 'Sustained MPA Management (at least 5 years)', criterion: 'Feedback system in place', guideQuestion: 'Is a feedback system in place for stakeholders to provide input on MPA management?', verification: 'Feedback records, complaint or suggestion logs.', allowablePoints: 1, threshold: false, focus: 'community-participation' },
  { id: '4.1.1', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Political support from the provincial council or LGUs', guideQuestion: 'Is there continuing political support from the provincial council or local government units?', verification: 'Council resolutions, LGU commitments.', allowablePoints: 1, threshold: false, focus: 'management-body' },
  { id: '4.1.2', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'MPA management plan incorporated in broader development plans', guideQuestion: 'Is the MPA management plan incorporated into broader development plans (e.g., the municipal development plan)?', verification: 'Development plan references, planning documents.', allowablePoints: 3, threshold: true, focus: 'management-plan' },
  { id: '4.1.3', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Management body capable of outsourcing funds', guideQuestion: 'Is the management body capable of outsourcing or sourcing external funds?', verification: 'Grant agreements, funding proposals, external funding records.', allowablePoints: 1, threshold: false, focus: 'financing' },
  { id: '4.1.4', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Coordination with LGUs and other groups clearly defined and formalized', guideQuestion: 'Is coordination with LGUs and other groups clearly defined and formalized?', verification: 'MOUs, coordination agreements, meeting minutes.', allowablePoints: 1, threshold: false, focus: 'management-body' },
  { id: '4.1.5', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Ecological and socioeconomic impact assessment conducted', guideQuestion: 'Has an ecological and socioeconomic impact assessment of the MPA been conducted?', verification: 'Impact assessment report.', allowablePoints: 3, threshold: true, focus: 'monitoring-evaluation' },
  { id: '4.1.6', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Performance monitoring and evaluation system linked to an incentive system', guideQuestion: 'Is the performance monitoring and evaluation system linked to an incentive system?', verification: 'M&E system documents, incentive program records.', allowablePoints: 3, threshold: true, focus: 'monitoring-evaluation' },
  { id: '4.1.7', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'IEC sustained over seven years', guideQuestion: 'Has the IEC program been sustained over at least seven years?', verification: 'IEC program records covering seven years.', allowablePoints: 3, threshold: true, focus: 'iec' },
  { id: '4.1.8', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Management body can adjudicate certain cases', guideQuestion: 'Can the management body adjudicate or resolve certain cases related to the MPA?', verification: 'Adjudication rules, case resolution records.', allowablePoints: 1, threshold: false, focus: 'enforcement' },
  { id: '4.1.9', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Expansion strategies or resource enhancement programs initiated', guideQuestion: 'Have expansion strategies or resource enhancement programs been initiated (e.g., MPA expansion, artificial reefs, restocking)?', verification: 'Expansion plans, enhancement program reports.', allowablePoints: 1, threshold: false, focus: 'site-development' },
  { id: '4.1.10', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'Support facilities constructed', guideQuestion: 'Have support facilities been constructed (e.g., ranger stations, mooring buoys, information centers)?', verification: 'Construction records, photographs, asset lists.', allowablePoints: 1, threshold: false, focus: 'site-development' },
  { id: '4.1.11', level: 4, section: '4.1', sectionTitle: 'Institutionalized MPA Management (at least 7 years)', criterion: 'MPA financially self-sustaining in the last seven (7) consecutive years', guideQuestion: 'Has the MPA been financially self-sustaining during the last seven consecutive years?', verification: 'Financial statements, revenue and expenditure records.', allowablePoints: 3, threshold: true, focus: 'financing' },
];

const MEAT_ITEM_INDEX = new Map(MEAT_ITEMS.map((item) => [item.id, item]));

export function getMeatItem(id: string): MeatItemDefinition | undefined {
  return MEAT_ITEM_INDEX.get(id);
}

export const MEAT_TOTAL_ITEMS = MEAT_ITEMS.length;
export const MEAT_TOTAL_MAX_POINTS = MEAT_ITEMS.reduce((sum, item) => sum + item.allowablePoints, 0);

export interface MeatItemAnswer {
  points: 0 | 1 | 3 | null;
  remarks: string;
}

export type MeatAssessmentStatus = 'Draft' | 'Submitted' | 'Reviewed' | 'Returned';
/** Administrative lifecycle, separate from the workflow status. Inactive assessments are history only, never a recognized result. */
export type MeatLifecycleStatus = 'active' | 'inactive';

export interface MeatAssessment {
  id: string;
  schema: 'mpa-meat-2011';
  mpaId: string;
  mpaName: string;
  assessmentDate: string;
  evaluatorName: string;
  evaluatorOrganization: string;
  evaluatorRole: string;
  remarks: string;
  answers: Record<string, MeatItemAnswer>;
  status: MeatAssessmentStatus;
  submittedBy: string;
  submittedByName: string;
  createdAt: string;
  updatedAt: string;
  adminFeedback?: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  returnedBy?: string;
  returnedAt?: string;
  lifecycleStatus: MeatLifecycleStatus;
  /** The latest lifecycle action (deactivation or reactivation); absent when the lifecycle never changed. */
  lifecycleChangedAt?: string;
  lifecycleChangedByName?: string;
  lifecycleReason?: string;
}

export function isMeatAssessmentEditable(status: MeatAssessmentStatus | undefined): boolean {
  return status === 'Draft' || status === 'Returned';
}

/** True only for an active assessment (the lifecycle defaults to active when absent, as for records created before the lifecycle). */
export function isMeatAssessmentActive(assessment: { lifecycleStatus?: MeatLifecycleStatus }): boolean {
  return assessment.lifecycleStatus !== 'inactive';
}

/**
 * Each MPA's recognized result: the latest ACTIVE reviewed assessment. Same order as the backend
 * (`latest_reviewed_meat_assessments`): assessment date, then review time (missing last), then id, all descending.
 * The review time never changes after review, so a lifecycle action cannot change the precedence.
 */
export function getLatestReviewedMeatAssessment(
  assessments: Array<Pick<MeatAssessment, 'id' | 'mpaId' | 'status' | 'assessmentDate' | 'reviewedAt'> & { lifecycleStatus?: MeatLifecycleStatus }>,
  mpaId: string,
): MeatAssessment | null {
  const reviewed = assessments.filter((assessment) => assessment.mpaId === mpaId && assessment.status === 'Reviewed' && isMeatAssessmentActive(assessment));
  if (!reviewed.length) return null;
  return [...reviewed].sort(compareRecognizedFirst)[0] as MeatAssessment;
}

/** Latest first: assessment date, then review time (a missing review time sorts last), then id; all descending. */
export function compareRecognizedFirst(
  a: { id: string; assessmentDate: string; reviewedAt?: string | null },
  b: { id: string; assessmentDate: string; reviewedAt?: string | null },
): number {
  return b.assessmentDate.localeCompare(a.assessmentDate)
    || compareReviewedAtDescending(a.reviewedAt, b.reviewedAt)
    || b.id.localeCompare(a.id);
}

function compareReviewedAtDescending(a: string | null | undefined, b: string | null | undefined): number {
  if (a && b) {
    const difference = Date.parse(b) - Date.parse(a);
    // Same millisecond (the backend keeps microseconds): the ISO strings share one offset format, so they compare as text.
    return Number.isNaN(difference) || difference === 0 ? b.localeCompare(a) : Math.sign(difference);
  }
  if (a) return -1;
  if (b) return 1;
  return 0;
}

export interface MeatSubmissionValidation {
  valid: boolean;
  message: string;
  missingItems: string[];
  invalidItemIds: string[];
  unansweredCount: number;
}

export function getMeatSubmissionValidation(
  answers: Record<string, MeatItemAnswer>,
  assessmentDate: string | null | undefined,
  establishmentDate: string | null | undefined,
  mpaId: string | null | undefined,
  items: MeatItemDefinition[] = MEAT_ITEMS,
): MeatSubmissionValidation {
  if (!mpaId) {
    return { valid: false, message: 'MPA selection is required before submitting the MEAT assessment.', missingItems: [], invalidItemIds: [], unansweredCount: 0 };
  }
  if (!assessmentDate) {
    return { valid: false, message: 'Evaluation Date is required before submitting the MEAT assessment.', missingItems: [], invalidItemIds: [], unansweredCount: 0 };
  }
  const ageEligibility = getMeatAgeEligibility(assessmentDate, establishmentDate);
  if (ageEligibility.unresolved) {
    return { valid: false, message: 'MPA establishment information is required before the Management Level can be determined.', missingItems: [], invalidItemIds: [], unansweredCount: 0 };
  }
  const missingItems: string[] = [];
  const invalidItemIds: string[] = [];
  for (const item of items) {
    const value = answers[item.id]?.points;
    if (value === null || value === undefined) missingItems.push(item.id);
    else if (!(item.allowablePoints === 3 ? [0, 3] : [0, 1]).includes(value)) invalidItemIds.push(item.id);
  }
  if (missingItems.length || invalidItemIds.length) {
    const issueParts: string[] = [];
    if (missingItems.length) issueParts.push(`${missingItems.length} unanswered item${missingItems.length === 1 ? '' : 's'}`);
    if (invalidItemIds.length) issueParts.push(`${invalidItemIds.length} invalid point value${invalidItemIds.length === 1 ? '' : 's'}`);
    return {
      valid: false,
      message: `Submission blocked: ${issueParts.join(' and ')}. Please complete the required MEAT answers before submitting.${missingItems.length ? ` Unanswered items: ${missingItems.join(', ')}.` : ''}${invalidItemIds.length ? ` Invalid point values: ${invalidItemIds.join(', ')}.` : ''}`,
      missingItems,
      invalidItemIds,
      unansweredCount: missingItems.length,
    };
  }
  return { valid: true, message: 'Assessment ready for submission.', missingItems: [], invalidItemIds: [], unansweredCount: 0 };
}

export function createEmptyMeatAnswers(items: MeatItemDefinition[] = MEAT_ITEMS): Record<string, MeatItemAnswer> {
  return items.reduce((answers, item) => {
    answers[item.id] = { points: null, remarks: '' };
    return answers;
  }, {} as Record<string, MeatItemAnswer>);
}

/* The following displaced fragment is retained only as a deletion marker. */
/*

export function getLatestReviewedMeatAssessment(
  assessments: Array<Pick<MeatAssessment, 'mpaId' | 'status' | 'assessmentDate' | 'updatedAt' | 'createdAt'>>,
  mpaId: string,
): MeatAssessment | null {
  const reviewed = assessments.filter((assessment) => assessment.mpaId === mpaId && assessment.status === 'Reviewed');
  if (!reviewed.length) return null;

  return reviewed.reduce((latest, current) => {
    const latestKey = `${latest.assessmentDate || latest.createdAt || '0000-00-00'}|${latest.updatedAt || latest.createdAt || '1970-01-01T00:00:00.000Z'}`;
    const currentKey = `${current.assessmentDate || current.createdAt || '0000-00-00'}|${current.updatedAt || current.createdAt || '1970-01-01T00:00:00.000Z'}`;
    return currentKey > latestKey ? (current as MeatAssessment) : (latest as MeatAssessment);
  }, reviewed[0] as MeatAssessment) as MeatAssessment;
}

export interface MeatSubmissionValidation {
  valid: boolean;
  message: string;
  missingItems: string[];
  invalidItemIds: string[];
  unansweredCount: number;
}

export function getMeatSubmissionValidation(
  answers: Record<string, MeatItemAnswer>,
  assessmentDate: string | null | undefined,
  establishmentDate: string | null | undefined,
): MeatSubmissionValidation {
  if (!assessmentDate) {
    return {
      valid: false,
      message: 'Evaluation Date is required before submitting the MEAT assessment.',
      missingItems: [],
      invalidItemIds: [],
      unansweredCount: 0,
    };
  }

  const ageEligibility = getMeatAgeEligibility(assessmentDate, establishmentDate);
  if (ageEligibility.unresolved) {
    return {
      valid: false,
      message: 'MPA establishment information is required before the Management Level can be determined.',
      missingItems: [],
      invalidItemIds: [],
      unansweredCount: 0,
    };
  }

  const missingItems: string[] = [];
  const invalidItemIds: string[] = [];

  for (const item of MEAT_ITEMS) {
    const value = answers[item.id]?.points;
    if (value === null || value === undefined) {
      missingItems.push(item.id);
      continue;
    }

    const validValues = item.allowablePoints === 3 ? [0, 3] : [0, 1];
    if (!validValues.includes(value)) {
      invalidItemIds.push(item.id);
    }
  }

  if (missingItems.length || invalidItemIds.length) {
    const issueParts: string[] = [];
    if (missingItems.length) {
      issueParts.push(`${missingItems.length} unanswered item${missingItems.length === 1 ? '' : 's'}`);
    }
    if (invalidItemIds.length) {
      issueParts.push(`${invalidItemIds.length} invalid point value${invalidItemIds.length === 1 ? '' : 's'}`);
    }

    const missingDetails = missingItems.length ? ` Unanswered items: ${missingItems.join(', ')}.` : '';
    const invalidDetails = invalidItemIds.length ? ` Invalid point values: ${invalidItemIds.join(', ')}.` : '';

    return {
      valid: false,
      message: `Submission blocked: ${issueParts.join(' and ')}. Please complete the required MEAT answers before submitting.${missingDetails}${invalidDetails}`,
      missingItems,
      invalidItemIds,
      unansweredCount: missingItems.length,
    };
  }

  return {
    valid: true,
    message: 'Assessment ready for submission.',
    missingItems: [],
    invalidItemIds: [],
    unansweredCount: 0,
  };
}
  const reviewed = assessments.filter((assessment) => assessment.mpaId === mpaId && assessment.status === 'Reviewed');
  if (!reviewed.length) return null;

  return reviewed.reduce((latest, current) => {
    const latestKey = `${latest.assessmentDate || latest.createdAt || '0000-00-00'}|${latest.updatedAt || latest.createdAt || '1970-01-01T00:00:00.000Z'}`;
    const currentKey = `${current.assessmentDate || current.createdAt || '0000-00-00'}|${current.updatedAt || current.createdAt || '1970-01-01T00:00:00.000Z'}`;
    return currentKey > latestKey ? current as MeatAssessment : latest as MeatAssessment;
  }, reviewed[0] as MeatAssessment) as MeatAssessment;
}

export function isMeatAssessmentEditable(status: MeatAssessmentStatus | undefined): boolean {
  return status === 'Draft' || status === 'Returned';
}

export function isMeatAssessmentEditable(status: MeatAssessmentStatus | undefined): boolean {
  return status === 'Draft' || status === 'Returned';
}

export function getLatestReviewedMeatAssessment(
  assessments: Array<Pick<MeatAssessment, 'mpaId' | 'status' | 'assessmentDate' | 'updatedAt' | 'createdAt'>>,
  mpaId: string,
): MeatAssessment | null {
  const reviewed = assessments.filter((assessment) => assessment.mpaId === mpaId && assessment.status === 'Reviewed');
  if (!reviewed.length) return null;

  return reviewed.reduce((latest, current) => {
    const latestKey = `${latest.assessmentDate || latest.createdAt || '0000-00-00'}|${latest.updatedAt || latest.createdAt || '1970-01-01T00:00:00.000Z'}`;
    const currentKey = `${current.assessmentDate || current.createdAt || '0000-00-00'}|${current.updatedAt || current.createdAt || '1970-01-01T00:00:00.000Z'}`;
    return currentKey > latestKey ? current as MeatAssessment : latest as MeatAssessment;
  }, reviewed[0] as MeatAssessment) as MeatAssessment;
}

export function createEmptyMeatAnswers(): Record<string, MeatItemAnswer> {
  return MEAT_ITEMS.reduce((answers, item) => {
    answers[item.id] = { points: null, remarks: '' };
    return answers;
  }, {} as Record<string, MeatItemAnswer>);
}

export interface MeatSubmissionValidation {
  valid: boolean;
  message: string;
  missingItems: string[];
  invalidItemIds: string[];
  unansweredCount: number;
}

export function getMeatSubmissionValidation(
  answers: Record<string, MeatItemAnswer>,
  assessmentDate: string | null | undefined,
  establishmentDate: string | null | undefined,
): MeatSubmissionValidation {
  if (!assessmentDate) {
    return {
      valid: false,
      message: 'Evaluation Date is required before submitting the MEAT assessment.',
      missingItems: [],
      invalidItemIds: [],
      unansweredCount: 0,
    };
  }

  const ageEligibility = getMeatAgeEligibility(assessmentDate, establishmentDate);
  if (ageEligibility.unresolved) {
    return {
      valid: false,
      message: 'MPA establishment information is required before the Management Level can be determined.',
      missingItems: [],
      invalidItemIds: [],
      unansweredCount: 0,
    };
  }

  const missingItems: string[] = [];
  const invalidItemIds: string[] = [];

  for (const item of MEAT_ITEMS) {
    const value = answers[item.id]?.points;

    if (value === null || value === undefined) {
      missingItems.push(item.id);
      continue;
    }

    const validValues = item.allowablePoints === 3 ? [0, 3] : [0, 1];
    if (!validValues.includes(value)) {
      invalidItemIds.push(item.id);
    }
  }

  if (missingItems.length || invalidItemIds.length) {
    const issueParts: string[] = [];
    if (missingItems.length) {
      issueParts.push(`${missingItems.length} unanswered item${missingItems.length === 1 ? '' : 's'}`);
    }
    if (invalidItemIds.length) {
      issueParts.push(`${invalidItemIds.length} invalid point value${invalidItemIds.length === 1 ? '' : 's'}`);
    }

    const missingDetails = missingItems.length ? ` Unanswered items: ${missingItems.join(', ')}.` : '';
    const invalidDetails = invalidItemIds.length ? ` Invalid point values: ${invalidItemIds.join(', ')}.` : '';

    return {
      valid: false,
      message: `Submission blocked: ${issueParts.join(' and ')}. Please complete the required MEAT answers before submitting.${missingDetails}${invalidDetails}`,
      missingItems,
      invalidItemIds,
      unansweredCount: missingItems.length,
    };
  }

  return {
    valid: true,
    message: 'Assessment ready for submission.',
    missingItems: [],
    invalidItemIds: [],
    unansweredCount: 0,
  };
}
*/

export function countAnsweredMeatItems(
  assessment: Pick<MeatAssessment, 'answers'>,
  items: MeatItemDefinition[] = MEAT_ITEMS,
): { answered: number; total: number } {
  const total = items.length;
  const answered = items.filter((item) => assessment.answers[item.id]?.points !== null && assessment.answers[item.id]?.points !== undefined).length;
  return { answered, total };
}

export const MEAT_LEVEL_REQUIREMENTS = {
  level1: { minTotalScore: 20, minAgeYears: 1 },
  level2: { minTotalScore: 31, minAgeYears: 3 },
  level3: { minTotalScore: 47, minAgeYears: 5 },
  level4: { minTotalScore: 63, minAgeYears: 7 },
} as const;

export const MEAT_RATING_BOUNDARY_NOTE = 'Official MEAT guidance states <24 = Fair and 25-39 = Good, but exactly 24 points is ambiguous in the source form. This implementation explicitly marks 24 as unresolved instead of inventing a label.';

export const MEAT_RATING_RANGES = [
  { min: 0, max: 23, label: 'Fair' },
  { min: 25, max: 39, label: 'Good' },
  { min: 40, max: 61, label: 'Very Good' },
  { min: 62, max: 84, label: 'Excellent' },
] as const;

export const MEAT_FOCUS_ITEM_GROUPS: Record<MeatManagementFocus, { label: string; itemIds: string[]; maxPoints: number }> = {
  'management-plan': { label: 'Management Plan', itemIds: ['1.2.1', '1.2.2', '1.2.4', '3.1.1', '4.1.2'], maxPoints: 9 },
  'management-body': { label: 'Management Body', itemIds: ['1.2.3', '1.4.1', '1.4.2', '3.1.3', '3.1.6', '4.1.1', '4.1.4'], maxPoints: 11 },
  'legal-instrument': { label: 'Legal Instrument', itemIds: ['1.3.1', '1.3.2', '1.3.3'], maxPoints: 5 },
  'community-participation': { label: 'Community Participation', itemIds: ['1.1.1', '1.1.2'], maxPoints: 2 },
  financing: { label: 'Financing', itemIds: ['1.4.3', '2.1.6', '3.1.2', '3.1.9', '4.1.3', '4.1.11'], maxPoints: 12 },
  iec: { label: 'IEC', itemIds: ['1.4.4', '2.1.7', '2.1.8', '3.1.5', '4.1.7'], maxPoints: 7 },
  enforcement: { label: 'Enforcement', itemIds: ['1.4.5', '1.4.6', '2.1.1', '2.1.2', '2.1.3', '2.1.4', '2.1.5', '3.1.4', '3.1.10', '4.1.8'], maxPoints: 20 },
  'monitoring-evaluation': { label: 'Monitoring & Evaluation', itemIds: ['1.1.3', '1.4.7', '2.1.9', '3.1.7', '3.1.8', '3.1.11', '4.1.5', '4.1.6'], maxPoints: 16 },
  'site-development': { label: 'Site Development', itemIds: ['4.1.9', '4.1.10'], maxPoints: 2 },
} as const;

export type MeatOverallRating = 'Fair' | 'Good' | 'Very Good' | 'Excellent' | 'Unresolved (24)';

export interface MeatThresholdSummary {
  requiredCount: number;
  satisfiedCount: number;
  satisfied: boolean;
  unmetItemIds: string[];
}

export interface MeatAgeEligibility {
  establishmentDate: string | null;
  referenceDate: string | null;
  years: number | null;
  level1Satisfied: boolean;
  level2Satisfied: boolean;
  level3Satisfied: boolean;
  level4Satisfied: boolean;
  unresolved: boolean;
  reason: string;
}

export interface MeatScoringResult {
  level1Score: number;
  level2Score: number;
  level3Score: number;
  level4Score: number;
  totalCumulativeScore: number;
  overallRating: MeatOverallRating;
  ratingBoundaryNote: string;
  thresholdStatus: Record<'1' | '2' | '3' | '4', MeatThresholdSummary>;
  level1Satisfied: boolean;
  level2Satisfied: boolean;
  level3Satisfied: boolean;
  level4Satisfied: boolean;
  managementLevelAchieved: 'Under Establishment' | 'Established' | 'Strengthened' | 'Sustained' | 'Institutionalized';
  ageEligibility: MeatAgeEligibility;
  managementFocusScores: Record<string, { actual: number; max: number; percentage: number; itemIds: string[] }>;
  unansweredItemIds: string[];
}

export function getMeatItemPoints(answers: Record<string, MeatItemAnswer>, itemId: string): number {
  const value = answers[itemId]?.points;
  return value === null || value === undefined ? 0 : value;
}

export function getUnansweredMeatItemIds(
  answers: Record<string, MeatItemAnswer>,
  items: MeatItemDefinition[] = MEAT_ITEMS,
): string[] {
  return items.filter((item) => answers[item.id]?.points === null || answers[item.id]?.points === undefined).map((item) => item.id);
}

export function getMeatLevelRawScore(
  level: 1 | 2 | 3 | 4,
  answers: Record<string, MeatItemAnswer>,
  items: MeatItemDefinition[] = MEAT_ITEMS,
): number {
  return items
    .filter((item) => item.level === level)
    .reduce((sum, item) => sum + getMeatItemPoints(answers, item.id), 0);
}

export function getMeatThresholdSummary(
  level: 1 | 2 | 3 | 4,
  answers: Record<string, MeatItemAnswer>,
  catalog: MeatItemDefinition[] = MEAT_ITEMS,
): MeatThresholdSummary {
  const items = catalog.filter((item) => item.level === level && item.threshold);
  const unmetItemIds = items.filter((item) => getMeatItemPoints(answers, item.id) !== item.allowablePoints).map((item) => item.id);
  return {
    requiredCount: items.length,
    satisfiedCount: items.length - unmetItemIds.length,
    satisfied: unmetItemIds.length === 0,
    unmetItemIds,
  };
}

export function getMeatThresholdStatus(
  answers: Record<string, MeatItemAnswer>,
  items: MeatItemDefinition[] = MEAT_ITEMS,
): Record<'1' | '2' | '3' | '4', MeatThresholdSummary> {
  return {
    '1': getMeatThresholdSummary(1, answers, items),
    '2': getMeatThresholdSummary(2, answers, items),
    '3': getMeatThresholdSummary(3, answers, items),
    '4': getMeatThresholdSummary(4, answers, items),
  };
}

export function getMeatOverallRating(totalScore: number): MeatOverallRating {
  if (totalScore === 24) return 'Unresolved (24)';
  if (totalScore < 24) return 'Fair';
  if (totalScore <= 39) return 'Good';
  if (totalScore <= 61) return 'Very Good';
  return 'Excellent';
}

export function getMeatAgeEligibility(assessmentDate: string | null | undefined, establishmentDate: string | null | undefined): MeatAgeEligibility {
  if (!establishmentDate || !assessmentDate) {
    return {
      establishmentDate: establishmentDate ?? null,
      referenceDate: assessmentDate ?? null,
      years: null,
      level1Satisfied: false,
      level2Satisfied: false,
      level3Satisfied: false,
      level4Satisfied: false,
      unresolved: true,
      reason: 'Establishment date is missing; MPA age could not be calculated for level determination.',
    };
  }

  const start = new Date(establishmentDate);
  const end = new Date(assessmentDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return {
      establishmentDate,
      referenceDate: assessmentDate,
      years: null,
      level1Satisfied: false,
      level2Satisfied: false,
      level3Satisfied: false,
      level4Satisfied: false,
      unresolved: true,
      reason: 'Establishment date is invalid; MPA age could not be calculated for level determination.',
    };
  }

  const startYear = start.getFullYear();
  const endYear = end.getFullYear();
  let years = endYear - startYear;

  const startMonth = start.getMonth();
  const startDay = start.getDate();
  const endMonth = end.getMonth();
  const endDay = end.getDate();

  if (endMonth < startMonth || (endMonth === startMonth && endDay < startDay)) {
    years -= 1;
  }

  return {
    establishmentDate,
    referenceDate: assessmentDate,
    years,
    level1Satisfied: years >= 1,
    level2Satisfied: years >= 3,
    level3Satisfied: years >= 5,
    level4Satisfied: years >= 7,
    unresolved: false,
    reason: 'Age calculated from completed calendar years between the MPA establishment date and the assessment evaluation date.',
  };
}

export function calculateMeatManagementFocusScores(
  answers: Record<string, MeatItemAnswer>,
  items: MeatItemDefinition[] = MEAT_ITEMS,
): Record<string, { actual: number; max: number; percentage: number; itemIds: string[] }> {
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const entries = Object.entries(MEAT_FOCUS_ITEM_GROUPS).map(([focus, group]) => {
    const focusItems = group.itemIds.flatMap((itemId) => {
      const item = itemsById.get(itemId);
      return item ? [item] : [];
    });
    const itemIds = focusItems.map((item) => item.id);
    const actual = itemIds.reduce((sum, itemId) => sum + getMeatItemPoints(answers, itemId), 0);
    const max = focusItems.reduce((sum, item) => sum + item.allowablePoints, 0);
    const percentage = max === 0 ? 0 : (actual / max) * 100;
    return [focus, { actual, max, percentage, itemIds }];
  });

  return Object.fromEntries(entries);
}

export function evaluateMeatAssessment(
  answers: Record<string, MeatItemAnswer>,
  assessmentDate: string | null | undefined,
  establishmentDate: string | null | undefined,
  items: MeatItemDefinition[] = MEAT_ITEMS,
): MeatScoringResult {
  const thresholdStatus = getMeatThresholdStatus(answers, items);
  const level1Score = getMeatLevelRawScore(1, answers, items);
  const level2Score = getMeatLevelRawScore(2, answers, items);
  const level3Score = getMeatLevelRawScore(3, answers, items);
  const level4Score = getMeatLevelRawScore(4, answers, items);
  const totalCumulativeScore = level1Score + level2Score + level3Score + level4Score;
  const ageEligibility = getMeatAgeEligibility(assessmentDate, establishmentDate);

  const level1Satisfied = ageEligibility.level1Satisfied && level1Score >= MEAT_LEVEL_REQUIREMENTS.level1.minTotalScore && thresholdStatus['1'].satisfied;
  const level2Satisfied = level1Satisfied && ageEligibility.level2Satisfied && (level1Score + level2Score) >= MEAT_LEVEL_REQUIREMENTS.level2.minTotalScore && thresholdStatus['1'].satisfied && thresholdStatus['2'].satisfied;
  const level3Satisfied = level1Satisfied && level2Satisfied && ageEligibility.level3Satisfied && (level1Score + level2Score + level3Score) >= MEAT_LEVEL_REQUIREMENTS.level3.minTotalScore && thresholdStatus['1'].satisfied && thresholdStatus['2'].satisfied && thresholdStatus['3'].satisfied;
  const level4Satisfied = level1Satisfied && level2Satisfied && level3Satisfied && ageEligibility.level4Satisfied && totalCumulativeScore >= MEAT_LEVEL_REQUIREMENTS.level4.minTotalScore && thresholdStatus['1'].satisfied && thresholdStatus['2'].satisfied && thresholdStatus['3'].satisfied && thresholdStatus['4'].satisfied;

  let managementLevelAchieved: MeatScoringResult['managementLevelAchieved'] = 'Under Establishment';
  if (level4Satisfied) managementLevelAchieved = 'Institutionalized';
  else if (level3Satisfied) managementLevelAchieved = 'Sustained';
  else if (level2Satisfied) managementLevelAchieved = 'Strengthened';
  else if (level1Satisfied) managementLevelAchieved = 'Established';

  const overallRating = getMeatOverallRating(totalCumulativeScore);
  const managementFocusScores = calculateMeatManagementFocusScores(answers, items);

  return {
    level1Score,
    level2Score,
    level3Score,
    level4Score,
    totalCumulativeScore,
    overallRating,
    ratingBoundaryNote: MEAT_RATING_BOUNDARY_NOTE,
    thresholdStatus,
    level1Satisfied,
    level2Satisfied,
    level3Satisfied,
    level4Satisfied,
    managementLevelAchieved,
    ageEligibility,
    managementFocusScores,
    unansweredItemIds: getUnansweredMeatItemIds(answers, items),
  };
}

export function getMeatAssessmentSummaryForDisplay(answers: Record<string, MeatItemAnswer>, assessmentDate: string | null | undefined, establishmentDate: string | null | undefined) {
  return evaluateMeatAssessment(answers, assessmentDate, establishmentDate);
}
