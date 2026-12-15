# Flowchart Consistency Investigation and Manuscript Handover

Revised 2026-12-04. **Finalized 2026-12-04** as the closing record of the flowchart consistency work (Section 0). Scope: FC-00 to FC-14, including FC-01a, FC-01b and FC-01c, compared with the source code at `297d88f`.

This report consolidates two investigations:

- the **first investigation** (2026-12-01, against `3aee7d8`);
- the **post-revision investigation** (2026-12-04, against `297d88f`), after ten commits of functional corrections and IT expert usability improvements.

Findings of the first investigation that still apply are kept with their **original identifiers** (8-A, 9-B and so on). New findings use **N-identifiers** (N4-1 and so on). The developer's accepted decisions are recorded in Section 9.

No diagram, application file or manuscript was changed by either investigation. The accepted diagram revisions were made afterwards, one diagram at a time, and are recorded in Section 0. Sections 1–11 are kept as the investigation record; where they describe a revision as still needed, Section 0 gives the final treatment. "KB" means [PPC_MPA_COMPLETE_SYSTEM_KNOWLEDGE_BASE.md](../PPC_MPA_COMPLETE_SYSTEM_KNOWLEDGE_BASE.md); its sections are referenced, not repeated.

**Contents:** 0 Final status · 1 Baseline · 2 Revision matrix · 3 Confirmed discrepancies · 4 Source references · 5 Recommended corrections · 6 Suggested node wording · 7 Diagram or manuscript · 8 Order of work · 9 Decisions · 10 Manuscript checklist · 11 Continuation guide

---

## 0. Final status (closure, 2026-12-04)

**The flowchart consistency work is complete.** All 15 flowchart groups (FC-00 to FC-14, with FC-01a, FC-01b and both sheets of FC-01c in the authentication group) were reviewed by the developer, with ChatGPT, against this report. Every planned diagram revision was made and accepted. **No mandatory diagram revision remains outstanding.**

### 0.1 Status levels used in this section

| Level | Meaning | Evidence |
|---|---|---|
| 1. Diagram revised and accepted | Mermaid source and the three rendered outputs changed; accepted by the developer after review | Repository files (this commit) |
| 2. Manuscript wording prepared or reviewed | Wording prepared in this report (6.9, 10) or in the developer's review conversations | This report; developer report |
| 3. Manuscript insertion confirmed | The developer explicitly stated that the wording is in the manuscript (FC-12 only) | Developer statement only |
| 4. Production status | Deployment or acceptance of application releases | Section 1; KB 20 |

The manuscript is maintained in Google Docs by the developer. **Claude did not inspect or edit the manuscript.** Completing the flowchart review does not by itself confirm that every manuscript revision has been inserted. The diagram work changed documentation only; it changed no application behaviour and says nothing about production status.

### 0.2 Final accepted treatment

Figure numbers are those supplied by the developer at closure; they do not change any existing figure assignment (O7).

| Figure | Flowchart | Final treatment | Diagram | Manuscript |
|---|---|---|---|---|
| 3.3 | FC-00 Overall System | Diagram revised; manuscript revisions prepared | Revised | Prepared |
| 3.4a | FC-01a Session Restoration | Retained | Unchanged | — |
| 3.4b | FC-01b Login and Verification | Diagram revised; manuscript wording corrected | Revised | Recorded as corrected in the developer's final matrix |
| 3.4c | FC-01c Authorized Access, Renewal and Logout | Both sheets retained | Unchanged | — |
| 3.5 | FC-02 Staff Proposal and Administrative Approval | Diagram revised; manuscript revisions prepared | Revised | Prepared |
| 3.6 | FC-03 MPA Record and Spatial Boundary Management | Diagram revised; manuscript revisions prepared | Revised | Prepared |
| 3.7 | FC-04 Ordinance Management | Diagram revised; manuscript revisions prepared | Revised | Prepared |
| 3.8 | FC-05 Field Incident Reporting and Review | Diagram retained; manuscript clarification | Unchanged | Clarification prepared |
| 3.9 | FC-06 MPA Management Effectiveness Assessment | Diagram retained; manuscript clarification | Unchanged | Clarification prepared |
| 3.10 | FC-07 Researcher Access Request and Credential Issuance | Diagram revised; manuscript revisions prepared | Revised | Prepared |
| 3.11 | FC-08 Researcher API Request Authorization | Major structural revision; manuscript explanation and six-dataset eligibility table prepared | Revised (structural) | Prepared, with table (5.2) |
| 3.12 | FC-09 Public Information Access | Partial structural revision; manuscript revisions prepared | Revised (partial structural) | Prepared |
| 3.13 | FC-10 Protected Authority | Existing diagram and manuscript retained | Unchanged | Retained |
| 3.14 | FC-11 Ecosystem Inventory and Verification | Diagram retained; optional manuscript clarification prepared | Unchanged | Optional clarification prepared |
| 3.15 | FC-12 Admin User Account Management | Diagram cross-reference revised; developer confirms manuscript corrections applied | Revised (cross-reference) | Five cross-reference corrections applied (developer-confirmed) |
| 3.16 | FC-13 Boundary Version Lifecycle | Diagram retained; minor manuscript clarification prepared | Unchanged | Clarification prepared |
| 3.17 | FC-14 Research Credential Rotation and Revocation | Existing diagram and manuscript retained | Unchanged | Retained |
| — | FC-01 User Authentication (original) | **Superseded** by FC-01a to FC-01c; kept as historical documentation only | Unchanged | Not a current manuscript figure |

**Counts**

- 15 flowchart groups reviewed.
- 9 diagrams revised in this revision cycle: FC-00, FC-01b, FC-02, FC-03, FC-04, FC-07, FC-08, FC-09 and FC-12.
- 36 changed diagram files: for each of the nine, one Mermaid source, one SVG, one standard PNG and one Google Docs PNG.
- 6 flowchart groups retained without diagram changes: FC-05, FC-06, FC-10, FC-11, FC-13 and FC-14.
- Within the authentication group, FC-01a and both FC-01c sheets are also retained unchanged; only FC-01b was revised.
- The superseded FC-01 is unchanged and kept as history.

### 0.3 Accepted diagram changes

**FC-00 Overall System (Figure 3.3)** — resolves 0-A, 0-B, 0-C.
- The superseded FC-1 reference now reads FC-1a to FC-1c.
- New subprocess "FC-12 Admin user account management"; system settings and audit logs are a separate box.
- Only protected actions on Admin accounts pass from FC-12 to FC-10.
- The three principal access paths (Admin and Staff, public, researcher) are preserved.
- No FC-14, Analytics and Reports, or Activity Icon Management box (O6, O3, D9).
- The outdated "Batch 2" comment was removed.

**FC-01b Login and Verification (Figure 3.4b)** — resolves N1b-1 (D2).
- "Enter email and password; accept terms" became "Enter email and password".
- The agreement checkbox was removed from the application; the Terms and Conditions and Privacy Policy notice remains and is explained in prose.
- All authentication, verification, retry and session-issuance steps are unchanged. FC-01a and both FC-01c sheets are retained without modification.

**FC-02 Staff Proposal and Administrative Approval (Figure 3.5)** — resolves N2-1 (D3).
- Four label changes: "Show validation errors or required confirmation"; edge "Revise or confirm"; "Does the change require public visibility or legal-impact confirmation?"; "Admin confirms the applicable public or legal impact?".
- The independent revalidation stage is preserved.
- Confirmation never overrides a validation failure that cannot be confirmed.
- Where legal-impact confirmation is required at approval, the reviewing Admin confirms independently of the requester's earlier acknowledgement.
- A refused approval may leave the request Pending.

**FC-03 MPA Record and Spatial Boundary Management (Figure 3.6)** — resolves 3-A, 3-B, N3-1 (D4).
- New-record input includes the required legal-basis information and spatial components; the MPA establishment date is optional at registration.
- New decision "Coordinates provided?", leading to the process "Continue without geometry".
- Source-only boundary information is distinguished from the complete absence of boundary information. No boundary version is created only when geometry, coordinate source-reference text and declared area are all absent; a declared area alone may produce a boundary version without geometry. The outcome "No boundary change or version created" is preserved.
- Public boundary display follows the FC-09 publication rules.
- Accepted presentation characteristic: one minor edge crossing that Mermaid's layout would not remove. It is not a functional issue.

**FC-04 Ordinance Management (Figure 3.7)** — resolves 4-A, 4-B, N4-1, N4-2, N4-3 (D5, D6).
- Registration, correction and legal-relationship input labels updated, including optional activity icons and the custom-icon assignment requirements.
- Enacted and Effectivity can be corrected; Adoption and Approval dates are not editable through the correction workflow. An ordinance's own legal dates are distinct from the relationship's effective date.
- The checks box includes the effective-date floor and the legal-date correction integrity checks.
- One generalized confirmation decision covers confirmable ordinance-number warnings and assessed legal-impact warnings, with explicit confirmation and decline outcomes. Non-confirmable validation failures cannot be overridden; confirmation requires a fresh server-side reassessment.
- The Admin-only deletion workflow is preserved.

**FC-07 Researcher Access Request and Credential Issuance (Figure 3.10)** — resolves 7-A, 7-B.
- MPA-only terminology generalized to dataset and record scopes.
- The premature "Researcher's choice?" decision was removed; the claim is validated before matched-record acceptance or decline.
- Explicit decline exists only for a valid claim with matched records awaiting confirmation; declining revokes the grant and invalidates live claims. Inactivity does not decline the grant.
- Opening the claim page does not issue a credential; issuance needs the explicit claim action and the server checks. Final edge label: "No: researcher claims access".
- Eligible claim-link reissuance and one-time credential presentation are preserved.

**FC-08 Researcher API Request Authorization (Figure 3.11)** — resolves 8-A to 8-F (D8, O1, O2).
- One sheet, in this order: credential kept out of the web address; network-address request limit before authentication; credential and grant validity; effective datasets as the intersection of credential and grant; credential-specific request limit after authentication; read-only operation; "List filter valid, if applicable?".
- Dataset-specific selection of eligible records within the approved grant; separate list and single-record outcomes; successful empty lists; the same generic "not found" for inaccessible individual records; temporary unavailability of the request-limit service.
- Failures before authentication end unlogged; outcomes after authentication are normally logged (a logging failure does not change the response).
- The six-dataset eligibility table (5.2) is prepared for the manuscript beside the figure, not drawn in the diagram. The public-map and Researcher API boundary rules stay distinct (5.2). The own-access-summary exception (5.1) and the rate-limit defaults (KB 13.4) are preserved.
- Accepted presentation characteristic: one edge crossing.

**FC-09 Public Information Access (Figure 3.12)** — resolves 9-A to 9-D, 9-F and N9-1; 9-E by prose (D7, O4).
- The public MPA information setting is checked at the publication stage; disabling MPA publication is distinct from hiding individual sections.
- MPA lifecycle eligibility: active and not archived.
- Boundaries are resolved per component: eligible Current, then the newest eligible Historical version, keeping the compatibility rule for versions with no recorded verification state. Final legacy label: "Only if no boundary versions exist: use eligible legacy geometry as labelled fallback". Every applicable active main component needs an eligible boundary.
- Excluding one MPA is distinct from ending the visitor's session.
- Map display by classification or by MEAT rating; independent ecosystem disclosure; calculable Reviewed results distinguished from absent assessments and uncalculable results; public assessment date and age withheld unless enabled.
- Approved, non-archived incident summaries; independent ordinance disclosure; governing ordinance and amendment information kept separate; official reporting guidance with no anonymous incident submission.
- Temporary retrieval failures are manuscript prose, not diagram branches (O4).
- Presentation adjustment: the "Server publication rules" group title is shifted left by an embedded style rule so that the incoming arrow does not cross it.

**FC-12 Admin User Account Management (Figure 3.15)** — completes decision O5.
- "FC-1 Login and role-based access at the next sign-in" became "FC-1a to FC-1c Authentication and session handling at next sign-in".
- All account-management, administrative reset, Protected Authority, last-usable-Admin, session revocation, emergency recovery, suspension and audit steps are unchanged.
- The developer confirmed that the five corresponding manuscript cross-reference corrections were applied.
- **Decision-reference correction:** this change implements **O5** (FC-00 and FC-12 references to FC-01a–c). The FC-12 revision request cited O6; O6 is the FC-00 scope decision excluding FC-14 and Analytics boxes. The decisions themselves are unchanged. The diagrams use the label form "FC-1a to FC-1c"; O5's "FC-01a–c" names the same diagrams.

### 0.4 Retained diagrams and manuscript-only clarifications

- **FC-05 (retained; N5-1, D8).** Clarify: drafts may be saved incomplete on purpose; on formal submission the browser checks the submission requirements before any save or submit request, with guided highlighting, inline messages and focus; the server validates again and is authoritative; the review and operational lifecycle is unchanged.
- **FC-06 (retained).** 48 items; maximum total cumulative score 84; a zero-point response is an answered item. Level 4 needs a total of at least 63, Level 3 satisfied, the applicable threshold items at full points and an MPA age of at least seven years. **63 is not the maximum score or the denominator.** The establishment date is required for submission and review; scoring is calculated by the backend; public display follows MPA eligibility and the assessment-date setting; a missing assessment is distinct from an uncalculable result; eligible historical Reviewed assessments are available through the Researcher API; Analytics & Reports uses the backend-calculated results.
- **FC-10 (retained).** Diagram and manuscript retained; no Protected Authority workflow change was required.
- **FC-11 (retained; optional clarification).** Authenticated inventory access, authorized retrieval of eligible Verified records through the Researcher API, and public ecosystem coverage values not currently available through the public data service are distinct. Records of archived MPAs remain eligible for research where the dataset rules allow.
- **FC-13 (retained; minor clarification).** An unsuccessful approval attempt may leave a boundary version Pending under FC-02 until a final administrative outcome. Lifecycle designation (Current, Historical and so on) is distinct from verification status. The Researcher API returns only **Current and Verified** boundaries (5.2); do not weaken this to "verified boundaries".
- **FC-14 (retained).** Direct administrative issuance, inspection, rotation without extending expiry or widening access, individual credential revocation, grant-wide dataset revocation, enforcement through FC-08, and audit logging. No new diagram or application change is required.
- **Activity Icon Management.** A dedicated diagram remains deferred (O3); prose only (KB 7.4).

### 0.5 Resolution of findings

| Finding | Resolution |
|---|---|
| N1b-1 | FC-01b revised |
| N2-1 | FC-02 revised |
| N3-1, 3-A, 3-B | FC-03 revised |
| N4-1, N4-2, N4-3, 4-A, 4-B | FC-04 revised |
| N5-1 | Manuscript only; FC-05 retained |
| 8-A to 8-F | FC-08 restructured; 8-B and 8-E also covered by the header comment and the manuscript eligibility table |
| 9-A, 9-B, 9-C, 9-D, 9-F, N9-1 | FC-09 revised (9-C in the header comment) |
| 9-E | Manuscript prose (O4) |
| 7-A, 7-B | FC-07 revised |
| 0-A, 0-B, 0-C | FC-00 revised |
| FC-12 reference (O5) | FC-12 revised |

Every finding in Section 3 is resolved by a diagram revision or by accepted manuscript prose. The rows in Sections 3, 5 and 6 keep their original wording as the investigation record; Section 6 wording was the suggestion, and the Mermaid files hold the accepted final labels.

### 0.6 Remaining limitations (not resolved by this work)

- **Presentation:** the accepted single edge crossings in FC-03 and FC-08. The FC-09 group-title shift is an embedded SVG style rule: viewers that ignore embedded styling may show the title centred, while both PNGs already include the adjustment. SVG labels are HTML (foreignObject) and may render blank in Word, LibreOffice or Inkscape; use the PNGs for the manuscript.
- **Manuscript:** only the five FC-12 cross-reference corrections are explicitly developer-confirmed as applied; the developer's matrix records the FC-01b wording as corrected. Insertion of the other prepared wording into the Google Docs manuscript has not been confirmed to Claude.
- **Researcher API:** whether request limits identify the client's network address correctly behind the production reverse proxy is **unverified**; it is a limitation, not a confirmed application defect (KB 19.3, 24).
- **Application and production:** the application limitations, deferred IT expert recommendations, known historical test failures, the outstanding full regression and the provisional reading of the "API Name" feedback (O9) are unchanged (KB 24). Production status is unchanged: last documented deployment `56f2b31`; releases up to `1aae6b3` developer-confirmed in production; `aa41997`, `5721f92`, `471537d` and `297d88f` not confirmed, and the API must be deployed before the frontend for them, followed by the production checks in KB 19.3 and 22.4. Nothing here is evidence of deployment.

### 0.7 Post-closure terminology and map-mode correction (2026-12-13)

A limited documentation correction after the system polishing cycle (POL-01 to POL-06, application commit `71957b5`). No other diagram was reopened and no new consistency investigation was made.

| Diagram | Change | Files |
|---|---|---|
| FC-00 (Figure 3.3) | Branch label "Public visitor" → "Public User"; end node "visitor leaves" → "Public User leaves" | `.mmd`, SVG, PNG, Google Docs PNG |
| FC-09 (Figure 3.12) | "Visitor"/"visitor" → "Public User" (start, open map, select MPA, end, header comment). Map node now reads "Show MPA on map, coloured by the selected mode: Component Type (default), MPA Classification, or Management Effectiveness (latest Reviewed MEAT result, where available)", replacing "by classification or latest Reviewed MEAT rating" (POL-02) | `.mmd`, SVG, PNG, Google Docs PNG |

- Structure and logic are unchanged: same nodes, edges, decisions and order. FC-00's size is unchanged; FC-09 grew from 4,477 to 4,573 units tall because the map node wraps to more lines. The FC-09 group-title adjustment still clears the incoming arrow.
- Rendering used Mermaid 11.4.1 in Chromium with the original output conventions. Before the edit, the renderer reproduced the committed FC-00 and FC-09 SVG, PNG and Google Docs PNG files byte for byte. The one-off render script was kept outside the repository.
- Participant names now follow the knowledge base: Administrator, Staff, Public User, Researcher. Other diagrams still use "Admin" as the short form of Administrator, which the knowledge base accepts.
- Manuscript: the figure text for 3.3 and 3.12 should be updated to match; insertion is not confirmed to Claude.

### 0.8 Post-closure MEAT lifecycle revision of FC-06 (2026-12-15)

A functional revision for the MEAT assessment lifecycle (Active/Inactive, migration 020; knowledge base 11.7). No other diagram was reopened and no new consistency investigation was made. **Not committed** at the time of writing; it belongs to the same uncommitted change set as the application work.

| Diagram | Change | Files |
|---|---|---|
| FC-06 (Figure 3.9) | New Administrator lane: start "Admin opens an assessment (any status)" → "Choose Deactivate or Reactivate; enter reason (required)" → server check (active Admin, reason given, not already in the requested state) → refused, **Inactive** (workflow status unchanged; recorded, audited, Staff notified; read-only history; the next active Reviewed assessment becomes the shown result) or **Active** (original workflow status kept, no re-review). Existing nodes: the save, submission check and review re-check now require the assessment to be Active; the publication decision reads "latest active Reviewed assessment … (by assessment date, then review time)"; the history node reads "earlier or Inactive record"; the FC-8 node reads "active Reviewed assessments only"; header comment explains the lifecycle | `.mmd`, SVG, PNG, Google Docs PNG |

- The Staff/Admin workflow keeps its nodes, edges and order. The new lane is a separate start-to-end path, so Mermaid places it beside the main flow; the diagram grew from 1,379 × 3,216 to 2,133 × 3,839 units (PNG 8,532 × 15,360; Google Docs PNG 3,648 × 6,567, 23.96 MP). Text checked at Google Docs resolution: legible and not clipped.
- Rendering used Mermaid 11.4.1 in Chromium with the original conventions (one-off script outside the repository, adapted from `docs/erd/tools/render-erd.mjs`). Before the edit it reproduced the committed FC-06 PNG byte for byte and the SVG apart from Mermaid's internal node counters; the Google Docs PNG differs by a few pixels between renders, as noted in Section 11.
- Manuscript: the text for Figure 3.9 needs a sentence on the lifecycle (Administrator only, reason required, workflow status unchanged, Inactive excluded from public, report and research results). Not prepared or inserted.

---

## 1. Baseline

| Item | Value |
|---|---|
| Branch | `backup/before-rollback` |
| Code investigated | `297d88f` (2026-12-03), committed and pushed |
| Earlier investigation | `3aee7d8` (2026-12-01) |
| Last deployment documented in repository or evidence records | `56f2b31` on API and frontend (developer-confirmed, 2026-12-01) |
| Last developer-reported production acceptance | Releases up to `1aae6b3`: `0f64386` (contains `54bc756`), `1b30cdb`, `cc71d75`, `6010d63`, `1aae6b3`. Reported by the developer outside the Claude records; not independently verified; dates and per-service commits not recorded (KB 20) |
| Production acceptance not confirmed | `aa41997`, `5721f92`, `471537d`, `297d88f` |
| Diagram sources | 19 Mermaid files in `docs/flowcharts/`, last changed `25fd3ad` (2026-11-30) at the time of the investigation. Nine were revised at closure (Section 0) |
| Manuscript | Not in the repository. Manuscript items below name topics to check, not sentences known to be wrong |

Commits that created the current diagrams:

| Commit | Date | Diagrams |
|---|---|---|
| `b86de20` | 2026-11-27 | FC-00 to FC-11, first versions |
| `52540ff` | 2026-11-28 | FC-12 to FC-14 |
| `7e2841e` | 2026-11-29 | FC-04 and FC-09 updated |
| `25fd3ad` | 2026-11-30 | FC-01a, FC-01b, FC-01c |

**Commits after the first investigation** (verified against Git history; each message matches its description):

| Commit | Change | Diagrams affected |
|---|---|---|
| `54bc756` | Landing and login improvements; login agreement checkbox replaced by a notice | FC-01b (wording) |
| `0f64386` | Phase 1 refinements (header order, policy links, figure strips) | None |
| `1b30cdb` | Interface consistency, Ordinances pagination, notification preview, settings actions | None |
| `cc71d75` | MPA establishment date in registration and ordinance workflows | FC-03 (input wording only) |
| `6010d63` | Ordinance enactment and effectivity dates; legal-date correction integrity; effective-date floor for Admin direct actions | FC-04, FC-02 |
| `1aae6b3` | Analytics & Reports: MEAT results, spatial data, pagination, exports | None (prose) |
| `aa41997` | View Map MEAT result; public MEAT eligibility enforced on the server | None (prose; FC-09 already implies it) |
| `5721f92` | Public assessment-date disclosure setting enforced | FC-09 (wording) |
| `471537d` | Guided form validation | None (prose) |
| `297d88f` | Manual MPA duplicate-submission protection | None (prose) |

**Unchanged since `3aee7d8`** (empty diff): the research app, the identity app, and the icon, MEAT workflow, incident, ecosystem, publication and boundary-version services. Therefore:

- authentication on the server (FC-01a to FC-01c), the Researcher API (FC-07, FC-08, FC-14), ecosystems (FC-11), accounts and Protected Authority (FC-10, FC-12) and boundary versions (FC-13) have **no new** discrepancies;
- MEAT submission, scoring, age eligibility and review are unchanged;
- the icon findings 4-A and 4-B and the icon diagram outline (5.10) carry over unchanged. Activity Icon Management (`56f2b31`) predates both investigations' baselines of the code it touches.

**Method.** All diagram sources were read again. Source inspection concentrated on the changed code and on the open FC-08 and FC-09 findings. A diagram was not flagged for leaving out detail that an academic flowchart may reasonably omit. No tests were run and production was not contacted.

---

## 2. Revision matrix

*Investigation-stage classification, kept as the record. The final treatment of every flowchart is in Section 0.2.*

Classifications: 1 no revision · 2 manuscript explanation only · 3 minor diagram wording · 4 partial structural · 5 major structural.

| Flowchart | Previous recommendation (2026-12-01) | New changes affecting it | Current classification | Priority |
|---|---|---|---|---|
| FC-00 Overall system | Minor wording (0-A, 0-B, 0-C) | None | **3. Minor wording** | Low |
| FC-01 (original) | Superseded | None | Superseded; keep as history | — |
| FC-01a Session restoration (Figure 3.4a) | No revision | None (`54bc756` only moved the login button) | **1. No revision** | — |
| FC-01b Login and verification (Figure 3.4b) | No revision | N1b-1: Terms checkbox removed | **3. Minor wording** | Medium |
| FC-01c Access, renewal, logout (Figure 3.4c) | No revision | None | **1. No revision** | — |
| FC-02 Staff proposal and Admin approval | Manuscript only (icon sentence) | N2-1: reviewer's legal-impact confirmation | **3. Minor wording** | Medium |
| FC-03 MPA and boundary management | Minor wording (3-A, 3-B) | N3-1: optional establishment date and legal-basis dates (wording only) | **3. Minor wording** | Medium |
| FC-04 Ordinance management | Minor wording (4-A, 4-B) | N4-1 legal-date correction integrity and confirmation; N4-2 effective-date floor; N4-3 enacted and effectivity dates | **4. Partial structural** | **High** |
| FC-05 Field incident reporting | No revision | N5-1: browser checks submission requirements before saving | **2. Manuscript only** | Low |
| FC-06 MEAT assessment | Manuscript only (researcher eligibility) | Display changes only; workflow unchanged | **2. Manuscript only** | Low |
| FC-07 Research access request | Minor wording, one moved branch (7-A, 7-B) | None | **3. Minor wording** | Medium |
| FC-08 Researcher API authorization | Structural (8-A to 8-F) | None | **5. Major structural** | **High** |
| FC-09 Public information access | Structural, two limited parts (9-A to 9-F) | N9-1: assessment-date disclosure (wording) | **4. Partial structural** | **High** |
| FC-10 Protected Authority | No revision | None | **1. No revision** | — |
| FC-11 Ecosystem inventory | Optional note | None | **1. No revision** (optional note) | Optional |
| FC-12 Account management | No revision (optional FC-1 reference) | None | **1. No revision** (FC-01a–c reference when next revised, O5) | Optional |
| FC-13 Boundary version lifecycle | Manuscript only | None | **2. Manuscript only** | Low |
| FC-14 Credential rotation and revocation | No revision | None | **1. No revision** | — |
| Activity Icon Management | No diagram; optional | None | Dedicated diagram deferred (O3); prose only | — |

At the time of the investigation only FC-01a, FC-01b and FC-01c had confirmed manuscript figure numbers (Figures 3.4a to 3.4c). At closure the developer supplied Figures 3.3 to 3.17 for all groups (Section 0.2).

**No new flowcharts are needed** for Analytics & Reports, guided validation, duplicate-submission protection, View Map information retrieval or assessment-date disclosure (decision D9). These are explained in prose (Section 10).

---

## 3. Confirmed discrepancies

Line numbers refer to the Mermaid file of each diagram.

### 3.1 New since the first investigation

| ID | Diagram now | Implementation |
|---|---|---|
| N1b-1 | FC-01b line 8: "Enter email and password; accept terms" | No agreement control exists. A notice under "Log in" says that logging in means agreement to the Terms and Conditions, with links to both policies. The removed checkbox was only a browser gate, never sent or stored |
| N2-1 | FC-02 lines 29–31: the public-map acknowledgement is the reviewer's only acknowledgement | Approving a Staff ordinance correction that changes Enacted or Effectivity reruns the legal-date assessment. A change in legal standing is refused until the **reviewer** confirms the assessed impact; the requester's confirmation is never reused. A refused approval leaves the request Pending. Staff confirm the impact at submission, inside the check that runs without saving. Date conflicts and an incomplete assessment cannot be confirmed and already fit the "still valid?" decision (CHK → STALE) |
| N3-1 | FC-03 line 15: new-record input | The optional MPA "Date established" and optional Enacted and Effectivity dates of a new ordinance are entered here. A reused ordinance's recorded dates are never overwritten; a differing date is refused (fits SRV "record rules"). No new decision is needed |
| N4-1 | FC-04 lines 13, 17, 20–24: a failed check always goes to "user corrects entry" | Correcting Enacted or Effectivity runs a before-and-after legal assessment. **Refused (not confirmable):** a date-floor violation introduced or made larger; a newly ambiguous legal outcome; more than 200 event dates to assess. **Confirmation required:** a change of an MPA's legal state or governing ordinance, an ordinance's legal effect, a floor that becomes unknown, or effectivity crossing today. The user resubmits the **same** values with the confirmation ("Confirm and save the correction"), so routing it through "user corrects entry" misdescribes it. Applies to Admin direct corrections and Staff proposals |
| N4-2 | FC-04 line 17, check 2 | The relationship effective date may not be earlier than the target's effectivity date (or enactment date if none). Since `6010d63` this applies to Admin direct amend, replace and repeal as well as Staff proposals |
| N4-3 | FC-04 lines 12 and 14 | Enacted and Effectivity are optional inputs again. A new instrument's own dates are separate from the relationship's effective date |
| N5-1 | FC-05 lines 11–16: draft saved (DR) before the completeness check (V) | "Submit for review" checks the submission requirements in the browser first; if any is missing, nothing is saved or sent. The server check (V, including "MPA active") and the MIS → IN return are unchanged. An ordering detail; **prose only** |
| N9-1 | FC-09 line 38: "Show latest Reviewed effectiveness summary" | When the public setting "Show date metadata in public effectiveness views" is off, the evaluation date and the result's age are withheld from both public MEAT endpoints; the summary omits the date |

### 3.2 Carried over from the first investigation (still open)

**FC-08 Researcher API authorization (highest priority).** No research code changed.

| ID | Diagram now | Implementation |
|---|---|---|
| 8-A | Line 27: records outside the grant always give "Refuse request; no data returned" | Three outcomes. Dataset not granted: refused. List filtered to a record outside the grant: **successful, empty list**. Single record outside the grant: the same generic **"not found"** as a missing or ineligible record |
| 8-B | Lines 20 and 22: only MPA records or targets | The Ordinances dataset is limited by **ordinance** records. The other five are limited by MPA |
| 8-C | No temporary-failure outcome | The request-limit service can be unavailable at two points. **Before authentication: not logged. After authentication: logged.** Both refuse the request |
| 8-D | No invalid-filter outcome | An unsupported, repeated or malformed record filter is refused and logged |
| 8-E | Line 21 summarizes eligibility in one line | Omits MPA and ordinance eligibility, the parent rule for boundaries, and small-count suppression of incident statistics |
| 8-F | Line 12: "Credential holds the scope" | Access is the **intersection** of the credential's datasets and the grant's unrevoked datasets |

The order of the seven existing checks and the header statement that authenticated requests are logged are **correct**.

**FC-09 Public information access.** `services/publication.py` is unchanged.

| ID | Diagram now | Implementation |
|---|---|---|
| 9-A | Lines 34–35, 42: a disabled section is hidden and the flow continues to incidents | MPA information off means **no MPA is published**; ordinance information off hides the legal section; ecosystem information off hides only the ecosystem section. No public setting hides the effectiveness section (`showEffectivenessSummary` is a component option used by View Map, not a setting) |
| 9-B | Lines 19, 26: verified version only | Order for each component: (1) Current version, verified **or with no recorded verification state (older records)**; (2) newest eligible **Historical** version; (3) the older boundary field, **only if the component has no boundary version at all** |
| 9-C | Line 6 (comment): unverified versions are never published | Draft, pending, rejected and explicitly unverified versions are not published. A version with no recorded verification state can be |
| 9-D | Line 17: "MPA active?" | Active **and not archived** |
| 9-E | No failure outcome | MPA, legal, MEAT and incident information each show an "unavailable" message if loading fails |
| 9-F | Lines 37–39: assessment exists or not | Three non-result states: no Reviewed assessment ("No reviewed effectiveness assessment available."); Reviewed but not calculable ("A reviewed assessment exists, but its result is currently unavailable."); load failure ("Management effectiveness results unavailable: …") |

**FC-04, FC-03, FC-07, FC-00.**

| ID | Diagram now | Implementation |
|---|---|---|
| 4-A | FC-04 line 17: four checks | A custom activity icon must exist, match the rule category and, **when newly assigned**, be active. An unchanged icon on an unchanged rule category is not checked again. Built-in icons are not restricted by category. An icon is optional |
| 4-B | FC-04 lines 12–14: inputs without icons | Rules can carry an optional icon. Amend, replace and repeal enter the new instrument's rules anew |
| 3-A | FC-03 line 15: "MPA details and component coordinates" | The form also requires an ordinance (number, title, issuing body) and at least one component with name and role. Activity rules and icons are optional |
| 3-B | FC-03 lines 20–29: at least three points, or source text only | A component can also be saved with **no coordinates**, and so without a boundary |
| 7-A | FC-07 lines 25–27: Decline is always offered, before the validity check | Decline exists only while **Admin-matched records await confirmation**, on a valid claim |
| 7-B | FC-07 lines 9, 18, 32: "MPA targets", "MPA records" | Records can also be ordinances |
| 0-A | FC-00 line 10: "FC-1" | Superseded by FC-1a to FC-1c |
| 0-B | FC-00 line 34: one box for accounts, settings and audit logs | Account management has its own diagram (FC-12), not referenced |
| 0-C | FC-00 line 4: "FC-7 to FC-11 are in Batch 2" | Outdated comment; not visible in the figure |

### 3.3 Checked, and not discrepancies

- **FC-01a, FC-01c.** Server authentication is unchanged; the Landing and header changes do not touch these flows.
- **FC-02, icons.** An archived icon makes the proposal invalid at approval; the request stays Pending (lines 26–28). The order of "valid" and "duplicate" is a harmless simplification.
- **FC-03, guided validation (`471537d`).** The form already blocked an incomplete save in the browser before (the save action was disabled). Guided validation changes how errors are presented, not the decision; the server check (SRV) and its return path are unchanged.
- **FC-03, duplicate-submission protection (`297d88f`).** An implementation safeguard inside the existing submission step; no node needed.
- **FC-03, establishment date.** Optional and stored on the MPA record; mentioned in the input wording only (decision D4). MEAT submission requires it (FC-06 SV), which the diagrams already show.
- **FC-05.** Save Draft and Submit for review are already distinct (SUB branches). See N5-1 for the prose point.
- **FC-06.** The workflow, completion requirements, scoring, age eligibility and review nodes are accurate. `aa41997` closed an exposure at the API level; what the public saw did not change, because the map never showed unpublished MPAs. Displaying results on maps and in reports is not part of the assessment process.
- **FC-09, public MEAT eligibility (`aa41997`).** The diagram already shows effectiveness only after an MPA passes the publication rules; the server now enforces exactly that.
- **FC-01c and FC-12.** Logout ends one sign-in on one device; a password change ends all sessions of the account. Both are drawn correctly.
- **FC-04, line 17, check 1.** The server also accepts a verified source document, but the interface offers only reference text. The diagram matches what a user can do.
- **FC-09 pictograms (line 44).** Correct for both built-in and custom icons.
- **GIS area calculation.** The known method difference (KB 6.7) is not a flowchart discrepancy.

### 3.4 Resolved since the first investigation

| Item (first investigation) | Resolution |
|---|---|
| §9 later item: the public MEAT query did not check that the MPA is published | `aa41997`: active, not archived, not deleted and publicly listed MPAs only |
| §3.3 and §9: View Map MEAT text always empty | `aa41997`: shows the latest published Reviewed result |
| KB 16 and 24: Analytics & Reports without MEAT data | `1aae6b3` |
| KB 16: assessment-date setting without effect | `5721f92` |

Production status: the Reports correction (`1aae6b3`) is developer-confirmed in production; the `aa41997` and `5721f92` corrections are committed and pushed, but their production acceptance is not confirmed (KB 20).

---

## 4. Exact source references

Paths are relative to the repository root. `research/` means `backend/apps/research/`; `services/` means `backend/apps/domain/services/`. References for files changed after `3aee7d8` were refreshed on 2026-12-04; the others are unchanged.

| Subject | Source |
|---|---|
| 8-A empty list | `research/access_scope.py:62-65`, `80-86` |
| 8-A single record, same "not found" | `research/data_views.py:81-86`, `202-209`, `237-247`, `273-280` |
| 8-A dataset not granted | `research/access_scope.py:72-77`; `research/permissions.py:17-37` |
| 8-B ordinance targets | `research/access_scope.py:39-41` |
| 8-C first point | `research/views.py:106-108`; `research/throttles.py:26-33`; `backend/apps/core/throttles.py:31-42` |
| 8-C second point | `research/throttles.py:14-23`; `research/views.py:134-150` |
| 8-D filters | `research/access_scope.py:100-119` |
| 8-F effective datasets | `research/principal.py:14-21`; `research/grants.py:81-113` |
| Credential in the address | `research/views.py:34-36`, `102-105` |
| Authentication | `research/authentication.py:20-35`; `research/services.py:390-438` |
| Access logging | `research/views.py:134-150`; `research/access_log.py:28-64` |
| Own access summary (no dataset scope) | `research/access_views.py:51-55` |
| Eligibility: MPAs, boundaries | `research/selectors.py:1-43`, `61-217` |
| Eligibility: ordinances | `research/ordinance_selectors.py:9-16`, `40-49` |
| Eligibility: effectiveness | `research/effectiveness_selectors.py:42-66` |
| Eligibility: ecosystems | `research/ecosystem_selectors.py:25-45` |
| Eligibility: incident statistics | `research/incident_stats_selectors.py:41-113` |
| 9-A settings | `services/publication.py:198-264`; `src/app/pages/PublicMapViewer.tsx:424`, `504`, `637`, `668-669` |
| 9-B, 9-C, 9-D boundary order | `services/publication.py:50-168` |
| 9-E failures | `src/app/pages/PublicMapViewer.tsx:404-405`, `447`, `742`, `749`; `src/app/components/public/PublicOrdinancePanel.tsx:21`, `34` |
| 9-F non-result states | `src/app/components/PublicMeatEffectivenessSummary.tsx:12`; `backend/apps/api/meat_serializers.py:162-165` |
| N9-1 date withholding | `backend/apps/api/meat_serializers.py:145-159`; `backend/apps/api/system_settings.py:278-282`; `backend/apps/api/meat_views.py:211-245`; `PublicMeatEffectivenessSummary.tsx:21` |
| Public MEAT eligibility | `backend/apps/domain/selectors/meat.py:33-47`; `backend/apps/api/meat_views.py:206-208` |
| View Map effectiveness (public projection) | `src/app/api/meat.ts:364`; `src/app/pages/AuthenticatedMap.tsx:198` |
| Public legal states | `services/public_ordinances.py` |
| Public incident summary | `backend/apps/api/incident_views.py:294-322` |
| 4-A icon rules | `services/activity_icons.py:76-115` |
| 4-A use in ordinance writes | `services/ordinance_commands.py:431-432`, `955`, `1520`, `1591` |
| N4-1 legal-date integrity policy | `services/legal_date_integrity.py:16-53`; called from `services/ordinance_commands.py:338-339`, `661` |
| N4-1 confirmation prompt (same values resubmitted) | `src/app/lib/proposalSafeguards.ts:77-96` |
| N4-2 effective-date floor | `services/legal.py:13-60`; `services/approvals/ordinance_legal_layer_operations.py:145` |
| N2-1 approval reassessment | `services/approvals/ordinance_operations.py:381-408`; `services/approvals/decisions.py:85-103`, `154-168`; `src/app/pages/AdminApprovals.tsx:197-249` |
| FC-02 submission order | `services/approvals/submit.py:410-494` |
| FC-02 decision | `services/approvals/decisions.py:85-237` (approve), `238` onward (reject) |
| Icon protected by a pending proposal | `services/activity_icons.py:141-147`, `196-199`, `290-298` |
| 3-A, 3-B new MPA form | `src/app/components/ManualMpaEntryForm.tsx:479-519` |
| N3-1 reused ordinance dates | `services/manual_mpa_entry.py:50-53`, `168-172` |
| Duplicate-submission guard | `src/app/components/ManualMpaEntryForm.tsx:304`, `874-901`, `1384-1385` |
| N1b-1 login notice | `src/app/pages/Login.tsx:391-400` |
| N5-1 incident submit order | `src/app/pages/FieldIncidentLog.tsx:245-255`; `src/app/lib/incidentFormValidation.ts` |
| 7-A decline | `research/access_requests.py:668-696` |
| Claimed credential always expires | `research/access_requests.py:638` |
| FC-05 transitions | `services/incidents.py:13-22` |
| FC-10 limits | `backend/apps/identity/authority_authorization.py:76`; `authority_totp.py:58-59` |
| FC-11 rules | `services/ecosystems.py:113`, `143-227` |
| FC-12 session ending | `backend/apps/identity/account_services.py:278`, `363`, `536`, `696`, `712`, `739`, `784` |
| Icon image preparation in the browser | `src/app/lib/iconImage.ts:17-55` |
| Icon server actions | `services/activity_icons.py:222-298`; `services/icon_images.py` |
| OTP generation and verification | `backend/apps/identity/services.py:240`, `248`, `555` |
| API namespaces | `backend/config/urls.py:6-15` |

---

## 5. Recommended corrections

### 5.1 FC-08: confirmed sequence (unchanged)

| Step | Check | If it fails | Access log |
|---|---|---|---|
| 1 | No credential in the web address | Refused | No |
| 2 | Attempt limit for the network address | Refused; or temporarily unavailable | No |
| 3 | Credential valid: recognized, active, not expired, grant usable | Refused with one generic reason | No |
| 4 | Dataset held by the credential and not revoked from the grant | Refused | **Yes** |
| 5 | Request limit for this credential | Refused; or temporarily unavailable | **Yes** |
| 6 | Read-only request | Refused | **Yes** |
| 7 | Record filter valid (lists) | Refused | **Yes** |
| 8 | Records covered by the grant and eligible | List: only covered, eligible records (possibly none). Single record: "not found" | **Yes** |
| 9 | Data returned | — | **Yes** |

Notes for the manuscript, not for the diagram:

- "Usable grant" means not revoked and, where an Admin matched records, confirmed by the researcher. Revoking one dataset does not invalidate the credential; it removes that dataset only.
- The log stores the address without its query, outcome, dataset, record count and client information. A logging failure does not change the response.
- An unhandled server error is not logged as a research access. An address that matches no route never reaches these checks.
- The credential's own access summary does not need a dataset; it passes steps 1–3, 5 and 6 and is logged.

### 5.2 FC-08: eligibility of the six datasets (unchanged)

Recommended as a **manuscript table beside the figure**. Every row is also limited to the records in the grant.

| Dataset | Eligible records | Limited by |
|---|---|---|
| MPAs | Active, not archived, not deleted | MPA |
| Spatial boundaries | Eligible MPA; active component; Current **and** Verified version with valid geometry; all parent components also eligible. The MPA extent is given only when every main component qualifies | MPA |
| Ordinances | Not deleted; recorded legal and administrative status included; rejected rules and dates omitted | **Ordinance** |
| Management effectiveness | Reviewed, MPA not deleted, establishment date recorded, all 48 items answered; every Reviewed assessment, not only the latest. **Not** affected by the public eligibility rule or the public date setting | MPA |
| Ecosystems | Verified, with record type, area and verification date; MPA not deleted | MPA |
| Incident statistics | Approved incidents, MPA not deleted, counted per MPA and calendar year. **Total below five: the total is shown, the breakdowns are withheld** | MPA |

Effectiveness and ecosystem records of archived MPAs remain available to researchers.

**Public map and Researcher API boundaries are different rules:**

| Question | Public map | Researcher API |
|---|---|---|
| Current and Verified version | Yes | Yes |
| Current version without a recorded verification state | Yes | No |
| Historical version as fallback | Yes | No |
| Older boundary field | Only if no boundary version exists | No |
| One main component without a boundary | Whole MPA not published | Other components still given; no extent |

### 5.3 FC-08: recommended structure (unchanged)

**Decided (O1): one sheet** for the authorization of a request, with the dataset table (5.2) in the manuscript text. Both request-limit checks stay separate decisions (O2).

1. **Before authentication.** N1 → N2 → N3. All failures go to one unlogged end, U.
2. **After authentication.** N4 → N5 → N6 → N7. All failures go to a logged refusal, R.
3. **Selection.** N8 (select eligible records covered by the grant) → N9 (list or single record?). List → N10 → D1 or D2. Single record → N11 → D1 or D3.
4. **Logging.** R, D1, D2 and D3 all pass through the access log cylinder before their end. U does not.

### 5.4 FC-09

- **9-A.** Remove the single section decision and the "Section hidden" branch. Ask about MPA information **before** any MPA is shown; ask about ecosystem and legal information at their own sections.
- **9-B, 9-D.** Replace the boundary decision with the three-step order. Keep "every main component".
- **9-C.** Correct the header comment.
- **9-E.** Describe loading failures in manuscript prose (O4); do not draw them.
- **9-F.** Change the "No" label wording only.
- **N9-1 (accepted, D7).** Put assessment-date disclosure **inside the existing effectiveness summary wording**. No new decision. The withheld age is explained in prose.
- Public MEAT eligibility needs no change: the flow's order already shows it.

### 5.5 FC-04 (accepted, D5)

Change the three inputs and the checks box, and add **one confirmation decision** between "All checks pass?" (Yes) and "Role?":

- Inputs: optional icons (4-B) and the restored dates (N4-3).
- Checks box: the icon check (4-A), the effective-date floor in check 2 (N4-2) and the legal-date integrity check (N4-1).
- Confirmation: a correction that changes calculated legal standing needs the user to confirm the assessed impact. Confirmed: continue to "Role?". Not confirmed: end without saving.
- Refusals (conflict, ambiguity, not assessable) stay on the existing error path. They cannot be confirmed away.
- Staff continue into FC-2, where the reviewer confirms again (N2-1).
- The confirmation decision is **generalized** (D6): it also covers the existing ordinance-number confirmation ("legally distinct instrument") for registrations and corrections. Only confirmable warnings pass through it; non-confirmable failures stay on the error path.

### 5.6 FC-02 (accepted, D3)

Widen the existing VIS and ACK wording to include legal-impact confirmation. No new branch: ACK "No" already leads to "Approval refused; request remains Pending". Date conflicts and an incomplete assessment already fit CHK. Optionally widen FIX so that a required confirmation at submission reads naturally. Keep the manuscript sentence on icons (6.9).

### 5.7 FC-03 (accepted, D4)

Change the new-record input (3-A) and allow entry without coordinates (3-B). Mention the optional establishment date and the optional legal-basis dates **in the input wording only**; add no decision. Keep the Draft, Current, Verified and Historical distinctions, declared area and calculated area exactly as they are. Guided validation and duplicate-submission protection are prose only. Optional: direct Admin changes also ask for acknowledgement when an MPA would leave the public map (`services/approvals/visibility.py:103`); a manuscript sentence is enough.

### 5.8 FC-07

Move Decline below the validity and matched-records decisions (7-A), and use "records" instead of "MPA records" (7-B).

### 5.9 FC-01b, FC-00 and the remaining diagrams

- **FC-01b (accepted, D2).** Replace the input with "Enter email and password". Explain the login notice in prose. Re-render it as Figure 3.4b, keeping its layout and spacing settings.
- **FC-00.** Update the FC-1 reference to FC-01a–c (O5) and the account management box. No FC-14 or Analytics box (O6). Profile, notifications and View Map stay abstracted. Icon Management needs no box.
- **FC-05 (accepted, D8).** No diagram change unless the manuscript text explicitly misdescribes submission. Prose in 6.9.
- **FC-06 (accepted).** Preserve the assessment workflow structure. Prose in 6.9.
- **FC-11.** Optional: note that records of archived MPAs are read-only.
- **FC-13.** Optional: mention the Historical fallback in the comment (line 8) and in the text.
- **FC-12.** Update the cross-reference "FC-1" to FC-01a–c when FC-12 is next revised (O5); no other change.
- **FC-01a, FC-01c, FC-10, FC-14.** No diagram change.

### 5.10 Dedicated Activity Icon Management diagram (deferred, O3)

**Status.** Deferred by decision O3: the feature is explained in prose (KB 7.4). The outline below is kept only for possible later use. Not required for correctness. If a diagram is ever drawn, a **standalone subprocess diagram referenced from FC-03 and FC-04** is better than enlarging either one. **No FC number or figure number is assigned.** Full rules: KB 7.4.

Proposed outline:

1. Start: an Admin opens the Icon Library from the MPA form or the ordinance editor.
2. Decision: action?
   - **Add:** choose image and category, enter name → browser prepares the image → server checks → save and log. A failed check shows the reason and returns to the input.
   - **Edit:** rename, or change category → category change only if the icon is unused → save and log.
   - **Archive or restore:** change availability; existing rules keep the icon → save and log.
   - **Delete:** allowed only if no rule and no pending proposal uses it → delete and log; otherwise blocked.
3. End: Icon Library updated.

Show as notes: built-in icons are read-only; an icon's image is never replaced; Staff can only select active icons. Image facts for the text: PNG, JPEG or WebP up to 5 MB and 4096 × 4096, still and not fully transparent; converted to PNG within 256 × 256; server limit 300 KB; at most 200 icons; name and image unique within a category.

### 5.11 Features explained in prose, not new flowcharts (accepted, D9)

| Feature | Why prose is enough | KB |
|---|---|---|
| Analytics & Reports | Read-only reporting view; no decisions that change records | 16 |
| Guided form validation | Changes how errors are presented, not the decisions | 15 |
| Duplicate-submission protection | Implementation safeguard inside existing submission steps | 6.3, 15 |
| View Map information retrieval | Read-only; reuses the public MEAT projection | 6.9 |
| Public assessment-date disclosure | A wording element of FC-09's effectiveness summary | 11.5, 14 |

---

## 6. Suggested academic node wording

### 6.1 FC-08 (unchanged)

| Node | Shape | Label |
|---|---|---|
| S | Start | Start: researcher's client requests data using a research credential |
| N1 | Decision | Credential kept out of the web address? |
| N2 | Decision | Attempt limit for this network address available and not exceeded? |
| N3 | Decision | Credential recognized, active and unexpired, with a usable grant? |
| U | Error | Refuse request or report temporary unavailability |
| E1 | End | End: no data returned; not recorded in the access log |
| N4 | Decision | Requested dataset allowed by both the credential and the grant? |
| N5 | Decision | Request limit for this credential available and not exceeded? |
| N6 | Decision | Request only reads data? |
| N7 | Decision | Record filter valid, if given? |
| R | Error | Refuse request or report temporary unavailability; no data returned |
| N8 | Process | Select records that are eligible for the dataset and covered by the grant |
| N9 | Decision | List or single record? |
| N10 | Decision | Any matching record? |
| N11 | Decision | Requested record among them? |
| D1 | Output | Return the selected data, protecting small incident counts |
| D2 | Output | Return an empty list |
| D3 | Output | Report that the record was not found |
| LOG | Database | Record outcome in the research access log |
| E2 | End | End: request completed |

Failure labels: N1 "No: credential in the address"; N2 "No: limit reached or check unavailable"; N3 "No: invalid or inactive credential"; N4 "No: dataset not granted"; N5 "No: limit reached or check unavailable"; N6 "No: changes not allowed"; N7 "No: invalid filter".

Suggested caption note: *Eligibility rules for each dataset are given in Table [number]. Incident statistics with a total below five omit their breakdowns.*

### 6.2 FC-09

| Place | Wording |
|---|---|
| New decision after line 14 | MPA information enabled in public settings? (No → No MPA published) |
| Line 17 | MPA active and not archived? |
| Line 18 | Eligible boundary for every main component? |
| Line 19 | Use Current boundary, or newest eligible Historical boundary |
| Line 20 | No boundary versions exist: use older recorded boundary as labelled fallback |
| Line 36 | Show overview, history, boundary components and, if enabled, ecosystem information |
| Line 38 (N9-1) | Show latest Reviewed effectiveness summary (evaluation date only if enabled in public settings) |
| Line 39 (9-F) | Show that no Reviewed assessment exists, or that its result cannot be calculated |
| Line 43 | Legal information enabled and applicable ordinance eligible? |
| Line 45 | If disclosure is off, withhold the section; otherwise state the reason: none, repealed, replaced, not yet effective, undetermined or not disclosed |
| Line 6 (comment) | Draft, pending, rejected and explicitly unverified boundary versions are never published |

### 6.3 FC-04

| Place | Wording |
|---|---|
| Line 12 (REG) | Enter number, title, dates (enacted and effectivity optional), linked MPAs, rules with optional activity icons, and source reference text |
| Line 13 (COR) | Enter corrections (including enacted and effectivity dates, rules and icons), reason and source reference text |
| Line 14 (LEG) | Select ordinance; enter new instrument with its own dates and rules, and the relationship's effective date |
| Line 17, check 2 | 2. Amend, replace, repeal: shares an MPA with the target; target not already replaced or repealed; effective date not before the target's effectivity (or enactment) date |
| Line 17, added | 5. Each custom activity icon exists, matches the rule category and, if newly assigned, is active |
| Line 17, added | 6. Date corrections: no new date conflict or ambiguous legal outcome; impact fully assessed |
| New decision between OK (Yes) and WHO | Confirmation required? (ordinance number already in use, or change in calculated legal standing) (No → Role?) |
| New decision after it | User confirms the warning and its assessed impact? (Yes → Role?; No → End: not saved) |
| Line 22 (ERR), unchanged | Validation failures that cannot be confirmed (including a date conflict, a newly ambiguous outcome or an assessment that is not possible) keep using "Show validation error; user corrects entry" |
| Optional header comment | A Staff correction's legal impact is confirmed again by the reviewer at approval (FC-2) |

### 6.4 FC-03

| Line | Wording |
|---|---|
| 15 | Enter MPA details (optional establishment date), legal basis (ordinance with optional dates and activity rules) and components |
| 20, before | Coordinates provided? (No → continue without a boundary) |

### 6.5 FC-07

| Place | Wording |
|---|---|
| Line 9 | Enter contact details, purpose, requested datasets and records |
| Line 18 | Grant datasets and records, equal to or narrower than requested; set claim window and credential lifetime |
| Line 24 onward | Researcher opens the claim page → Claim valid: not expired, not used, grant still active? |
| Line 32 | Admin matched specific records that need confirmation? |
| Line 33 | Researcher accepts the matched records? (Yes → issue credential; No: declines → Grant declined and revoked) |

Remove the earlier "Researcher's choice?" decision. A researcher who takes no action leaves the claim unchanged until it expires; this need not be drawn.

### 6.6 FC-00

| Line | Wording |
|---|---|
| 10 | FC-1a to FC-1c Login, session and role-based access |
| 34 | Split: subprocess "FC-12 Admin user account management" and box "Manage system settings and audit logs". Keep the FC-10 link from the FC-12 box |
| 4 (comment) | Remove "Child diagrams FC-7 to FC-11 are in Batch 2" |

### 6.7 FC-01b

| Line | Wording |
|---|---|
| 8 (IN) | Enter email and password |
| Header comment (optional) | A notice under Log in states that logging in means agreement to the Terms and Conditions |

### 6.8 FC-02

| Place | Wording |
|---|---|
| VIS (line 29) | Would the change remove an MPA from the public map, or change calculated legal standing? |
| ACK (line 30) | Admin acknowledges the public or legal impact? (No → Approval refused; request remains Pending) |
| FIX (line 11), optional | Show validation errors, or an impact to confirm (edge: "Revise or confirm") |

### 6.9 Manuscript sentences

- **FC-01b:** Users sign in with their email and password. A notice beneath the login button states that logging in constitutes agreement to the Terms and Conditions and links to them and to the Privacy Policy.
- **FC-02:** Custom activity icons are checked when a proposal is submitted and again when it is approved. If an icon has been archived in the meantime, approval is refused and the request remains pending. An icon used by a pending proposal cannot be deleted or moved to another category. When a proposed ordinance correction changes the calculated legal standing of an MPA or ordinance, the requester confirms the assessed impact on submission, and the reviewer must confirm it again at approval, against the records as they stand then.
- **FC-03:** Creating an MPA record also records its legal basis. The establishment date and the ordinance's enactment and effectivity dates are optional; the dates of an existing ordinance are never overwritten. Components without coordinates are stored without a boundary and are not published. Invalid fields are highlighted and focused, and a pending submission cannot be sent twice.
- **FC-04:** A correction of an ordinance's enactment or effectivity date is assessed against its recorded legal relationships. Corrections that would create a date conflict or an ambiguous legal outcome are refused; corrections that change legal standing require explicit confirmation of the assessed impact. Relationship effective dates may not precede the target ordinance's effectivity or enactment date.
- **FC-05:** The form checks the submission requirements before anything is saved; the server checks them again on submission, including whether the MPA is still active.
- **FC-06:** Only complete Reviewed assessments of MPAs with a recorded establishment date are available to researchers. The public map shows the latest Reviewed result only for publicly listed MPAs, and shows its evaluation date only when that setting is enabled. Scores are calculated by the server whenever results are read; the maximum total cumulative score is 84, and a total of 63 is only the minimum score for Level 4, whose threshold-item and age requirements also apply.
- **FC-09:** The public map uses the Current boundary, then the newest eligible Historical boundary, and uses the older boundary record only when no boundary version exists. Drafts, pending, rejected and explicitly unverified versions are not published. An ordinance that is not yet effective is identified without its rules. If public date display is disabled, the evaluation date and the assessment's age are withheld.
- **FC-13:** "Current" describes a version's place in the lifecycle, and "Verified" its checked state. Public and research use apply different eligibility rules.

Do not claim that the public map uses only verified boundaries, that every Researcher API request is logged, that records outside a grant always produce a refusal, or that users tick a Terms checkbox.

---

## 7. Diagram revisions and manuscript-only revisions

*Planned split; completed as recorded in Section 0. FC-12 also received its reference update (O5).*

| Diagram change | Manuscript text only | No change |
|---|---|---|
| FC-08 (structure) | FC-05 submission order | FC-01a, FC-01c |
| FC-09 (two limited parts, plus wording) | FC-06 eligibility and display | FC-10 |
| FC-04 (inputs, checks, one confirmation decision) | FC-13 boundary sentence | FC-12 (optional reference update) |
| FC-07 (labels, one moved branch) | FC-08 dataset table and logging notes | FC-14 |
| FC-03 (one label, one decision) | FC-03 public-impact acknowledgement | FC-01 (superseded, keep as history) |
| FC-02 (two labels) | Analytics & Reports, guided validation, duplicate protection, View Map, date disclosure | FC-11 (optional note) |
| FC-01b (one label) | | |
| FC-00 (two labels) | | |

Header comments do not appear in the figure; correct them only when a diagram is opened for another reason.

---

## 8. Recommended order of work

1. **FC-08**, with the dataset table.
2. **FC-09**, including N9-1 and 9-F in the same pass.
3. **FC-04**, N4-1 to N4-3 together with 4-A and 4-B.
4. **Wording batch:** FC-02 and FC-01b (re-render as Figure 3.4b).
5. **Second wording batch:** FC-03, FC-07, FC-00 and the optional FC-12 reference.
6. **Manuscript sentences** (6.9) and the checklist (Section 10), which can proceed at any time.
7. **Optional:** FC-11 and FC-13 notes. (Icon Management diagram deferred, O3.)

Review each diagram before starting the next one.

**Completed 2026-12-04.** Steps 1–5 were done in this order, each reviewed and accepted before the next. Step 6 (manuscript) is the developer's; its confirmed parts are in Section 0.2. Step 7 was settled as manuscript clarifications (Section 0.4).

---

## 9. Decisions

### 9.1 Accepted by the developer

All decisions below are accepted (D1–D10 and D6 on 2026-12-04; O1–O9 at documentation finalization, 2026-12-04). There are no open flowchart decisions.

| # | Decision |
|---|---|
| D1 | The post-revision investigation is the working reference for the documentation stage |
| D2 | FC-01b: replace the terms-acceptance input with "Enter email and password"; explain the login notice in prose |
| D3 | FC-02: expand the existing public-impact acknowledgement wording to include legal-impact confirmation |
| D4 | FC-03: keep the legal-basis and optional-coordinate corrections; mention optional establishment dates without adding decisions |
| D5 | FC-04: incorporate legal-date integrity checks, the effective-date floor and the necessary confirmation logic |
| D6 | FC-04: **one generalized confirmation decision** covering the applicable confirmations: an ordinance number already used by an active ordinance, and a change in calculated legal standing. Confirmable warnings go through this decision; non-confirmable validation failures (date conflict, newly ambiguous outcome, assessment not possible, and every other failed check) stay on the existing error path |
| D7 | FC-09: keep the earlier corrections; put assessment-date disclosure into the existing effectiveness summary wording |
| D8 | FC-05: manuscript explanation only, unless the manuscript explicitly misdescribes submission. FC-06: preserve the workflow structure. FC-08: keep the structural correction requirements |
| D9 | No new flowcharts for Analytics & Reports, guided validation, duplicate-submission protection, View Map retrieval or date disclosure |
| D10 | Preserve all other valid diagram structures |
| O1 | FC-08 uses **one sheet**, supported by a manuscript table of dataset eligibility (5.2) |
| O2 | FC-08 keeps **both** request-limit checks as separate decisions (only the second is logged) |
| O3 | A dedicated Activity Icon Management diagram is **deferred**; the feature is explained in prose (KB 7.4). The outline in 5.10 is kept for possible later use |
| O4 | FC-09 loading failures are described in manuscript prose, not drawn |
| O5 | FC-00 and FC-12 references change from FC-1 to FC-01a–c **when each of those diagrams is revised**. Done for both; the diagrams use the form "FC-1a to FC-1c" (Section 0.3) |
| O6 | FC-00 gets no additional FC-14 or Analytics subprocess box |
| O7 | Existing manuscript figure assignments are preserved (FC-01a–c as Figures 3.4a–c); no new FC or figure numbers are assigned |
| O8 | Production history reconciled (Section 1): releases up to `1aae6b3` are developer-confirmed in production; `aa41997`, `5721f92`, `471537d` and `297d88f` are not confirmed. Describe only the former as deployed, citing developer confirmation |
| O9 | The "API Name" feedback is **provisionally** read as a question about OTP email delivery; no system change (KB 22.4) |

**KB wording items from the first investigation:** done on 2026-12-04. KB 6.8 now limits the older boundary field to components with no boundary version (9-B); KB 13.4 records that an unavailable request-limit service after authentication is logged (8-C); KB 14 states what each visibility setting does (9-A).

**Later items, not part of the flowchart work:** GIS area standardization; dev-tool advisories; DRF 3.20 setting; deferred items in KB 24.

---

## 10. Manuscript revision checklist

*Status at closure: the developer explicitly confirmed the five FC-12 cross-reference corrections; the developer's final matrix records the FC-01b wording as corrected. Insertion of the remaining items has not been confirmed to Claude (Section 0.1).*

The manuscript is not in the repository. **Confirmed outdated** means the description is outdated in the KB as of 2026-12-01; a manuscript sentence that repeats it is outdated too. **Check** means the topic changed and the manuscript text must be compared.

**Confirmed outdated (if the manuscript repeats them):**

1. Login requires ticking a Terms and Conditions checkbox (KB 12.2).
2. Ordinance dates are Adoption, Approval and Effectivity only; corrections are unrestricted (KB 7.2).
3. Approval checks only that the record is unchanged and the proposal valid, plus public-map acknowledgement (KB 8.2).
4. Analytics & Reports contains no MEAT results (KB 16, 11.5).
5. View Map's effectiveness text is always empty (KB 6.9).
6. The public assessment-date setting has no effect (KB 16).
7. Any public MEAT result exists for every MPA with a Reviewed assessment (KB 11.5).

**Check against the manuscript:**

- Authentication and login requirements; OTP description.
- MPA registration: optional establishment date; MEAT submission requires it.
- Legal basis entry and the protection of existing ordinance dates.
- Ordinance registration, correction and legal integrity; refusal versus confirmation.
- Staff proposals and Admin approvals, including the reviewer's own confirmation.
- Field incident validation: browser check first, server check again.
- MEAT integrity (unchanged) and where results appear; maximum total score 84. A total of 63 is the Level 4 minimum, not an automatic qualification: Level 4 also needs Level 3, all Level 4 threshold items at full points and an MPA age of at least 7 years.
- Public information and disclosure controls: eligibility, date withholding, the three non-result states.
- Analytics & Reports: sources, filters, pagination, exports, no percentages or averages.
- Activity Icon Management (unchanged; KB 7.4).
- Guided validation and duplicate-submission protection as usability and integrity features.
- System architecture and REST API responsibilities:
  - Django REST Framework implements the **system's own** REST API; the frontend uses it for every record;
  - authenticated Admin and Staff endpoints, anonymous public endpoints and token-only Researcher API endpoints have different access rules, and the two token types never cross;
  - email OTPs are generated, hashed and verified by the system itself;
  - Gmail SMTP only delivers email;
  - Protected Authority uses authenticator-app TOTP codes, separate from emailed codes (KB 3.1).

---

## 11. Continuation guide (Claude Code or ChatGPT)

**Status:** the flowchart work is closed (Section 0). Use this guide only if a diagram must be revised again.

**Read first:** this report, then the Mermaid file of the diagram in question, then only the source lines in Section 4. Background: KB 21 (flowcharts), 22.4 (recent releases), 23 (manuscript accuracy), 24 (limitations).

**KB sections by diagram:** FC-02: 8 · FC-03 and FC-13: 6 · FC-04 and icons: 7, 7.4 · FC-05: 9 · FC-06: 11 · FC-07, FC-08 and FC-14: 13 · FC-09: 14, 11.5 and 6.8 · FC-01, FC-10 and FC-12: 12 · FC-11: 10.

**Before starting:** compare the current commit with `297d88f`. If code listed in Section 4 has changed, check it again; line numbers may have moved.

**Drawing conventions:** Mermaid 11.4.1, `flowchart TD`, neutral grayscale theme. Rounded = start/end; diamond = decision; parallelogram = input/output; cylinder = database write; double border = another diagram; dashed border = error. FC-01a–c have extra spacing settings and off-page connectors drawn during rendering. FC-13 is a state diagram.

**Outputs:** `docs/flowcharts/rendered/` (SVG), `rendered/png/` and `rendered/png-google-docs/` (at most 24 megapixels, for Google Docs). Regenerate all three for a changed diagram only, then check that text is legible and not clipped.

**Rules**

- Edit a diagram only when the user authorizes that diagram. One diagram, one review.
- Labels: no endpoint paths, function names or status codes.
- Do not redesign FC-01a–c or FC-12 beyond the accepted wording, and do not assign FC or figure numbers without approval.
- Do not change the application, the KB or the manuscript as part of diagram work.
- Do not commit or push without approval. Never include the untracked `screenshot/` folder.

**Rendering notes from the revision cycle:** the rendered SVG needs `<br>` rewritten as `<br/>` (and `&nbsp;` as `&#160;`) to be valid XML; the Google Docs PNG is scaled to at most about 24 megapixels, so its size can differ by a few pixels between renders. Mermaid centres group titles; FC-09 uses an embedded `themeCSS` rule to move its title (Section 0.6).

**Historical first instruction (completed):**

> Read `docs/flowcharts/FLOWCHART_CONSISTENCY_HANDOVER.md`. Revise FC-08 only, following Sections 5.1–5.3 and 6.1 and the decisions in Section 9. Render it, check the output and stop for review. Do not change other files.
