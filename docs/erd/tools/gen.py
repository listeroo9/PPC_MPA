"""Generate docs/erd/* (Markdown references + Mermaid ERD sources) from spec.txt.
Run: python -X utf8 gen.py <repo_root>
"""
import json, re, sys, os
from collections import OrderedDict, defaultdict

ROOT = sys.argv[1]
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "docs", "erd")
os.makedirs(OUT, exist_ok=True)

MODULES = OrderedDict([
    ("M1", ("Identity, authentication, sessions and Protected Authority", "erd-m1-identity-security")),
    ("M2", ("MPA profiles, spatial components and boundary versions", "erd-m2-mpa-spatial")),
    ("M3", ("Ordinances, legal provisions, relationships and activity icons", "erd-m3-ordinance-legal")),
    ("M4", ("Ordinance spatial provenance (declared areas, map references, coordinate sources)", "erd-m4-ordinance-spatial-provenance")),
    ("M5", ("Approvals, notifications, audit and system settings", "erd-m5-workflow-audit-settings")),
    ("M6", ("Field incident reporting and ecosystem inventory", "erd-m6-incidents-ecosystems")),
    ("M7", ("MPA MEAT assessment", "erd-m7-meat-assessment")),
    ("M8", ("Research access requests, grants, credentials and access logs", "erd-m8-research-access")),
])

# ------------------------------------------------------------------ parse spec
tables = OrderedDict()
fks, lgs = [], []
cur = None
for raw in open(os.path.join(HERE, "spec.txt"), encoding="utf8"):
    line = raw.rstrip("\n")
    if not line.strip() or (line.startswith("#") and not line.startswith("## ")):
        continue
    if line.startswith("## "):
        name, model, mod, cls, purpose, src = [p.strip() for p in line[3:].split("|")]
        cur = tables[name] = dict(name=name, model=model, module=mod, cls=cls, purpose=purpose, src=src, cols=[], notes=[])
    elif line.startswith("> "):
        kind, text = line[2:].split(":", 1)
        cur["notes"].append((kind.strip(), text.strip()))
    elif line.startswith("FK "):
        left, ondel, cname, flags, purpose = [p.strip() for p in line[3:].split("|")]
        m = re.match(r"(\w+)\.\(([\w,]+)\) -> (\w+)\.\(([\w,]+)\)", left)
        fks.append(dict(child=m[1], ccols=m[2].split(","), parent=m[3], pcols=m[4].split(","),
                        ondel=ondel, cname=cname, flags=flags.split(), purpose=purpose))
    elif line.startswith("LG "):
        left, card, basis, purpose = [p.strip() for p in line[3:].split("|")]
        m = re.match(r"(\w+)\.\(([\w,]+)\) -> (.+)$", left)
        lgs.append(dict(child=m[1], ccols=m[2].split(","), target=m[3], card=card, basis=basis, purpose=purpose))
    else:
        name, typ, null, default, desc = [p.strip() for p in line.split("|", 4)]
        cur["cols"].append(dict(name=name, type=typ, null=(null == "Y"), default=default, desc=desc))

for fk in fks:
    for t, cols in ((fk["child"], fk["ccols"]), (fk["parent"], fk["pcols"])):
        assert t in tables, t
        names = [c["name"] for c in tables[t]["cols"]]
        for c in cols:
            assert c in names, (t, c)

PK = {t: [tables[t]["cols"][0]["name"]] for t in tables}
PK["ordinance_mpas"] = ["ordinance_id", "mpa_id"]
# single-column, unconditional UNIQUE constraints (besides PK)
UK1 = {("roles", "role_code"), ("users", "email"), ("mpas", "legacy_mpa_id"), ("ordinances", "legacy_ordinance_id"),
       ("meat_items", "item_code"), ("meat_items", "sequence_number"), ("field_incident_analysis", "incident_id"),
       ("research_api_clients", "token_prefix"), ("research_api_clients", "token_hash"),
       ("research_api_claims", "claim_prefix"), ("research_api_claims", "claim_hash"),
       ("research_access_grants", "request_id"), ("research_access_grant_items", "source_request_item_id")}
# child FK column that is unique => child side 0..1 (partial unique WHERE col IS NOT NULL counts as unique)
UNIQUE_CHILD = {("field_incident_analysis", "incident_id"), ("research_access_grants", "request_id"),
                ("research_access_grant_items", "source_request_item_id"), ("research_api_claims", "research_client_id")}

def col(t, c):
    return next(x for x in tables[t]["cols"] if x["name"] == c)

def fk_mandatory(fk):
    return all(not col(fk["child"], c)["null"] for c in fk["ccols"])

def fk_child_unique(fk):
    return (fk["child"], fk["ccols"][0]) in UNIQUE_CHILD

def card_text(fk):
    return "1 : 0..1" if fk_child_unique(fk) else "1 : 0..N"

def opt_text(fk):
    return "Mandatory (FK NOT NULL: every child has a parent)" if fk_mandatory(fk) else "Optional (FK nullable: parent 0..1)"

def n_constraints(fk):
    return 2 if "duplicate" in fk["flags"] else 1

def mtype(t):
    return t.replace(", ", "_").replace(",", "_").replace(" ", "_")

def esc(s):
    return s.replace('"', "'")

fk_cols = defaultdict(set)
for fk in fks:
    for c in fk["ccols"]:
        fk_cols[fk["child"]].add(c)

# ------------------------------------------------------------------ Django cross-check
models = json.load(open(os.path.join(HERE, "models_clean.json"), encoding="utf8"))
disc = []
assert set(models) == set(tables), set(models) ^ set(tables)
for t, m in models.items():
    mcols = {f["column"]: f for f in m["fields"]}
    scols = {c["name"]: c for c in tables[t]["cols"]}
    for c in scols:
        if c not in mcols:
            disc.append((t, c, f"Column exists in SQL but is not mapped by Django model {m['model']}."))
    for c in mcols:
        if c not in scols:
            disc.append((t, c, f"Field mapped by Django model {m['model']} but not found in the SQL definition."))
    for c, f in mcols.items():
        if c in scols and f["null"] != scols[c]["null"] and not f["pk"]:
            disc.append((t, c, f"Nullability differs: SQL {'NULL' if scols[c]['null'] else 'NOT NULL'}, Django null={f['null']}."))
    sql_fk = {}
    for fk in fks:
        if fk["child"] == t:
            for c in fk["ccols"]:
                sql_fk.setdefault(c, []).append(fk)
    for c, f in mcols.items():
        if "fk" in f:
            simple = [x for x in sql_fk.get(c, []) if len(x["ccols"]) == 1]
            comp = [x for x in sql_fk.get(c, []) if len(x["ccols"]) > 1]
            if not simple and comp:
                disc.append((t, c, f"Django models a simple ForeignKey to {f['fk']}; SQL has only the composite FK {comp[0]['cname']} ({', '.join(comp[0]['ccols'])})."))
            elif not simple and not comp:
                disc.append((t, c, f"Django ForeignKey to {f['fk']} has no SQL FK constraint."))
            elif simple:
                sd = simple[0]["ondel"].replace(" ", "_")
                md = {"RESTRICT": "RESTRICT", "SET_NULL": "SET_NULL", "CASCADE": "CASCADE", "DO_NOTHING": "DO_NOTHING", "PROTECT": "PROTECT"}.get(f["on_delete"], f["on_delete"])
                if md not in (sd,):
                    disc.append((t, c, f"on_delete differs: SQL ON DELETE {simple[0]['ondel']}, Django on_delete={f['on_delete']} (database behaviour is the SQL one)."))
        elif c in sql_fk and not any(len(x["ccols"]) > 1 for x in sql_fk[c]) and not f["pk"]:
            disc.append((t, c, f"SQL FK {sql_fk[c][0]['cname']} exists but Django maps a plain field."))

# ------------------------------------------------------------------ Mermaid helpers
INIT = '%%{init: {"theme": "neutral", "er": {"layoutDirection": "TB", "minEntityWidth": 100, "entityPadding": 12, "fontSize": 13}}}%%'

def entity_block(t, mode, alias=None, keep_cols=None):
    lines = []
    head = f'  {t}["{alias}"]' if alias else f"  {t}"
    cols = tables[t]["cols"]
    if mode == "stub":
        cols = [c for c in cols if c["name"] in (keep_cols or set(PK[t]))]
    elif mode == "keys":
        cols = [c for c in cols if c["name"] in PK[t] or c["name"] in (keep_cols or set())]
    out = []
    for c in cols:
        keys = []
        if c["name"] in PK[t]:
            keys.append("PK")
        if c["name"] in fk_cols[t]:
            keys.append("FK")
        if (t, c["name"]) in UK1:
            keys.append("UK")
        cm = []
        if mode == "full":
            if not c["null"] and c["name"] not in PK[t]:
                cm.append("NN")
            if "GENERATED" in c["default"]:
                cm.append("generated")
            if c["type"].startswith("geometry"):
                cm.append("SRID 4326")
            if t == "ordinance_spatial_sources" and c["name"] == "boundary_version_id":
                cm.append("composite FK only")
        s = f"    {mtype(c['type'])} {c['name']}"
        if keys:
            s += " " + ", ".join(keys)
        if cm:
            s += f' "{"; ".join(cm)}"'
        out.append(s)
    if not out:
        return head
    return head + " {\n" + "\n".join(out) + "\n  }"

def edge(fk, label=None, mand=None, uniq=None):
    mand = fk_mandatory(fk) if mand is None else mand
    uniq = fk_child_unique(fk) if uniq is None else uniq
    left = "||" if mand else "|o"
    right = "o|" if uniq else "o{"
    lab = label or ("(" + ", ".join(fk["ccols"]) + ")" if len(fk["ccols"]) > 1 else fk["ccols"][0])
    if len(fk["ccols"]) > 1 and not label:
        lab += " composite"
    if "notvalid" in fk["flags"] and not label:
        lab += " NOT VALID"
    return f'  {fk["parent"]} {left}--{right} {fk["child"]} : "{esc(lab)}"'

def logical_edges(only_tables=None):
    out = []
    for lg in lgs:
        if lg["target"] != "users.(user_id)":
            continue
        if only_tables is not None and lg["child"] not in only_tables:
            continue
        right = "o|" if "0..1" in lg["card"] else "o{"
        out.append(f'  users ||..{right} {lg["child"]} : "logical, no FK: user_id"')
    return out

def write(name, text):
    with open(os.path.join(OUT, name), "w", encoding="utf8", newline="\n") as f:
        f.write(text)

# ------------------------------------------------------------------ master ERD
L = ["%% PPC MPA - COMPLETE MASTER ERD (attribute level). Generated from the effective repository schema",
     "%% (database/ppc_mpa_schema.sql + migrations 001-020 + Django identity 0001-0004). 42 application-owned tables.",
     "%% Solid line = physical FOREIGN KEY constraint. Dashed line = logical relationship WITHOUT an FK (label says so).",
     "%% Types: '_' inside parentheses stands for a comma, e.g. numeric(14_4) = numeric(14,4); geometry(MultiPolygon_4326).",
     "%% NN = NOT NULL. UK = single-column unconditional UNIQUE. Composite/partial uniques: see DATABASE_DATA_DICTIONARY.md.",
     INIT.replace('"TB"', '"LR"'), "erDiagram"]
for t in tables:
    L.append(entity_block(t, "full"))
for fk in fks:
    L.append(edge(fk))
L += logical_edges()
write("erd-00-master-complete.mmd", "\n".join(L) + "\n")

# ------------------------------------------------------------------ overview ERD
principal = [fk for fk in fks if "attr" not in fk["flags"]]
omitted_attr = [fk for fk in fks if "attr" in fk["flags"]]
groups = OrderedDict()
for fk in principal:
    groups.setdefault((fk["parent"], fk["child"]), []).append(fk)
keep = defaultdict(set)
for (p, c), g in groups.items():
    for fk in g:
        keep[c].update(fk["ccols"])
L = ["%% PPC MPA - OVERVIEW ERD for the manuscript (Chapter 4). NOT the complete attribute-level model.",
     "%% All 42 application-owned tables; only PK and the FK columns of the drawn relationships are shown.",
     f"%% Omitted: non-key attributes and {len(omitted_attr)} user-attribution FKs (created_by, reviewed_by, revoked_by ...) to users.",
     "%% Where one table has several FKs to the same parent, they are drawn as ONE line whose label lists the columns.",
     "%% Solid = physical FK; dashed = logical relationship without an FK. Full detail: erd-00-master-complete.mmd.",
     INIT.replace('"fontSize": 13', '"fontSize": 14'), "erDiagram"]
for t in tables:
    L.append(entity_block(t, "keys", keep_cols=keep[t]))
def group_edge(g):
    cols = []
    for fk in g:
        s = "(" + ", ".join(fk["ccols"]) + ")" if len(fk["ccols"]) > 1 else fk["ccols"][0]
        if s not in cols:
            cols.append(s)
    simple = {fk["ccols"][0] for fk in g if len(fk["ccols"]) == 1}
    cols = [s for s in cols if not (s.startswith("(") and s[1:].split(",")[0] in simple)]
    mand = all(fk_mandatory(fk) for fk in g)
    uniq = len(g) == 1 and fk_child_unique(g[0])
    return edge(g[0], label=" / ".join(cols), mand=mand, uniq=uniq)

PANELS = OrderedDict([
    ("a", ("MPA, spatial components, MEAT, field incidents and ecosystems", ["M2", "M7", "M6"])),
    ("b", ("Ordinances, legal provisions and spatial provenance", ["M3", "M4"])),
    ("c", ("Identity, Protected Authority, approvals, notifications, audit and settings", ["M1", "M5"])),
    ("d", ("Research access requests, grants, credentials and access logs", ["M8"])),
])
panel_info = OrderedDict()
for pid, (ptitle, mods) in PANELS.items():
    core = [t for t in tables if tables[t]["module"] in mods]
    pg = [(k, g) for k, g in groups.items() if k[1] in core]
    refs = OrderedDict()
    for (p, c), g in pg:
        if p not in core:
            refs.setdefault(p, set()).update(x for fk in g for x in fk["pcols"])
    PL = [f"%% PPC MPA - OVERVIEW ERD, PANEL {pid.upper()}: {ptitle}.",
          "%% Overview (not the complete attribute-level model): PK and relationship FK columns only; user-attribution FKs omitted;",
          "%% several FKs between the same two tables are drawn as one line whose label lists the columns.",
          "%% Entities labelled 'shared ...' are core in another panel and show key columns only. Solid = physical FK; dashed = logical, no FK.",
          INIT.replace('"fontSize": 13', '"fontSize": 14'), "erDiagram"]
    for t in core:
        PL.append(entity_block(t, "keys", keep_cols=keep[t]))
    for r, pcols in refs.items():
        home = [k for k, v in PANELS.items() if tables[r]["module"] in v[1]][0]
        PL.append(entity_block(r, "stub", alias=f"{r} (shared, see panel {home.upper()})", keep_cols=set(PK[r]) | pcols))
    for k, g in pg:
        PL.append(group_edge(g))
    PL += logical_edges(set(core))
    fname = f"erd-01{pid}-overview-panel-{pid}"
    panel_info[pid] = dict(file=fname, title=ptitle, core=core, shared=list(refs), edges=len(pg))
    write(fname + ".mmd", chr(10).join(PL) + chr(10))
assert sorted(t for v in panel_info.values() for t in v["core"]) == sorted(tables)

overview_edges = 0
for (p, c), g in groups.items():
    cols = []
    for fk in g:
        s = "(" + ", ".join(fk["ccols"]) + ")" if len(fk["ccols"]) > 1 else fk["ccols"][0]
        if s not in cols:
            cols.append(s)
    # drop composite entries already covered by a simple FK on the same leading column in this group
    simple = {fk["ccols"][0] for fk in g if len(fk["ccols"]) == 1}
    cols = [s for s in cols if not (s.startswith("(") and s[1:].split(",")[0] in simple)]
    mand = all(fk_mandatory(fk) for fk in g)
    uniq = len(g) == 1 and fk_child_unique(g[0])
    L.append(edge(g[0], label=" / ".join(cols), mand=mand, uniq=uniq))
    overview_edges += 1
L += logical_edges()
write("erd-01-overview-manuscript.mmd", "\n".join(L) + "\n")

# ------------------------------------------------------------------ modular ERDs
module_files = {}
shared_usage = defaultdict(set)
for mid, (title, fname) in MODULES.items():
    core = [t for t in tables if tables[t]["module"] == mid]
    edges_m = [fk for fk in fks if fk["child"] in core]
    refs = OrderedDict()
    for fk in edges_m:
        if fk["parent"] not in core:
            refs.setdefault(fk["parent"], set()).update(fk["pcols"])
    if mid == "M1":
        pass
    L = [f"%% PPC MPA - MODULE {mid}: {title}.",
         "%% Core entities show all attributes. Entities labelled 'shared ...' belong to another module and show key columns only.",
         "%% Solid = physical FK; dashed = logical relationship without an FK. Types: '_' inside parentheses = comma.",
         INIT, "erDiagram"]
    for t in core:
        L.append(entity_block(t, "full"))
    for r, pcols in refs.items():
        home = tables[r]["module"]
        shared_usage[r].add(mid)
        L.append(entity_block(r, "stub", alias=f"{r} (shared, see {home})", keep_cols=set(PK[r]) | pcols))
    for fk in edges_m:
        L.append(edge(fk))
    L += logical_edges(set(core))
    module_files[mid] = (fname, core, list(refs))
    write(fname + ".mmd", "\n".join(L) + "\n")

covered = set()
for mid, (_, core, _) in module_files.items():
    covered.update(core)
assert covered == set(tables), set(tables) - covered

# ------------------------------------------------------------------ counts
n_fk_lines = len(fks)
n_fk_constraints = sum(n_constraints(fk) for fk in fks)
n_composite = sum(1 for fk in fks if len(fk["ccols"]) > 1)
n_composite_overlap = sum(1 for fk in fks if len(fk["ccols"]) > 1 and any(
    o is not fk and o["child"] == fk["child"] and len(o["ccols"]) == 1 and o["ccols"][0] == fk["ccols"][0] and o["parent"] == fk["parent"] for o in fks))
pairs = {(fk["parent"], fk["child"]) for fk in fks}
n_self = sum(1 for fk in fks if fk["parent"] == fk["child"])
by_ondel = defaultdict(int)
for fk in fks:
    by_ondel[fk["ondel"]] += n_constraints(fk)
n_users = sum(1 for fk in fks if fk["parent"] == "users")
n_notvalid = sum(1 for fk in fks if "notvalid" in fk["flags"])
n_cols = sum(len(t["cols"]) for t in tables.values())
counts = dict(n_fk_lines=n_fk_lines, n_fk_constraints=n_fk_constraints, n_composite=n_composite,
              n_composite_overlap=n_composite_overlap, n_pairs=len(pairs), n_self=n_self, by_ondel=dict(by_ondel),
              n_users=n_users, n_notvalid=n_notvalid, n_cols=n_cols, n_logical=len(lgs), overview_edges=overview_edges,
              n_attr_omitted=len(omitted_attr), n_tables=len(tables))
json.dump(counts, open(os.path.join(HERE, "counts.json"), "w"), indent=1)

# ------------------------------------------------------------------ data dictionary
D = []
D.append("# PPC MPA — Database Data Dictionary\n")
D.append("Every physical column of the **42 application-owned tables** in the effective schema derived from the repository: "
         "`database/ppc_mpa_schema.sql`, SQL migrations `001`–`019` (applied in order), and the four Django `identity` migrations. "
         "It describes structure only: no data, credentials or secret values. It has **not** been checked against the production database.\n")
D.append("Conventions: **Nullable** `NO` = `NOT NULL`. **Key / Constraint**: `PK` primary key, `FK →` foreign key (with `ON DELETE` rule), "
         "`UK` single-column unique constraint, `GEN` generated column. Composite and partial (conditional) unique rules, CHECK constraints, "
         "indexes and triggers are listed under each table. `(app: …)` in the Default column means the value is supplied by Django, "
         "not by a database `DEFAULT`. Enumerated types list their allowed values in the Description. Constraints marked `NOT VALID` "
         "enforce every new or updated row but were not checked against pre-existing rows.\n")
D.append("Sensitive columns (`password_hash`, `token_hash`, `claim_hash`, `status_hash`, `otp_hash`, `totp_secret_enc`) are documented "
         "by structural purpose only.\n")
D.append("## Contents\n")
for mid, (title, _) in MODULES.items():
    D.append(f"- **{mid} — {title}:** " + ", ".join(f"[`{t}`](#{t.replace('_', '_')})" for t in tables if tables[t]["module"] == mid))
D.append("")
for mid, (title, _) in MODULES.items():
    D.append(f"## {mid} — {title}\n")
    for t in [t for t in tables if tables[t]["module"] == mid]:
        T = tables[t]
        D.append(f"### {t}\n")
        D.append(f"- **Model:** `{T['model']}` · **Class:** {T['cls']} · **Defined in:** {T['src']}")
        D.append(f"- **Purpose:** {T['purpose'].replace('<', '&lt;')}")
        D.append(f"- **Primary key:** `{', '.join(PK[t])}`" + (" (composite)" if len(PK[t]) > 1 else ""))
        D.append("")
        D.append("| Column | PostgreSQL Data Type | Nullable | Key / Constraint | Default | Description |")
        D.append("|---|---|---|---|---|---|")
        for c in T["cols"]:
            k = []
            if c["name"] in PK[t]:
                k.append("PK")
            for fk in fks:
                if fk["child"] == t and c["name"] in fk["ccols"]:
                    tgt = f"{fk['parent']}.{fk['pcols'][fk['ccols'].index(c['name'])]}"
                    s = f"FK → `{tgt}` ({fk['ondel']})"
                    if len(fk["ccols"]) > 1:
                        s += " composite" + (" NOT VALID" if "notvalid" in fk["flags"] else "")
                    k.append(s)
            if (t, c["name"]) in UK1:
                k.append("UK")
            if "GENERATED" in c["default"]:
                k.append("GEN")
            for lg in lgs:
                if lg["child"] == t and c["name"] in lg["ccols"]:
                    k.append("logical ref (no FK)")
            typ = c["type"]
            dflt = c["default"] or "—"
            if "GENERATED" in dflt:
                dflt = "GENERATED ALWAYS AS (CASE WHEN icon_key ~ '^custom:<uuid>$' THEN substr(icon_key, 8)::uuid END) STORED"
            D.append(f"| `{c['name']}` | `{typ}` | {'YES' if c['null'] else 'NO'} | {'; '.join(k) or '—'} | {dflt.replace('<', '&lt;')} | {c['desc'].replace('<', '&lt;')} |")
        D.append("")
        labels = {"UK": "Unique", "CK": "Check", "IX": "Indexes", "TRG": "Triggers", "NOTE": "Note"}
        for kind, text in T["notes"]:
            D.append(f"- **{labels.get(kind, kind)}:** {text}")
        D.append("")
D.append("## Enumerated PostgreSQL types (effective values)\n")
ENUMS = [("user_status", "active, inactive, suspended"), ("mpa_status", "active, pending, review, archived"),
         ("geometry_lifecycle_status", "candidate, needs_review, verified, published, rejected"),
         ("verification_status", "unreviewed, reviewed, verified, rejected, unresolved"),
         ("ordinance_status", "active, amended, replaced, repealed"),
         ("ordinance_lifecycle_status (002)", "active, retired"),
         ("ordinance_rule_type", "prohibited, conditional, exception, penalty, management, governance, other, permitted (002)"),
         ("ordinance_relationship_type", "amends, replaces, repeals, references"),
         ("coordinate_source_type", "geographic-dms, geographic-decimal, projected, local-grid, bearing-distance, unknown, geographic-ddm, projected-xy, textual-boundary, map-reference (last four added by 003)"),
         ("spatial_point_status", "unresolved, unreviewed, verified, rejected"),
         ("assessment_status", "draft, submitted, reviewed, returned"),
         ("incident_review_status", "draft, pending_review, approved, returned"),
         ("incident_report_source", "staff_observation, witness_report, patrol_report, phone_radio, barangay_agency_referral, other"),
         ("incident_location_certainty", "exact, approximate, unknown"),
         ("approval_request_type", "ordinance, mpa_boundary, mpa, mpa_component (last two added by 004)"),
         ("approval_action", "create, update, delete, archive, retire, reactivate (004), amend, replace, repeal (015)"),
         ("approval_status", "pending, approved, rejected"),
         ("boundary_version_status (001)", "draft, pending, current, historical, rejected"),
         ("spatial_component_status (001)", "active, retired"),
         ("ecosystem_record_kind (003)", "baseline, monitoring")]
D.append("| Type | Values |\n|---|---|")
for n, v in ENUMS:
    D.append(f"| `{n}` | {v} |")
D.append("\nOther status columns are `varchar` restricted by CHECK constraints (research, authority, incident operational status, activity icon category); their values are given in each column description.\n")
D.append(f"_Totals: {len(tables)} tables, {n_cols} physical columns. Derived from the repository schema at commit 58cedb5 plus migration 020 (MEAT assessment lifecycle); update this file if a schema migration is added._\n")
write("DATABASE_DATA_DICTIONARY.md", "\n".join(D))

# ------------------------------------------------------------------ relationship inventory
R = []
R.append("# PPC MPA — Database Relationship and Cardinality Inventory\n")
R.append("All physical foreign keys between the 42 application-owned tables, then the logical (application-enforced) relationships that have "
         "no FK, the database trigger guards that change deletion or update behaviour, and the partial unique indexes that act as "
         "conditional cardinality rules. Source: repository SQL (base schema + migrations 001–019) and Django identity migrations; "
         "not verified against production.\n")
R.append("## Counting rules\n")
R.append(f"- **{n_fk_lines} foreign-key relationships** (one row per distinct child column set → parent). This is the number of lines in the master ERD.")
R.append(f"- **{n_fk_constraints} FK constraints** expected in a fresh database: one more than the relationships because `field_incidents.reviewed_by` "
         "receives two identical constraints (an inline FK from the base schema plus `fk_field_incidents_reviewed_by` from migration 006).")
R.append(f"- {n_composite} of the relationships are **composite** (multi-column) FKs; {n_composite_overlap} of those sit on top of a simple FK on the same leading column "
         "(they add a same-MPA / same-component rule rather than a new link).")
R.append(f"- {len(pairs)} distinct parent→child table pairs; {n_self} self-referencing relationships; {n_users} relationships point to `users`.")
R.append(f"- Deletion behaviour (constraints): " + ", ".join(f"{k} {v}" for k, v in sorted(by_ondel.items())) + ". No FK uses ON UPDATE actions (all default NO ACTION on update; keys are immutable UUIDs).")
R.append(f"- {n_notvalid} FKs are `NOT VALID` (enforced for new/updated rows only).")
R.append(f"- {len(lgs)} logical relationships without an FK are listed separately.\n")
R.append("**Cardinality** is read from the schema: a unique FK column (unique constraint or a unique index on the non-NULL values) gives `1 : 0..1`, otherwise `1 : 0..N`. "
         "**Optionality** describes the child side: a `NOT NULL` FK means every child row must have a parent; a nullable FK means the child may have none. "
         "A parent row never requires children (no database rule enforces \"at least one\"; where the application requires it, it is noted).\n")
R.append("## 1. Physical foreign keys\n")
R.append("| # | Parent Entity | Child Entity | Foreign Key | Cardinality | Optionality | Deletion Behavior | Constraint | Notes | Purpose |")
R.append("|---|---|---|---|---|---|---|---|---|---|")
for i, fk in enumerate(fks, 1):
    note = []
    if len(fk["ccols"]) > 1:
        note.append("composite → (" + ", ".join(fk["pcols"]) + ")")
    if "notvalid" in fk["flags"]:
        note.append("NOT VALID")
    if "self" in fk["flags"]:
        note.append("self-referencing")
    if "junction" in fk["flags"]:
        note.append("junction")
    if "generated" in fk["flags"]:
        note.append("FK on generated column")
    if "duplicate" in fk["flags"]:
        note.append("2 identical constraints")
    if "attr" in fk["flags"]:
        note.append("actor attribution")
    if "legacy" in fk["flags"]:
        note.append("legacy column")
    if "parallel" in fk["flags"]:
        note.append("parallel FK to same parent")
    R.append(f"| {i} | `{fk['parent']}` | `{fk['child']}` | `{', '.join(fk['ccols'])}` | {card_text(fk)} | {opt_text(fk)} | {fk['ondel']} | `{fk['cname']}` | {'; '.join(note) or '—'} | {fk['purpose']} |")
R.append("")
R.append("## 2. Many-to-many relationships (through junction or link entities)\n")
R.append("| Relationship | Implemented by | Notes |\n|---|---|---|")
R.append("| `ordinances` M:N `mpas` | `ordinance_mpas` (composite PK ordinance_id, mpa_id) | Pure junction table with attributes `relationship_scope`, `is_primary`. |")
R.append("| `ordinances` M:N `ordinances` | `ordinance_relationships` | Directed, typed (amends/replaces/repeals/references); unique per (source, target, type); no self-link. |")
R.append("| `research_access_request_items` M:N `mpas` / `ordinances` | `research_access_request_item_targets` | Exactly one of mpa_id / ordinance_id per row, matching the item's target_kind. |")
R.append("| `research_access_grant_items` M:N `mpas` / `ordinances` | `research_access_grant_item_targets` | Same pattern for approved targets. |")
R.append("| `effectiveness_assessments` M:N `meat_items` | `meat_assessment_responses` | Unique (assessment_id, meat_item_id); carries actual_points and remarks. |")
R.append("")
R.append("## 3. One-to-one and self-referencing relationships\n")
R.append("- **1 : 0..1 (physical):** `field_incidents` → `field_incident_analysis` (UNIQUE incident_id); `research_access_requests` → `research_access_grants` (UNIQUE request_id, nullable); "
         "`research_access_request_items` → `research_access_grant_items` (UNIQUE source_request_item_id); `research_api_clients` → `research_api_claims` (unique index on research_client_id WHERE NOT NULL).")
R.append("- **1 : 0..1 (logical):** `users` → `identity_user_email_verifications` (user_id is the PK; no FK).")
R.append("- **Self-referencing:** `mpa_spatial_components.parent_component_id` (component hierarchy; plus composite (parent_component_id, mpa_id) forcing the same MPA; cycles prevented by the backend) and "
         "`research_api_clients.rotated_from_client_id` (credential rotation chain; CHECK forbids pointing to itself).\n")
R.append("## 4. Logical relationships without a physical FK\n")
R.append("| Child | Column(s) | Refers to | Cardinality | Basis | Purpose |\n|---|---|---|---|---|---|")
for lg in lgs:
    R.append(f"| `{lg['child']}` | `{', '.join(lg['ccols'])}` | {lg['target']} | {lg['card']} | {lg['basis']} | {lg['purpose']} |")
R.append("")
R.append("Other application-enforced (not SQL) integrity rules that span relationships:\n")
APP_RULES = [
    "Child component boundaries must lie within their active parent component; parent cycles are rejected (backend service layer).",
    "A rule's `spatial_component_id`, and a component's establishing/revision ordinance, must belong to an MPA linked to that ordinance through `ordinance_mpas` (backend; validation SQL checks).",
    "Related ordinances (`ordinance_relationships`) must share at least one MPA (backend).",
    "Approval: requester and reviewer must differ, except the explicit Admin self-review path (SQL rule removed by migration 010; service enforces the rest). Only Admins approve/reject; Staff submit.",
    "Boundary approval promotes one version and historicalizes the previous current version in one transaction; the partial unique index guarantees one current version under races.",
    "MEAT: an assessment becomes `reviewed` only with exactly one response for each of the 48 catalogue items and a known `mpas.date_established`; only reviewed assessments are public/researcher-visible.",
    "Field incidents: public output only for `approved` incidents with a generalized location; reporter identity and exact `location` are never published; researchers get anonymous aggregates only.",
    "Ecosystems: only `verified` records are researcher-visible; `SIMULATED` rows are never exposed (also blocked from verification by a CHECK).",
    "Research: request status ↔ item decisions, per-item target limits and target eligibility are service-layer rules (migration 016 header); expiry (`expires_at`) is checked on every request; an expired credential cannot be rotated.",
    "Protected Authority: TOTP verification, lockout, waiting periods and who may propose/cosign are service-layer rules; SQL enforces states, the active-Admin requirement and last-holder protection.",
]
for r in APP_RULES:
    R.append(f"- {r}")
R.append("")
R.append("## 5. Database trigger guards that differ from plain FK behaviour\n")
R.append("These are database-level rules (not application code) that block deletes or updates even where the FK action alone would allow them.\n")
R.append("| Table | Trigger | Effect |\n|---|---|---|")
TRG = [
    ("approval_requests", "trg_prevent_final_approval_request_delete", "Approved or rejected requests cannot be deleted (pending ones can, if nothing references them)."),
    ("ordinance_spatial_sources", "trg_preserve_boundary_spatial_source", "A source linked to a boundary version cannot be deleted or unlinked."),
    ("ordinance_spatial_points", "trg_preserve_boundary_spatial_point", "Points of a boundary-linked source cannot be deleted or moved to another source."),
    ("ordinance_spatial_points", "trg_require_sequence_for_new_spatial_points", "New points need a sequence_number; it cannot be cleared."),
    ("users", "trg_users_removal_guard", "A removed user (deleted_at set) is permanent: status, role, email, password and deleted_at cannot change."),
    ("users", "trg_authority_holder_user_guard", "A user with a non-revoked Protected Authority assignment cannot be suspended, deactivated or demoted."),
    ("protected_authority_holders", "trg_authority_holder_guard / trg_authority_last_holder", "No DELETE; status only pending_enrollment→active|revoked, active→revoked; holder must be an active Admin; the last active holder cannot be removed (deferred)."),
    ("authority_requests", "trg_authority_request_guard", "No DELETE; must start proposed; terminal states and identity are immutable; cosign cannot change."),
    ("mpas", "trg_require_mpa_archive_timestamp", "Archiving requires archived_at; it cannot be cleared while archived."),
    ("ecosystem_records", "trg_ecosystem_verified_immutable", "A verified record cannot be edited until returned to unreviewed."),
    ("activity_icons", "trg_activity_icons_guard / trg_activity_icons_capacity", "Image and creation data immutable; category of a referenced icon frozen; at most 200 icons."),
    ("research_access_request_items / _targets", "trg_research_request_item_guard, trg_research_request_target_guard, deferred *_targets_present / *_removed", "Requested scope and targets immutable after decision; selected/assisted items must have targets."),
    ("research_access_grants / _items / _item_targets", "trg_research_grant_guard, trg_research_grant_item_guard, trg_research_grant_target_guard, deferred *_targets_present", "Grant contents frozen once a credential or claim exists; only narrowing/revocation allowed; selected items must have targets."),
    ("research_api_clients", "trg_research_client_grant_guard", "grant_id immutable; the grant must be confirmed and not revoked; scopes must be within the grant's live items."),
]
for a, b, c in TRG:
    R.append(f"| `{a}` | `{b}` | {c} |")
R.append("\nIn addition, the backend never hard-deletes most domain rows: MPAs are archived, components and ordinances are retired, users are soft-removed (`deleted_at`), "
         "and history tables are append-only. `ON DELETE RESTRICT` is therefore mainly a safety backstop. The only cascading FK is "
         "`meat_assessment_responses.assessment_id` (responses are deleted with their assessment).\n")
R.append("## 6. Partial unique indexes acting as conditional cardinality\n")
R.append("| Table | Index | Rule |\n|---|---|---|")
PU = [
    ("mpa_component_boundary_versions", "uq_mpa_component_boundary_versions_current", "At most one `current` version per component."),
    ("mpa_geometries", "uq_mpa_geometries_current", "At most one current legacy geometry per MPA."),
    ("approval_requests", "uq_approval_requests_pending_boundary_version", "At most one pending boundary request per proposed version."),
    ("notifications", "uq_notifications_deduplication_key", "Deduplication key unique when present."),
    ("ordinances", "uq_ordinances_known_identity", "(issuing_body, ordinance_number, date_enacted) unique when date_enacted is known."),
    ("ordinance_spatial_points", "uq_ordinance_spatial_points_source_sequence", "Unique sequence per spatial source when set."),
    ("ecosystem_records", "uq_ecosystem_verified_baseline", "At most one verified baseline per (MPA, ecosystem type)."),
    ("research_api_claims", "uq_research_api_claims_one_redeemed_per_request / _one_live_per_request / _client", "One redeemed and one live claim per request; a credential comes from at most one claim."),
    ("research_access_requests", "uq_research_access_requests_status_prefix / _status_hash", "Status-code prefix and digest unique when set."),
    ("protected_authority_holders", "uq_authority_holder_live_user / uq_authority_holder_live_bootstrap", "One non-revoked assignment per user; one live bootstrap assignment overall."),
    ("authority_requests", "uq_authority_request_open", "One open (proposed/accepted) request per (kind, subject)."),
    ("activity_icons", "activity_icons_category_name_uq / _category_image_uq", "Unique name (case-insensitive) and unique image per category (expression indexes, not partial)."),
    ("users", "idx_users_email_lower_unique", "Case-insensitive unique email (expression index)."),
]
for a, b, c in PU:
    R.append(f"| `{a}` | `{b}` | {c} |")
R.append("")
write("DATABASE_RELATIONSHIP_INVENTORY.md", "\n".join(R))

json.dump(dict(panels=panel_info, disc=disc, modules={k: dict(file=v[0], core=v[1], shared=v[2]) for k, v in module_files.items()},
               shared_usage={k: sorted(v) for k, v in shared_usage.items()}),
          open(os.path.join(HERE, "derived.json"), "w"), indent=1)
print(json.dumps(counts, indent=1))
print("discrepancies:", len(disc))
for k, v in panel_info.items():
    print("panel", k, v["file"], len(v["core"]), v["shared"], v["edges"])
for d in disc:
    print(" ", d)
for k, v in module_files.items():
    print(k, v[0], "core", len(v[1]), "shared", v[2])
