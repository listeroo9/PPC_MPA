import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { comprehensiveCsvFiles, comprehensiveZipName, manilaDateTime, SUMMARY_PATH, zipExportFiles } from "./reportExport.ts";

const summary = {
  reportLabel: "Comprehensive MPA Report",
  systemName: "Test System",
  generatedAt: new Date("2026-12-20T16:30:00Z"), // 2026-12-21 00:30 in Asia/Manila
  filters: [["MPA lifecycle", "Active MPAs"], ["Selected MPA", "All in lifecycle filter"]] as const,
  datasets: [{ label: "Ecosystem records", status: "ready" as const }],
  figures: [["Calculated area (ha)", 27.341357, "Complete: 2 of 2 MPAs"]] as const,
};
const sections = [
  { path: "01-mpa-monitoring.csv", title: "MPA monitoring", headers: ["MPA", "Calculated area ha"], rows: [["Santo Niño Reserve", 21.829012], ["=HYPERLINK(\"x\")", -1.5]] },
  { path: "06-field-incidents.csv", title: "Approved field incidents", headers: ["Incident ID"], rows: [] },
];

test("generation time is written in Asia/Manila, whatever the runtime time zone", () => {
  assert.equal(manilaDateTime(summary.generatedAt), "2026-12-21 00:30");
  assert.equal(comprehensiveZipName("all", summary.generatedAt), "PPC_MPA_Comprehensive_MPA_Report_all_years_2026-12-21.zip");
  assert.equal(comprehensiveZipName("2025", summary.generatedAt), "PPC_MPA_Comprehensive_MPA_Report_2025_2026-12-21.zip");
});

test("the summary lists scope, filters, availability, per-file record counts and figures; each section is its own file", () => {
  const files = comprehensiveCsvFiles(summary, sections);
  assert.deepEqual(files.map((file) => file.path), [SUMMARY_PATH, "01-mpa-monitoring.csv", "06-field-incidents.csv"]);
  const text = files[0].text;
  assert.equal(text.charCodeAt(0), 0xfeff);
  assert.match(text, /^\uFEFF"Section","Item","Value","Note"\n/);
  assert.match(text, /"Report","Generated \(Asia\/Manila\)","2026-12-21 00:30","Generated from persisted records"/);
  assert.match(text, /"Filters","MPA lifecycle","Active MPAs",""/);
  assert.match(text, /"Dataset availability","Ecosystem records","Loaded",""/);
  assert.match(text, /"Files","01-mpa-monitoring.csv","2","MPA monitoring \(records\)"/);
  assert.match(text, /"Files","06-field-incidents.csv","0","Approved field incidents \(records\)"/);
  assert.match(text, /"Figures","Calculated area \(ha\)","27.341357","Complete: 2 of 2 MPAs"/, "full precision");
  assert.equal(files[1].records, 2);
  assert.equal(files[1].text, '\uFEFF"MPA","Calculated area ha"\n"Santo Niño Reserve","21.829012"\n"\'=HYPERLINK(""x"")","-1.5"', "protected formula, negative number kept");
  assert.equal(files[2].text, '\uFEFF"Incident ID"', "an empty section keeps its header row");
  assert.throws(() => comprehensiveCsvFiles(summary, [{ ...sections[0], path: "../x.csv" }]), /Unsafe/);
  assert.throws(() => comprehensiveCsvFiles(summary, [sections[0], sections[0]]), /duplicate/);
});

test("the ZIP holds exactly the files, byte for byte", async () => {
  const files = comprehensiveCsvFiles(summary, sections);
  const entries = unzipSync(await zipExportFiles(files));
  assert.deepEqual(Object.keys(entries).sort(), files.map((file) => file.path).sort());
  for (const file of files) {
    assert.deepEqual([...entries[file.path]], [...strToU8(file.text)], file.path);
    assert.deepEqual([...entries[file.path].slice(0, 3)], [0xef, 0xbb, 0xbf], `${file.path}: UTF-8 byte-order mark`);
    assert.equal(strFromU8(entries[file.path]).replace(/^\uFEFF/, ""), file.text.slice(1));
  }
});
