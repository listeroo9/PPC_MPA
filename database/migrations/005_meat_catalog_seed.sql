-- Phase 12F: seed the fixed MPA MEAT 2011 reference catalog.
-- Existing official rows are immutable here: mismatches abort instead of being overwritten.
BEGIN;

CREATE TEMP TABLE expected_meat_items (
  item_code varchar(16) PRIMARY KEY,
  level_number integer NOT NULL,
  section_code varchar(16) NOT NULL,
  title text NOT NULL,
  guide_question text NOT NULL,
  verification_guidance text NOT NULL,
  max_points smallint NOT NULL,
  is_threshold boolean NOT NULL,
  sequence_number integer NOT NULL UNIQUE
) ON COMMIT DROP;

INSERT INTO expected_meat_items VALUES
('1.1.1', 1, '1.1', 'MPA concept explained to stakeholders', 'Was the MPA concept, objectives, and expected benefits explained to community members and other stakeholders before establishment?', 'Consultation or IEC minutes, attendance sheets, photographs.', 1, false, 1),
('1.1.2', 1, '1.1', 'MPA accepted and approved by the community or local government', 'Did the community or the local government formally accept and approve the establishment of the MPA?', 'Community resolution, barangay or municipal resolution, public hearing records.', 1, false, 2),
('1.1.3', 1, '1.1', 'Baseline assessment conducted', 'Was a biophysical and/or socioeconomic baseline assessment conducted before or at MPA establishment?', 'Baseline assessment report, monitoring data, maps.', 3, true, 3),
('1.2.1', 1, '1.2', 'Management Plan drafted', 'Has a management plan for the MPA been drafted?', 'Draft management plan document.', 1, false, 4),
('1.2.2', 1, '1.2', 'MPA plan prepared in a consultative and participatory manner', 'Was the management plan prepared with the participation of stakeholders and the community?', 'Workshop minutes, consultation records, stakeholder lists.', 1, false, 5),
('1.2.3', 1, '1.2', 'Functions of MPA management body explained through IEC', 'Were the roles and functions of the MPA management body explained to the public through information, education, and communication (IEC) activities?', 'IEC materials, posters, media records, IEC activity reports.', 1, false, 6),
('1.2.4', 1, '1.2', 'Management Plan adopted', 'Has the MPA management plan been formally adopted by the appropriate authority?', 'Adopted management plan, adoption resolution.', 3, true, 7),
('1.3.1', 1, '1.3', 'Legal instrument declaring the MPA has been drafted', 'Has a legal instrument (e.g., an ordinance) declaring the MPA been drafted?', 'Draft ordinance or legal instrument.', 1, false, 8),
('1.3.2', 1, '1.3', 'Consultations on legal instrument with stakeholders conducted', 'Were consultations with stakeholders conducted on the draft legal instrument?', 'Public hearing records, consultation minutes.', 1, false, 9),
('1.3.3', 1, '1.3', 'Legal instrument approved', 'Has the legal instrument declaring the MPA been approved and enacted?', 'Approved ordinance or legal instrument, official records.', 3, true, 10),
('1.4.1', 1, '1.4', 'Management body determined and identified', 'Has a management body responsible for the MPA been determined and its members identified?', 'Management body list, appointment documents.', 1, false, 11),
('1.4.2', 1, '1.4', 'Management body formed and roles clarified', 'Has the management body been formally formed and its roles and responsibilities clarified?', 'Formation resolution, terms of reference, organizational structure.', 3, true, 12),
('1.4.3', 1, '1.4', 'Budget allocated for at least one year', 'Has a budget been allocated for MPA management activities for at least one year?', 'Approved budget, financial statements, LGU budget allocation.', 3, true, 13),
('1.4.4', 1, '1.4', 'IEC activities coordinated by the management body', 'Are IEC activities for the MPA coordinated by the management body?', 'IEC activity reports, coordination meeting minutes.', 1, false, 14),
('1.4.5', 1, '1.4', 'MPA boundaries delineated', 'Have the MPA boundaries been delineated and marked (e.g., buoys, markers, maps)?', 'Boundary maps, marker/buoy records, photographs.', 1, false, 15),
('1.4.6', 1, '1.4', 'MPA enforcers identified', 'Have enforcers (e.g., rangers, fish wardens, bantay dagat) been identified for the MPA?', 'Enforcer list, designation orders, training records.', 1, false, 16),
('1.4.7', 1, '1.4', 'Biophysical monitoring activities coordinated by the management body', 'Are biophysical monitoring activities coordinated by the management body?', 'Monitoring plans, monitoring reports.', 1, false, 17),
('2.1.1', 2, '2.1', 'Enforcement plan, or its equivalent, in place', 'Is an enforcement plan or equivalent arrangement in place for the MPA?', 'Enforcement plan, patrol schedule, MOU with enforcement agencies.', 1, false, 18),
('2.1.2', 2, '2.1', 'Marine enforcement group trained', 'Has the marine enforcement group received training?', 'Training certificates, training reports.', 1, false, 19),
('2.1.3', 2, '2.1', 'Patrolling and surveillance conducted regularly', 'Are patrolling and surveillance activities conducted regularly in the MPA?', 'Patrol logs, surveillance reports, duty rosters.', 3, true, 20),
('2.1.4', 2, '2.1', 'Violations documented', 'Are violations of MPA rules documented?', 'Violation records, incident reports, photographs.', 3, true, 21),
('2.1.5', 2, '2.1', 'Cases filed or violators penalized', 'Have cases been filed or violators penalized for violations in the MPA?', 'Case files, penalty records, court documents.', 3, true, 22),
('2.1.6', 2, '2.1', 'Funds accessed and used', 'Have funds been accessed and used for MPA management activities?', 'Financial statements, disbursement records.', 1, false, 23),
('2.1.7', 2, '2.1', 'Infrastructures maintained', 'Are MPA infrastructures (markers, patrol posts, facilities) maintained?', 'Maintenance records, photographs.', 1, false, 24),
('2.1.8', 2, '2.1', 'IEC program conducted to sustain public awareness and compliance', 'Is an IEC program conducted to sustain public awareness and compliance?', 'IEC activity reports, materials, media records.', 1, false, 25),
('2.1.9', 2, '2.1', 'Participatory biophysical monitoring in the last 3 years', 'Has participatory biophysical monitoring been conducted in the last 3 years?', 'Monitoring reports, community monitoring records.', 1, false, 26),
('3.1.1', 3, '3.1', 'Management plan and ordinance reviewed and updated', 'Have the management plan and ordinance been reviewed and updated as needed?', 'Updated plan/ordinance, review meeting minutes.', 1, false, 27),
('3.1.2', 3, '3.1', 'Funds generated or accessed for last 2 years', 'Have funds been generated or accessed for the MPA during the last two years?', 'Financial statements, funding agreements.', 3, true, 28),
('3.1.3', 3, '3.1', 'Management body able to supervise management activities of the MPA and access technical assistance, if necessary', 'Is the management body able to supervise MPA management activities and access technical assistance when necessary?', 'Supervision records, technical assistance reports.', 1, false, 29),
('3.1.4', 3, '3.1', 'Enforcement system fully operational in the last five consecutive years', 'Has the enforcement system been fully operational during the last five consecutive years?', 'Patrol logs, enforcement records covering five years.', 3, true, 30),
('3.1.5', 3, '3.1', 'IEC program enhanced', 'Has the IEC program been enhanced or expanded?', 'Updated IEC materials, enhanced program reports.', 1, false, 31),
('3.1.6', 3, '3.1', 'Performance monitoring of the management body conducted regularly', 'Is performance monitoring of the management body conducted regularly?', 'Performance reports, evaluation minutes.', 3, true, 32),
('3.1.7', 3, '3.1', 'Regular participatory monitoring conducted', 'Is regular participatory monitoring conducted with community involvement?', 'Monitoring reports, community participation records.', 3, true, 33),
('3.1.8', 3, '3.1', 'Socioeconomic monitoring conducted regularly', 'Is socioeconomic monitoring conducted regularly?', 'Socioeconomic survey reports.', 1, false, 34),
('3.1.9', 3, '3.1', 'Sustainable financing strategy established', 'Has a sustainable financing strategy been established for the MPA?', 'Financing strategy document, revenue records.', 1, false, 35),
('3.1.10', 3, '3.1', 'Violators prosecuted and sanctioned', 'Have violators been prosecuted and sanctioned in accordance with the law?', 'Prosecution records, sanction records, court outcomes.', 3, true, 36),
('3.1.11', 3, '3.1', 'Feedback system in place', 'Is a feedback system in place for stakeholders to provide input on MPA management?', 'Feedback records, complaint or suggestion logs.', 1, false, 37),
('4.1.1', 4, '4.1', 'Political support from the provincial council or LGUs', 'Is there continuing political support from the provincial council or local government units?', 'Council resolutions, LGU commitments.', 1, false, 38),
('4.1.2', 4, '4.1', 'MPA management plan incorporated in broader development plans', 'Is the MPA management plan incorporated into broader development plans (e.g., the municipal development plan)?', 'Development plan references, planning documents.', 3, true, 39),
('4.1.3', 4, '4.1', 'Management body capable of outsourcing funds', 'Is the management body capable of outsourcing or sourcing external funds?', 'Grant agreements, funding proposals, external funding records.', 1, false, 40),
('4.1.4', 4, '4.1', 'Coordination with LGUs and other groups clearly defined and formalized', 'Is coordination with LGUs and other groups clearly defined and formalized?', 'MOUs, coordination agreements, meeting minutes.', 1, false, 41),
('4.1.5', 4, '4.1', 'Ecological and socioeconomic impact assessment conducted', 'Has an ecological and socioeconomic impact assessment of the MPA been conducted?', 'Impact assessment report.', 3, true, 42),
('4.1.6', 4, '4.1', 'Performance monitoring and evaluation system linked to an incentive system', 'Is the performance monitoring and evaluation system linked to an incentive system?', 'M&E system documents, incentive program records.', 3, true, 43),
('4.1.7', 4, '4.1', 'IEC sustained over seven years', 'Has the IEC program been sustained over at least seven years?', 'IEC program records covering seven years.', 3, true, 44),
('4.1.8', 4, '4.1', 'Management body can adjudicate certain cases', 'Can the management body adjudicate or resolve certain cases related to the MPA?', 'Adjudication rules, case resolution records.', 1, false, 45),
('4.1.9', 4, '4.1', 'Expansion strategies or resource enhancement programs initiated', 'Have expansion strategies or resource enhancement programs been initiated (e.g., MPA expansion, artificial reefs, restocking)?', 'Expansion plans, enhancement program reports.', 1, false, 46),
('4.1.10', 4, '4.1', 'Support facilities constructed', 'Have support facilities been constructed (e.g., ranger stations, mooring buoys, information centers)?', 'Construction records, photographs, asset lists.', 1, false, 47),
('4.1.11', 4, '4.1', 'MPA financially self-sustaining in the last seven (7) consecutive years', 'Has the MPA been financially self-sustaining during the last seven consecutive years?', 'Financial statements, revenue and expenditure records.', 3, true, 48);

DO $$
DECLARE
  conflict_codes text;
BEGIN
  IF (SELECT count(*) FROM expected_meat_items) <> 48 THEN
    RAISE EXCEPTION 'Expected MEAT catalog manifest must contain exactly 48 rows.';
  END IF;

  SELECT string_agg(expected.item_code, ', ' ORDER BY expected.item_code)
    INTO conflict_codes
  FROM expected_meat_items AS expected
  JOIN meat_items AS existing USING (item_code)
  WHERE ROW(existing.level_number, existing.section_code, existing.title,
            existing.guide_question, existing.verification_guidance,
            existing.max_points, existing.is_threshold, existing.sequence_number)
        IS DISTINCT FROM
        ROW(expected.level_number, expected.section_code, expected.title,
            expected.guide_question, expected.verification_guidance,
            expected.max_points, expected.is_threshold, expected.sequence_number);
  IF conflict_codes IS NOT NULL THEN
    RAISE EXCEPTION 'Existing MEAT catalog rows conflict with the official manifest: %', conflict_codes;
  END IF;

  SELECT string_agg(existing.item_code, ', ' ORDER BY existing.item_code)
    INTO conflict_codes
  FROM meat_items AS existing
  JOIN expected_meat_items AS expected
    ON expected.sequence_number = existing.sequence_number
   AND expected.item_code <> existing.item_code;
  IF conflict_codes IS NOT NULL THEN
    RAISE EXCEPTION 'Existing MEAT sequence numbers conflict with the official manifest: %', conflict_codes;
  END IF;

  IF EXISTS (
    SELECT 1 FROM meat_items AS existing
    WHERE NOT EXISTS (
      SELECT 1 FROM expected_meat_items AS expected
      WHERE expected.item_code = existing.item_code
    )
  ) THEN
    RAISE EXCEPTION 'Unexpected MEAT catalog rows exist; refusing to alter the official catalog.';
  END IF;
END $$;

INSERT INTO meat_items (
  item_code, level_number, section_code, title, guide_question,
  verification_guidance, max_points, is_threshold, sequence_number
)
SELECT item_code, level_number, section_code, title, guide_question,
       verification_guidance, max_points, is_threshold, sequence_number
FROM expected_meat_items
WHERE NOT EXISTS (
  SELECT 1 FROM meat_items AS existing
  WHERE existing.item_code = expected_meat_items.item_code
);

COMMIT;
