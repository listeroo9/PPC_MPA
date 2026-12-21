import type { ReportType } from "../lib/reportIntegrity.ts";
import type { LegalPdfRecord, MonitoringPdfRow, ReportPdfModel } from "../lib/reportPdfDocument.ts";

/**
 * Fictitious report models for the PDF layout tests and the REPORT-03 evidence (no production data). Values are finished strings
 * in the form Reports.tsx produces from the REPORT-02 helpers. Scenarios: normal, stress (long names, long ordinance titles,
 * multi-paragraph text, unbroken strings, many rows), empty, unicode and partial/unavailable optional data.
 */

export type FixtureScenario = "normal" | "stress" | "empty" | "unicode" | "partial";

const LABELS: Record<ReportType, string> = {
  management: "MPA Management Summary", effectiveness: "Management Effectiveness Report", field: "Field Operations Report",
  ecosystem: "Ecosystem Inventory Report", ordinance: "Ordinance Summary", comprehensive: "Comprehensive MPA Report",
};

export const LONG_ORDINANCE_TITLE = "AN ORDINANCE ESTABLISHING THE TURTLE BAY MARINE SANCTUARY AND MARINE RESERVE WITHIN THE MUNICIPAL WATERS OF THE CITY OF PUERTO PRINCESA, PROVINCE OF PALAWAN, PROVIDING FOR ITS MANAGEMENT, ADMINISTRATION, PROTECTION AND SUSTAINABLE USE, CREATING THE MPA MANAGEMENT COUNCIL, PRESCRIBING PENALTIES FOR VIOLATIONS THEREOF, APPROPRIATING FUNDS THEREFOR, AND AMENDING FOR THE PURPOSE CITY ORDINANCE NO. 2004-112 AS AMENDED BY CITY ORDINANCE NO. 2011-07, AND FOR OTHER PURPOSES";
export const LONG_MPA_NAME = "Barangay Bacungan–Binduyan–San Rafael Community-Managed Turtle Bay Marine Sanctuary and Coral Reef Rehabilitation Zone";
export const UNBROKEN = "REF-" + "0123456789ABCDEF".repeat(9);
export const NARRATIVE = "Bantay Dagat team observed two unregistered motorized bancas inside the no-take core zone at dawn, near the northern marker buoy.\nThe crew were advised of the sanctuary rules and the incident was logged for follow-up with the barangay council.\nA second visit found the marker buoy line cut; a replacement was requested.";
export const SYMBOLS = "Santo Niño · Ñ · ₱1,250.00 · ≥ 30% · ≤ 5 m · 28°C · A → B · ✓ verified · ✗ rejected";

/** The note lib/reportPdfSources writes under the components table (REPORT-05B), with or without the fallback sentence. */
export function componentsNote(section: string, fallbacks: boolean): string {
  const base = `Ordinance numbers refer to the ${section} of this report, which gives each ordinance linked to the MPA with its full title, recorded legal status and Current Legal Effect.`;
  return fallbacks
    ? `${base} The complete reference is given where the ordinance is unnumbered, shares its number with another ordinance of the same MPA or is not listed for that MPA in the ${section}.`
    : base;
}

const NORMAL_MPAS = ["Turtle Bay Marine Sanctuary", "Pambato Reef", "Santo Niño Marine Reserve", "Arreceffi Island", "Honda Bay Starfish Reef"];

function monitoringRow(name: string, index: number, long = false): MonitoringPdfRow {
  return {
    name,
    details: [`Brgy. ${["Binduyan", "Bacungan", "Sta. Lucía", "Binduyan", "San Rafael"][index % 5]}`, "Active · Marine Sanctuary"],
    calculatedArea: index === 3 ? "Not available" : `${(11.123 + index * 1.5).toFixed(3)} ha`,
    declaredArea: index === 2 ? "Not recorded" : "10.250 ha",
    components: index === 0 ? "2 top-level, 1 nested" : "1 top-level",
    latestAssessment: index === 0 ? "Sustained · Very Good · total score 52 · reviewed assessment of 2026-02-01" : index === 1 ? "Strengthened · Good · total score 35 · reviewed assessment of 2026-01-12" : "No reviewed assessment in all assessment years",
    ordinance: long && index === 0 ? "Ambiguous: 2 candidate ordinances; not determined" : `Ordinance No. 2004-${10 + index}\nCurrent`,
  };
}

function legalRecords(names: string[], stress: boolean): LegalPdfRecord[] {
  const records: LegalPdfRecord[] = names.map((mpa, index) => ({
    mpa, number: `Ordinance No. 2004-${10 + index}`, title: `An Ordinance Establishing the ${mpa} Marine Sanctuary`,
    legalStatus: "active", lifecycle: "active", effect: "Current governing ordinance",
  }));
  records.splice(2, 0, { mpa: names[1], number: "Ordinance No. 1999-07", title: "An Ordinance Declaring the Pambato Reef Fish Sanctuary", legalStatus: "repealed", lifecycle: "active", effect: "Historical: recorded as repealed; not the current legal basis" });
  if (stress) {
    records.unshift(
      { mpa: LONG_MPA_NAME, number: "City Ordinance No. 2026-123, Series of 2026", title: LONG_ORDINANCE_TITLE, legalStatus: "amended", lifecycle: "active", effect: "Current governing ordinance (as amended)" },
      { mpa: LONG_MPA_NAME, number: "Ordinance No. 2026-200", title: LONG_ORDINANCE_TITLE.replace("TURTLE BAY", "TURTLE BAY AMENDMENT"), legalStatus: "active", lifecycle: "active", effect: "Latest amendment of the current governing ordinance" },
      { mpa: LONG_MPA_NAME, number: "Ordinance No. 2026-201", title: `${LONG_ORDINANCE_TITLE}\n\nSECTION 1. Title. ${LONG_ORDINANCE_TITLE}\n\nSECTION 2. Declaration of policy. ${LONG_ORDINANCE_TITLE}\n\nSECTION 3. ${LONG_ORDINANCE_TITLE} ${LONG_ORDINANCE_TITLE} ${LONG_ORDINANCE_TITLE} ${LONG_ORDINANCE_TITLE} ${LONG_ORDINANCE_TITLE} ${LONG_ORDINANCE_TITLE} ${LONG_ORDINANCE_TITLE} ${LONG_ORDINANCE_TITLE}`, legalStatus: "active", lifecycle: "active", effect: "Ambiguous: more than one candidate governing ordinance; not determined" },
      { mpa: LONG_MPA_NAME, number: UNBROKEN, title: UNBROKEN.repeat(3), legalStatus: "replaced", lifecycle: "retired", effect: "Retired record (administrative); not the current legal basis" },
    );
  }
  return records;
}

export function reportFixture(type: ReportType, scenario: FixtureScenario): ReportPdfModel {
  const stress = scenario === "stress";
  const empty = scenario === "empty";
  const unicode = scenario === "unicode";
  const names = empty ? [] : stress
    ? [LONG_MPA_NAME, ...Array.from({ length: 44 }, (_, index) => `${NORMAL_MPAS[index % 5]} ${index % 3 === 0 ? "Community Fish Sanctuary and Mangrove Rehabilitation Area" : ""} ${index + 1}`.replace(/\s+/g, " ").trim())]
    : unicode ? ["Santo Niño Marine Reserve", "Ñipa Point → Cove ✓", "Laguna de Señora Peñafrancia", "Bahía 🐢 Emoji Test", "Cañon Reef ≥ 30% coral"] : NORMAL_MPAS;
  const partial = scenario === "partial";
  // the 4th MPA (index 3) has no complete set of current boundaries (monitoringRow); the total is the sum of the other rows
  const measured = names.map((_, index) => index).filter((index) => index !== 3);
  const known = measured.length;
  const total = measured.reduce((sum, index) => sum + Number((11.123 + index * 1.5).toFixed(3)), 0).toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const model: ReportPdfModel = {
    reportType: type,
    title: LABELS[type],
    systemName: stress ? "Puerto Princesa City Marine Protected Area Dynamic Management, Monitoring, Enforcement and Spatial Information System for the City Environment and Natural Resources Office" : "Puerto Princesa MPA Management System",
    generatedAt: new Date("2026-12-20T09:42:00Z"),
    scopeLines: [
      `Active MPAs / ${stress ? `Selected MPA: ${LONG_MPA_NAME}` : "All in lifecycle filter"}`,
      "Assessment year: all years (no date filter is applied to any section)",
    ],
    overview: [
      { label: "MPAs in scope", value: String(names.length), scope: "active lifecycle filter" },
      { label: "Calculated area", value: empty ? "Not available" : partial ? "Unavailable" : `${total} ha (partial: ${known} of ${names.length} MPAs)`, scope: empty ? "No MPAs in scope." : partial ? "A spatial data load failed; no total is shown. Spatial data is optional for this report." : `Known for ${known} of ${names.length} MPAs.` },
      { label: "Reviewed assessments", value: partial ? "Loading" : empty ? "0" : "3", scope: "Reviewed MEAT assessments, all assessment years" },
      { label: "Open incidents", value: empty ? "0" : "2", scope: "Approved field incidents that are open or investigating" },
    ],
    areaNote: {
      title: "About the calculated GIS area",
      body: empty
        ? "No MPAs are in scope, so there is no calculated area."
        : partial
          ? "Spatial data could not be loaded for 1 MPA (Pambato Reef). No calculated total is shown; spatial data is optional for this report."
          : `Sum of per-MPA extents; each is the PostGIS union of the MPA's active top-level components (overlaps counted once). Known for ${known} of ${names.length} MPAs. Partial: not a complete total. Not included: 1 MPA without a complete set of current boundaries.`,
    },
  };
  if (["management", "ordinance", "comprehensive"].includes(type)) model.overview.push({ label: "Current legal associations", value: empty ? "0" : "5", scope: "Backend current legal resolutions" });
  if (type === "ecosystem" || type === "comprehensive") {
    model.baseline = {
      rows: [{ ecosystem: "Mangrove", coverage: empty ? "No qualifying baseline record" : "12.500 ha (1 record)" }, { ecosystem: "Seagrass", coverage: "No qualifying baseline record" }, { ecosystem: "Coral reef", coverage: "No qualifying baseline record" }],
      note: "Sum of baseline records recorded in hectares, one record per MPA and ecosystem; monitoring and unclassified records excluded.",
    };
  }
  if (type === "management" || type === "comprehensive") {
    model.monitoring = {
      subtitle: "Every MPA in scope / Areas in hectares / Latest reviewed, active MEAT result per MPA",
      rows: names.map((name, index) => monitoringRow(name, index, stress)),
      components: names.flatMap((name, index) => index === 0
        ? [{ mpa: name, component: "Site 1 and Site 4 (top-level)", established: "Ordinance No. 2004-10", boundarySource: "Ordinance No. 2004-10" }, { mpa: name, component: "Core Zone (nested in Site 1)", established: "No establishing source recorded", boundarySource: "No current boundary" }]
        : [{ mpa: name, component: `${name} Core Zone (top-level)`, established: `Ordinance No. 2004-${10 + index}`, boundarySource: index === 3 ? "No current boundary" : `Ordinance No. 2004-${10 + index}` }])
        // REPORT-05B fallbacks: complete references (unnumbered, not in the register) with an exceptionally long title
        .concat(stress ? [
          { mpa: names[1], component: "Legacy Zone (top-level)", established: `Unnumbered ordinance — ${LONG_ORDINANCE_TITLE}`, boundarySource: `Ordinance No. 1990-01 — ${LONG_ORDINANCE_TITLE}` },
          { mpa: names[1], component: "Barangay Zone (nested in Legacy Zone)", established: "Ordinance No. 2010-15 — An Ordinance Establishing the Sanctuary (Sangguniang Panlungsod, enacted 01 Mar 2010)", boundarySource: "no source recorded" },
        ] : []),
      emptyMessage: "No MPAs match the selected filters.",
      componentsEmptyMessage: "No MPAs match the selected filters.",
      componentsNote: empty ? undefined : componentsNote(type === "management" ? "Linked legal history" : "Ordinance register", stress),
    };
  }
  if (type === "effectiveness" || type === "comprehensive") {
    const register = empty ? [] : [
      { mpa: names[1], assessed: "2026-01-12", reviewed: "2026-01-12", evaluator: "Evaluator (fixture)", result: "Strengthened\nGood", score: "35" },
      { mpa: names[0], assessed: "2026-02-01", reviewed: "2026-02-01", evaluator: "Evaluator (fixture)", result: "Sustained\nVery Good", score: "52" },
      { mpa: names[0], assessed: "2025-03-10", reviewed: "2025-03-10", evaluator: "Evaluator (fixture)", result: "Established\nGood", score: "30" },
      { mpa: names[2], assessed: "2025-08-02", reviewed: "Not recorded", evaluator: "Evaluator (fixture)", result: "Reviewed 2025-08-02 — not calculable: establishment date not recorded", score: "Not calculable" },
    ];
    if (stress) for (let index = 0; index < 60; index += 1) register.push({ mpa: names[index % names.length], assessed: `2025-${String(1 + (index % 12)).padStart(2, "0")}-15`, reviewed: `2025-${String(1 + (index % 12)).padStart(2, "0")}-20`, evaluator: "Maria Clara de los Santos-Villanueva (fixture)", result: "Strengthened\nGood", score: String(30 + (index % 20)) });
    model.effectiveness = {
      subtitle: "MPA Management Effectiveness Assessment Tool (MEAT) / Reviewed, active assessments / All assessment years",
      summaryTitle: empty ? "No reviewed assessments in scope" : `${register.length} reviewed assessments across ${new Set(register.map((row) => row.mpa)).size} MPAs`,
      summaryBody: "The distribution counts the latest reviewed result of each MPA. The register lists every reviewed, active assessment in scope, including earlier results.",
      levels: [["Under Establishment", 0], ["Established", 0], ["Strengthened", empty ? 0 : 1], ["Sustained", empty ? 0 : 1], ["Institutionalized", 0]],
      ratings: [["Fair", 0], ["Good", empty ? 0 : 1], ["Very Good", empty ? 0 : 1], ["Excellent", 0], ["Unresolved (24)", 0]],
      distributionNote: `Latest results not calculable: ${empty ? 0 : 1}. MPAs in scope without a reviewed assessment in all assessment years: ${Math.max(0, names.length - 3)}.`,
      register,
      emptyMessage: "No reviewed assessments in scope.",
    };
  }
  if (type === "field" || type === "comprehensive") {
    const rows: unknown[][] = empty ? [] : [
      [names[0], "2026-01-15", "Illegal fishing", "Open", "HIGH", stress ? NARRATIVE : "Near the northern marker buoy"],
      [names[1], "2026-01-15", "Anchoring on coral", "Resolved", "MEDIUM", "Western reef edge"],
      [names[4], "Not recorded", "Not recorded", "Investigating", "Not assessed", "Not recorded"],
      ["No MPA recorded", "2026-01-10", "Illegal fishing", "Resolved", "LOW", '=HYPERLINK("http://evil.example","click")'],
    ];
    if (stress) for (let index = 0; index < 90; index += 1) rows.push([names[index % names.length], `2025-${String(1 + (index % 12)).padStart(2, "0")}-0${1 + (index % 9)}`, "Illegal fishing using fine-mesh nets (compressor fishing)", index % 2 ? "Open" : "Resolved", "MEDIUM", index === 7 ? UNBROKEN : index % 5 === 0 ? NARRATIVE : "Northern boundary near Marker 3"]);
    if (unicode) rows.push(["Santo Niño Marine Reserve", "2026-02-02", "Fine ₱5,000 imposed ≥ 2nd offence", "Resolved ✓", "LOW", SYMBOLS]);
    model.incidents = { rows, emptyMessage: "No approved field incidents for the MPAs in scope." };
  }
  if (type === "ecosystem" || type === "comprehensive") {
    const rows: unknown[][] = empty ? [] : [
      [names[0], "Mangrove", "Baseline coverage", "12.500 hectares", "2024-05-01", "Healthy", "Verified", "CENRO baseline survey 2024"],
      [names[0], "Coral reef", "Monitoring observation", "45.000 percent", "2025-06-01", "Fair", "Verified", "Not recorded"],
      [names[1], "Seagrass", "Unknown / legacy", "Not recorded", "Not recorded", "Not recorded", "Unreviewed", "Not recorded"],
    ];
    if (stress) for (let index = 0; index < 50; index += 1) rows.push([names[index % names.length], "Seagrass", "Monitoring observation", `${(index * 1234.5678).toFixed(3)} hectares`, "2025-07-04", "Fair", "Verified", index === 3 ? UNBROKEN : "Western Philippines University – Palawan Council for Sustainable Development joint seagrass monitoring transect survey, 2025 dry season"]);
    if (unicode) rows.push(["Laguna de Señora Peñafrancia", "Coral reef", "Monitoring observation", "≥ 30.000 percent", "2025-09-09", "Good ✓", "Verified", "Survey → transect 2, 28°C"]);
    model.ecosystems = { rows, emptyMessage: "No ecosystem records for the MPAs in scope." };
  }
  if (type === "ordinance" || type === "comprehensive" || type === "management") {
    model.legal = {
      heading: type === "management" ? "Linked legal history" : "Ordinance register",
      subtitle: empty ? "No linked ordinances" : "Every ordinance linked to the MPAs in scope, with its recorded status and the system's current legal effect",
      records: empty ? [] : legalRecords(names.slice(0, 5), stress),
      emptyMessage: "No ordinances linked to the MPAs in scope.",
      note: "Current Legal Effect is the system's determination from the recorded ordinances and their relationships; it is not a legal ruling.",
    };
  }
  return model;
}
