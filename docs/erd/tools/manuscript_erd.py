"""Manuscript ERDs: deterministic, explicitly arranged SVG diagrams generated from spec.txt.

Run from the repository root:
    python -X utf8 docs/erd/tools/manuscript_erd.py .
Writes docs/erd/manuscript/*.svg and docs/erd/manuscript/layout_report.json.
PNG conversion: node docs/erd/tools/manuscript-render.mjs .

Design units are typographic points (1 unit = 1 pt at the recommended display width), so a
diagram inserted at its recommended width prints its text at the sizes below.

Layout model
  * Each diagram is a list of COLUMNS; each column is a top-to-bottom list of entities.
  * Relationship lines are orthogonal and run only in the vertical GUTTERS between columns:
    box side -> horizontal stub -> private vertical lane in the gutter -> horizontal stub -> box side.
    A line can therefore never cross an entity box. Only entities in the same or adjacent columns
    may be related; anything else must be shown through a reference entity (asserted).
  * The child end attaches at the FK attribute row; parent ends are spread along the parent box.
"""
import json, os, re, sys
from collections import OrderedDict, defaultdict
from xml.sax.saxutils import escape
from PIL import ImageFont

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "docs", "erd", "manuscript")
os.makedirs(OUT, exist_ok=True)

# ------------------------------------------------------------------ typography (pt)
FONT_DIR = os.environ.get("ERD_FONT_DIR", r"C:\Windows\Fonts")
F_REG, F_BOLD = os.path.join(FONT_DIR, "arial.ttf"), os.path.join(FONT_DIR, "arialbd.ttf")
SZ_TITLE, SZ_HEAD, SZ_NAME, SZ_SMALL, SZ_NOTE = 11.5, 10.5, 9.5, 9.0, 9.0
ROW_H, HEAD_H, PAD, BOX_GAP = 13.5, 18.0, 5.0, 14.0
STUB, LANE_GAP, MARGIN = 19.0, 5.0, 10.0
INK, GREY, LINE = "#111111", "#444444", "#333333"
MARK_PITCH = 10.0
HEAD_FILL, REF_FILL = "#dde5ee", "#eeeeee"
_fonts = {}

def tw(text, size, bold=False):
    key = (size, bold)
    if key not in _fonts:
        _fonts[key] = ImageFont.truetype(F_BOLD if bold else F_REG, size * 10)
    return _fonts[key].getlength(text) / 10.0

# ------------------------------------------------------------------ parse spec.txt (same format as gen.py)
tables, fks, lgs, poly, cur = OrderedDict(), [], [], [], None
for raw in open(os.path.join(HERE, "spec.txt"), encoding="utf8"):
    line = raw.rstrip("\n")
    if not line.strip() or (line.startswith("#") and not line.startswith("## ")):
        continue
    if line.startswith("## "):
        name, model, mod, cls, purpose, src = [p.strip() for p in line[3:].split("|")]
        cur = tables[name] = dict(name=name, module=mod, cols=OrderedDict())
    elif line.startswith("> "):
        continue
    elif line.startswith("FK "):
        left, ondel, cname, flags, purpose = [p.strip() for p in line[3:].split("|")]
        m = re.match(r"(\w+)\.\(([\w,]+)\) -> (\w+)\.\(([\w,]+)\)", left)
        fks.append(dict(child=m[1], ccols=m[2].split(","), parent=m[3], pcols=m[4].split(","),
                        ondel=ondel, cname=cname, flags=flags.split()))
    elif line.startswith("LG "):
        left = line[3:].split("|")[0].strip()
        m = re.match(r"(\w+)\.\(([\w,]+)\) -> (\w+)\.\((\w+)\)$", left)
        if m:  # only table-to-table logical links are drawable (polymorphic ones are not)
            lgs.append(dict(child=m[1], ccols=[m[2]], parent=m[3], pcols=[m[4]], card="0..1" if "0..1" in line else "0..N"))
        else:  # polymorphic: marked LR in the box and explained in a note, never drawn as a line
            m = re.match(r"(\w+)\.\(([\w,]+)\) -> (.+)$", left)
            poly.append(dict(child=m[1], ccols=m[2].split(","), target=m[3].strip()))
    else:
        name, typ, null, default, desc = [p.strip() for p in line.split("|", 4)]
        cur["cols"][name] = dict(type=typ, null=(null == "Y"), generated="GENERATED" in default)

PK = {t: [next(iter(tables[t]["cols"]))] for t in tables}
PK["ordinance_mpas"] = ["ordinance_id", "mpa_id"]
UNIQUE_CHILD = {("field_incident_analysis", "incident_id"), ("research_access_grants", "request_id"),
                ("research_access_grant_items", "source_request_item_id"), ("research_api_claims", "research_client_id")}
ATTR = lambda fk: "attr" in fk["flags"]

# Drawn relationships: a composite FK that overlaps a simple FK (same child, parent, leading column) is
# folded into that simple FK as a note; a composite-only FK is drawn once, from its leading column.
def relationships():
    rels = []
    for fk in fks:
        if len(fk["ccols"]) > 1 and any(o is not fk and o["child"] == fk["child"] and o["parent"] == fk["parent"]
                                        and len(o["ccols"]) == 1 and o["ccols"][0] == fk["ccols"][0] for o in fks):
            continue
        notes = []
        for o in fks:
            if len(o["ccols"]) > 1 and o["child"] == fk["child"] and o["ccols"][0] == fk["ccols"][0]:
                notes.append(o)
        rels.append(dict(fk=fk, child=fk["child"], col=fk["ccols"][0], parent=fk["parent"],
                         mand=all(not tables[fk["child"]]["cols"][c]["null"] for c in fk["ccols"]),
                         uniq=(fk["child"], fk["ccols"][0]) in UNIQUE_CHILD, logical=False, composite=notes))
    for lg in lgs:
        rels.append(dict(fk=None, child=lg["child"], col=lg["ccols"][0], parent=lg["parent"], mand=True,
                         uniq=lg["card"] == "0..1", logical=True, composite=[]))
    return rels
RELS = relationships()
REL_BY_CHILDCOL = defaultdict(list)
for r in RELS:
    REL_BY_CHILDCOL[(r["child"], r["col"])].append(r)

# Relevant (non-key) attributes shown in the detailed manuscript modules. Everything else stays in the data dictionary.
RELEVANT = {
    "roles": ["role_code", "role_name"],
    "users": ["email", "display_name", "status", "must_change_password", "deleted_at"],
    "identity_refresh_token_sessions": ["user_id", "expires_at", "revoked_at"],
    "identity_login_mfa_challenges": ["user_id", "purpose", "expires_at", "consumed_at", "attempt_count"],
    "identity_user_email_verifications": ["email_verified", "verified_email", "email_verified_at"],
    "protected_authority_holders": ["status", "granted_how", "activated_at", "revoked_at", "totp_enrolled_at"],
    "authority_requests": ["kind", "state", "not_before", "expires_at", "decided_at"],
    "mpas": ["name", "mpa_type", "barangay", "declared_area_ha", "status", "date_established", "archived_at"],
    "mpa_spatial_components": ["name", "component_type", "boundary", "display_order", "status"],
    "mpa_component_boundary_versions": ["geometry", "status", "verification_status", "effective_date", "declared_area_ha"],
    "mpa_geometries": ["geometry", "geometry_status", "is_current"],
    "ordinances": ["ordinance_number", "title", "date_enacted", "effectivity_date", "issuing_body", "legal_status", "lifecycle_status"],
    "ordinance_mpas": ["relationship_scope", "is_primary"],
    "source_documents": ["file_name", "storage_key", "verification_status"],
    "ordinance_dates": ["date_role", "date_value"],
    "ordinance_sections": ["section_label", "sequence_number"],
    "ordinance_rules": ["rule_type", "icon_key", "rule_label", "penalty_amount", "penalty_currency"],
    "ordinance_relationships": ["relationship_type", "effective_date"],
    "activity_icons": ["name", "category", "is_active"],
    "ordinance_declared_areas": ["declared_value", "unit"],
    "ordinance_map_references": ["label", "reference_type"],
    "ordinance_spatial_sources": ["source_type", "raw_coordinate_text", "datum", "epsg_code"],
    "ordinance_spatial_points": ["latitude", "longitude", "geometry", "sequence_number"],
    "effectiveness_assessments": ["assessment_date", "status", "lifecycle_status", "evaluator_name"],
    "meat_items": ["item_code", "level_number", "max_points", "is_threshold", "sequence_number"],
    "meat_assessment_responses": ["actual_points"],
    "ecosystem_records": ["ecosystem_type", "area_value", "observation_date", "record_kind", "verification_status"],
    "field_incidents": ["violation_type", "status", "location", "occurred_at", "review_status"],
    "field_incident_analysis": ["summary", "suggested_severity"],
    "approval_requests": ["request_type", "action", "status", "proposed_payload", "submitted_at", "reviewed_at"],
    "notifications": ["notification_type", "is_read"],
    "audit_logs": ["action", "entity_type", "entity_id", "created_at"],
    "system_settings": ["setting_value", "updated_at"],
    "research_api_clients": ["status", "token_prefix", "scopes", "expires_at", "revoked_at"],
    "research_api_access_logs": ["requested_at", "path", "status_code", "scope", "target_filter_id"],
    "research_access_requests": ["requester_email", "requested_scopes", "status", "submitted_at"],
    "research_api_claims": ["claim_prefix", "expires_at", "claimed_at", "invalidated_at"],
    "research_access_request_items": ["scope", "target_kind", "target_mode", "decision"],
    "research_access_request_item_targets": ["target_kind", "origin"],
    "research_access_grants": ["researcher_confirmation", "revoked_at"],
    "research_access_grant_items": ["scope", "target_kind", "target_mode", "revoked_at"],
    "research_access_grant_item_targets": ["target_kind", "origin"],
}

def short_type(t):
    t = t.replace("timestamptz", "timestamptz").replace("geometry(MultiPolygon,4326)", "MultiPolygon 4326").replace("geometry(Point,4326)", "Point 4326")
    t = t.replace("character varying", "varchar")
    return t

# ------------------------------------------------------------------ diagram definitions
MODULE_NAME = {"M1": "Identity and Protected Authority", "M2": "MPA and spatial components",
               "M3": "Ordinance legal records and activity icons", "M4": "Ordinance spatial provenance",
               "M5": "Approvals, notifications, audit and settings", "M6": "Incidents and ecosystems",
               "M7": "MPA MEAT", "M8": "Research access"}
D = OrderedDict()
def diagram(did, title, mode, cols, principal, refs_home=None):
    D[did] = dict(id=did, title=title, mode=mode, cols=cols, principal=principal)

# Overview panels (keys only: PK + FK columns of drawn relationships; attribution FKs to users omitted)
diagram("ov-1-mpa-spatial-meat-incidents-ecosystems", "Overview panel 1 of 7 - MPA and spatial (M2), incidents and ecosystems (M6), MEAT (M7)", "keys",
        [["field_incident_analysis", "field_incidents", "effectiveness_assessments", "meat_assessment_responses", "meat_items"],
         ["mpas", "ordinances", "source_documents"],
         ["mpa_geometries", "mpa_spatial_components", "mpa_component_boundary_versions", "ecosystem_records"]],
        ["M2", "M6", "M7"])
diagram("ov-2-ordinance-legal-records", "Overview panel 2 of 7 - Ordinance legal records and activity icons (M3)", "keys",
        [["ordinance_mpas", "mpas", "ordinance_dates", "ordinance_relationships"],
         ["ordinances", "source_documents", "ordinance_sections"],
         ["ordinance_rules", "activity_icons", "mpa_spatial_components"]],
        ["M3"])
diagram("ov-3-ordinance-spatial-provenance", "Overview panel 3 of 7 - Ordinance spatial provenance (M4)", "keys",
        [["ordinances", "source_documents"],
         ["ordinance_declared_areas", "ordinance_map_references", "ordinance_spatial_sources"],
         ["mpa_spatial_components", "mpa_component_boundary_versions", "ordinance_spatial_points"]],
        ["M4"])
diagram("ov-4-identity-authority", "Overview panel 4 of 7 - Identity, sessions and Protected Authority (M1)", "keys",
        [["identity_refresh_token_sessions", "identity_login_mfa_challenges", "identity_user_email_verifications"],
         ["users", "roles"],
         ["protected_authority_holders", "authority_requests"]],
        ["M1"])
diagram("ov-5-approval-requests", "Overview panel 5 of 7 - Approval requests (M5)", "keys",
        [["approval_requests"],
         ["mpas", "mpa_spatial_components", "mpa_component_boundary_versions", "ordinances"]],
        ["M5"])
diagram("ov-6-notifications-audit-settings", "Overview panel 6 of 7 - Notifications, audit logs and settings (M5)", "keys",
        [["audit_logs", "system_settings"],
         ["approval_requests", "mpas", "ordinances", "mpa_spatial_components", "mpa_component_boundary_versions"],
         ["notifications", "users"]],
        ["M5"])
diagram("ov-7-research-access", "Overview panel 7 of 7 - Research access (M8)", "keys",
        [["research_access_requests", "research_api_claims", "research_api_clients"],
         ["research_access_request_items", "research_access_request_item_targets", "research_access_grants", "research_api_access_logs"],
         ["research_access_grant_items", "research_access_grant_item_targets", "mpas", "ordinances"]],
        ["M8"])

# Detailed modules (PK, all FK columns, selected attributes with types)
diagram("m1-identity-authority", "M1 - Identity, sessions and Protected Authority", "detail",
        [["identity_refresh_token_sessions", "identity_login_mfa_challenges", "identity_user_email_verifications"],
         ["users", "roles"],
         ["protected_authority_holders", "authority_requests"]], ["M1"])
diagram("m2-mpa-spatial", "M2 - MPA profiles, spatial components and boundary versions", "detail",
        [["mpas", "mpa_geometries", "ordinances"], ["mpa_spatial_components", "mpa_component_boundary_versions"]], ["M2"])
diagram("m3a-ordinance-records", "M3a - Ordinances, MPA links, source documents, dates, sections, relationships", "detail",
        [["mpas"], ["ordinance_mpas", "ordinance_relationships", "ordinance_dates"], ["ordinances", "source_documents", "ordinance_sections"]], ["M3"])
diagram("m3b-ordinance-rules-icons", "M3b - Ordinance rules (regulatory provisions) and activity icons", "detail",
        [["ordinances", "ordinance_sections", "source_documents"], ["ordinance_rules"], ["activity_icons", "mpa_spatial_components"]], ["M3"])
diagram("m4a-declared-areas-map-references", "M4a - Ordinance declared areas and map references", "detail",
        [["ordinance_declared_areas", "ordinance_map_references"],
         ["ordinances", "source_documents", "mpa_spatial_components"]], ["M4"])
diagram("m4b-spatial-sources-points", "M4b - Ordinance spatial sources and coordinate points", "detail",
        [["ordinance_spatial_sources", "ordinance_spatial_points"],
         ["ordinances", "ordinance_map_references", "source_documents", "mpa_spatial_components", "mpa_component_boundary_versions"]], ["M4"])
diagram("m5a-approval-requests", "M5a - Approval requests and their typed targets/results", "detail",
        [["approval_requests"], ["mpas", "mpa_spatial_components", "mpa_component_boundary_versions", "ordinances"]], ["M5"])
diagram("m5b-notifications-audit-settings", "M5b - Notifications, audit logs and system settings", "detail",
        [["audit_logs", "system_settings"], ["approval_requests", "mpas", "ordinances", "mpa_spatial_components", "mpa_component_boundary_versions"],
         ["notifications", "users"]], ["M5"])
diagram("m6-incidents-ecosystems", "M6 - Field incidents and ecosystem records", "detail",
        [["field_incident_analysis", "field_incidents"], ["mpas", "source_documents"], ["ecosystem_records"]], ["M6"])
diagram("m7-meat", "M7 - MPA MEAT assessment", "detail",
        [["mpas", "effectiveness_assessments"], ["meat_assessment_responses"], ["meat_items"]], ["M7"])
diagram("m8a-research-requests", "M8a - Research access requests, requested targets and claims", "detail",
        [["research_access_requests", "research_api_claims", "research_api_clients"], ["research_access_request_items", "research_access_request_item_targets"],
         ["mpas", "ordinances"]], ["M8"])
diagram("m8b-research-grants", "M8b - Research access grants, grant items and grant targets", "detail",
        [["research_access_requests", "research_access_request_items", "research_access_request_item_targets"],
         ["research_access_grants", "research_access_grant_items", "research_access_grant_item_targets"],
         ["mpas", "ordinances"]], ["M8"])
diagram("m8c-research-credentials-logs", "M8c - Research API credentials and access logs", "detail",
        [["research_access_grants", "research_access_grant_items"],
         ["research_api_clients", "research_api_access_logs"]], ["M8"])

# Entities that are principal in a modular diagram (each of the 42 tables exactly once across modules).
MODULE_PRINCIPAL = {
    "m3a-ordinance-records": ["ordinances", "ordinance_mpas", "source_documents", "ordinance_dates", "ordinance_sections", "ordinance_relationships"],
    "m3b-ordinance-rules-icons": ["ordinance_rules", "activity_icons"],
    "m4a-declared-areas-map-references": ["ordinance_declared_areas", "ordinance_map_references"],
    "m4b-spatial-sources-points": ["ordinance_spatial_sources", "ordinance_spatial_points"],
    "m5a-approval-requests": ["approval_requests"],
    "m5b-notifications-audit-settings": ["notifications", "audit_logs", "system_settings"],
    "m8a-research-requests": ["research_access_requests", "research_api_claims", "research_access_request_items", "research_access_request_item_targets"],
    "m8b-research-grants": ["research_access_grants", "research_access_grant_items", "research_access_grant_item_targets"],
    "m8c-research-credentials-logs": ["research_api_clients", "research_api_access_logs"],
    "ov-5-approval-requests": ["approval_requests"],
    "ov-6-notifications-audit-settings": ["notifications", "audit_logs", "system_settings"],
}

# ------------------------------------------------------------------ build one diagram
class Grow(Exception):
    pass

def build(dg, extra=None):
    extra = extra or {}
    mode = dg["mode"]
    entities = [t for col in dg["cols"] for t in col]
    assert len(entities) == len(set(entities)), dg["id"]
    if dg["id"] in MODULE_PRINCIPAL:
        principal = set(MODULE_PRINCIPAL[dg["id"]])
    else:
        principal = {t for t in entities if tables[t]["module"] in dg["principal"]}
    col_of = {t: i for i, col in enumerate(dg["cols"]) for t in col}

    # relationships drawn: child principal; attribution FKs to users are shown in-box, not drawn
    rels = []
    for r in RELS:
        if r["child"] not in principal:
            continue
        if r["fk"] is not None and ATTR(r["fk"]):
            continue
        assert r["parent"] in col_of, f"{dg['id']}: parent {r['parent']} of {r['child']}.{r['col']} not placed"
        assert abs(col_of[r["parent"]] - col_of[r["child"]]) <= 1, f"{dg['id']}: {r['child']}->{r['parent']} not adjacent"
        rels.append(dict(r))  # per-diagram copy: layout keys (g, py, lx ...) must not leak between diagrams

    for t in entities:  # every reference entity must be the parent of a drawn line (no orphan boxes)
        assert t in principal or any(r["parent"] == t for r in rels), (dg["id"], "orphan reference", t)

    # rows per entity
    rows = {}
    for t in entities:
        cols = tables[t]["cols"]
        if t not in principal:
            need = set(PK[t]) | {c for r in rels if r["parent"] == t for c in [PK[t][0]]}
            for r in rels:
                if r["parent"] == t and r["fk"] is not None:
                    need |= set(r["fk"]["pcols"])
            for r in rels:
                if r["parent"] == t:
                    for o in r["composite"]:
                        need |= set(o["pcols"])
            show = [c for c in cols if c in need]
        else:
            fkc = {c for (ch, c) in REL_BY_CHILDCOL if ch == t}
            drawn = {r["col"] for r in rels if r["child"] == t}
            comp_cols = {c for r in rels if r["child"] == t for o in r["composite"] for c in o["ccols"]}
            pc = {c for p_ in poly if p_["child"] == t for c in p_["ccols"]}
            if mode == "keys":
                show = [c for c in cols if c in PK[t] or c in drawn or c in comp_cols or c in pc]
            else:
                show = [c for c in cols if c in PK[t] or c in fkc or c in comp_cols or c in pc or c in RELEVANT.get(t, [])]
        rr = []
        for c in show:
            keys = []
            if c in PK[t]:
                keys.append("PK")
            rel_here = [r for r in REL_BY_CHILDCOL.get((t, c), [])]
            if any(not r["logical"] for r in rel_here) or (t, c) in {(t2, c2) for fk in fks for t2 in [fk["child"]] for c2 in fk["ccols"] if t2 == t}:
                keys.append("FK")
            if any(r["logical"] for r in rel_here) or (t in principal and any(p_["child"] == t and c in p_["ccols"] for p_ in poly)):
                keys.append("LR")
            star = any(r["composite"] or (r["fk"] is not None and len(r["fk"]["ccols"]) > 1) for r in rel_here)
            typ = short_type(cols[c]["type"]) if mode == "detail" else ""
            attr_target = None
            for r in rel_here:
                if r["fk"] is not None and ATTR(r["fk"]):
                    attr_target = r["parent"]
            if attr_target and mode == "detail":
                typ = "uuid  \u2192 users"
            rr.append(dict(name=c + ("*" if star and t in principal else ""), col=c, keys=",".join(keys), type=typ,
                           null=cols[c]["null"], gen=cols[c]["generated"]))
        rows[t] = rr

    # box sizes
    box = {}
    for t in entities:
        ref = t not in principal
        hdr = t
        sub = f"  (ref. {tables[t]['module']})" if ref else ""
        wk = max([tw(r["keys"], SZ_SMALL, True) for r in rows[t]] + [tw("PK", SZ_SMALL, True)])
        wn = max([tw(r["name"], SZ_NAME) for r in rows[t]] + [0])
        wt = max([tw(r["type"], SZ_SMALL) for r in rows[t]] + [0])
        w = PAD + wk + 6 + wn + (10 + wt if wt else 0) + PAD
        w = max(w, PAD + tw(hdr, SZ_HEAD, True) + (tw(sub, SZ_SMALL) if sub else 0) + PAD)
        box[t] = dict(w=w, wk=wk, wn=wn, ref=ref, sub=sub, h=HEAD_H + ROW_H * len(rows[t]) + 4)

    # sides and gutters (gutter g lies right of column g; -1 = left outer gutter)
    ncol = len(dg["cols"])
    for r in rels:
        cp, cc = col_of[r["parent"]], col_of[r["child"]]
        if cp == cc:
            g = cp if cp < ncol - 1 else cp - 1
            if ncol == 1:
                g = 0
            side = "R" if g == cp else "L"
            r["g"], r["pside"], r["cside"] = g, side, side
        else:
            g = min(cp, cc)
            r["g"] = g
            r["pside"] = "R" if cp == g else "L"
            r["cside"] = "R" if cc == g else "L"

    # parent attachment counts -> minimum box heights
    pcount = defaultdict(int)
    for r in rels:
        pcount[(r["parent"], r["pside"])] += 1
    for t in entities:
        need = max([pcount[(t, s)] for s in "LR"] + [0])
        box[t]["h"] = max(box[t]["h"], HEAD_H + ROW_H * 0.5 + need * MARK_PITCH + 6) + extra.get(t, 0)

    # column widths and gutter widths
    colw = [max(box[t]["w"] for t in col) for col in dg["cols"]]
    lanes = defaultdict(list)
    for r in rels:
        lanes[r["g"]].append(r)
    gw = {g: 2 * STUB + max(0, len(lanes[g]) - 1) * LANE_GAP for g in range(-1, ncol)}
    x = MARGIN
    colx = []
    for i in range(ncol):
        colx.append(x)
        x += colw[i] + (gw[i] if i < ncol - 1 or lanes[i] else 0)
    width = x + MARGIN
    title_h = 26
    # vertical stacking
    for i, col in enumerate(dg["cols"]):
        y = title_h
        for t in col:
            box[t]["x"], box[t]["y"] = colx[i], y
            y += box[t]["h"] + BOX_GAP
    body_h = max(box[t]["y"] + box[t]["h"] for t in entities)

    def row_y(t, c):
        for k, r in enumerate(rows[t]):
            if r["col"] == c:
                return box[t]["y"] + HEAD_H + ROW_H * k + ROW_H / 2
        raise KeyError((t, c))

    def side_x(t, s):
        return box[t]["x"] + (box[t]["w"] if s == "R" else 0)

    # child attach y
    for r in rels:
        r["cy"] = row_y(r["child"], r["col"])
    # parent attach y: spread from the PK row downward, ordered by child y, avoiding child-attach rows on the same side
    for t in entities:
        for s in "LR":
            mine = sorted([r for r in rels if r["parent"] == t and r["pside"] == s], key=lambda r: r["cy"])
            if not mine:
                continue
            # avoid every horizontal segment already fixed in the same gutter (child rows and assigned parent rows)
            gs = {r["g"] for r in mine}
            taken = [r["cy"] for r in rels if r["g"] in gs] + [r["py"] for r in rels if r["g"] in gs and "py" in r]
            # markers on this same box side need a full marker pitch between them
            same = [r["cy"] for r in rels if r["child"] == t and r["cside"] == s]
            y = row_y(t, PK[t][0])
            for r in mine:
                while any(abs(y - q) < 4.5 for q in taken) or any(abs(y - q) < MARK_PITCH for q in same):
                    y += 1
                r["py"] = y
                taken.append(y)
                same.append(y)
            over = y - (box[t]["y"] + box[t]["h"] - 5)
            if over > 0:
                raise Grow(t, over)

    # lane x positions (sorted by the top of each line's vertical span)
    for g, rs in lanes.items():
        gx0 = (colx[g] + colw[g]) if g >= 0 else MARGIN
        rs.sort(key=lambda r: (min(r["cy"], r["py"]), max(r["cy"], r["py"])))
        for k, r in enumerate(rs):
            r["lx"] = gx0 + STUB + k * LANE_GAP
        # horizontal ends at the same height entering from opposite sides must not overlap:
        # the end coming from the left box needs the smaller lane x
        def ends(r):
            return [(r["py"], r["pside"] == "R"), (r["cy"], r["cside"] == "R")]
        for _ in range(100):
            changed = False
            for a in rs:
                for b in rs:
                    if a is b or a["lx"] <= b["lx"]:
                        continue
                    if any(fa and not fb and abs(ya - yb) < 2.5 for ya, fa in ends(a) for yb, fb in ends(b)):
                        a["lx"], b["lx"] = b["lx"], a["lx"]
                        changed = True
            if not changed:
                break

    # ------------------------------------------------------------ geometry checks
    segs = []
    for k, r in enumerate(rels):
        px, cx = side_x(r["parent"], r["pside"]), side_x(r["child"], r["cside"])
        segs += [(k, "h", r["py"], min(px, r["lx"]), max(px, r["lx"])),
                 (k, "v", r["lx"], min(r["py"], r["cy"]), max(r["py"], r["cy"])),
                 (k, "h", r["cy"], min(cx, r["lx"]), max(cx, r["lx"]))]
    for (k, o, c, a0, a1) in segs:
        for t in entities:  # no segment may enter a box interior
            b = box[t]
            x0, x1, y0, y1 = b["x"] + 0.5, b["x"] + b["w"] - 0.5, b["y"] + 0.5, b["y"] + b["h"] - 0.5
            if o == "h":
                assert not (y0 < c < y1 and a0 < x1 and a1 > x0), (dg["id"], "line through box", t, rels[k]["child"], rels[k]["col"])
            else:
                assert not (x0 < c < x1 and a0 < y1 and a1 > y0), (dg["id"], "line through box", t, rels[k]["child"], rels[k]["col"])
    for i, (k, o, c, a0, a1) in enumerate(segs):  # no collinear overlap between different relationships
        for (k2, o2, c2, b0, b1) in segs[i + 1:]:
            if k2 != k and o2 == o and abs(c - c2) < 2.5 and min(a1, b1) - max(a0, b0) > 0.5:
                raise AssertionError((dg["id"], "overlapping segments", rels[k]["child"], rels[k]["col"], rels[k2]["child"], rels[k2]["col"]))

    # ------------------------------------------------------------ footnotes and legend
    notes = []
    for r in rels:
        if r["composite"]:
            for o in r["composite"]:
                extra = " (NOT VALID: enforced for new/updated rows)" if "notvalid" in o["flags"] else ""
                if r["fk"] is o:
                    notes.append(f"* {r['child']}.({', '.join(o['ccols'])}) = one composite FK -> {o['parent']}.({', '.join(o['pcols'])}) (one line){extra}.")
                else:
                    notes.append(f"* {r['child']}.{r['col']} is also part of composite FK ({', '.join(o['ccols'])}) -> {o['parent']}.({', '.join(o['pcols'])}){extra}.")
        elif r["fk"] is not None and len(r["fk"]["ccols"]) > 1:
            notes.append(f"* {r['child']}.({', '.join(r['fk']['ccols'])}) = one composite FK -> {r['parent']}.({', '.join(r['fk']['pcols'])}) (one line).")
    for p_ in poly:
        if p_["child"] in principal:
            notes.append(f"LR {p_['child']}.({', '.join(p_['ccols'])}) -> {p_['target']}: polymorphic logical reference (no FK); not drawn as a line.")
    notes = list(OrderedDict.fromkeys(notes))
    if mode == "detail" and any("\u2192 users" in rw["type"] for t in principal for rw in rows[t]):
        notes.append("uuid -> users: actor-attribution FK to users.user_id (e.g. created_by, reviewed_by); line not drawn, see relationship inventory.")
    notes.append("Lines end at the child's FK row; the parent end refers to the parent's primary key (or to the composite key in a * note).")
    if mode == "keys":
        notes.append("Overview: only PK and the FK columns of the drawn relationships are shown; ordinary attributes and actor-attribution FKs to users are omitted (see data dictionary).")
    elif any(t in principal for t in entities):
        notes.append("Selected attributes only; the complete column list of every table is in DATABASE_DATA_DICTIONARY.md.")

    def wrap(text, size, maxw):
        out, cur = [], ""
        for word in text.split(" "):
            trial = (cur + " " + word).strip()
            if tw(trial, size) > maxw and cur:
                out.append(cur)
                cur = word
            else:
                cur = trial
        if cur:
            out.append(cur)
        return out

    legend_items = [("||", "o<", False, "one : zero-or-many (FK NOT NULL)"), ("|o", "o<", False, "zero-or-one : zero-or-many (FK nullable)"),
                    ("||", "o|", False, "one : zero-or-one (unique FK)"), ("||", "o<", True, "logical reference, no FK"),
                    ("box", None, None, "grey header, dashed border = reference entity (documented elsewhere)")]
    maxw = width - 2 * MARGIN
    # legend layout
    leg, lx, ly = [], MARGIN, body_h + 12
    rowh = 13
    for it in legend_items:
        wi = 46 + 4 + tw(it[3], SZ_NOTE) + 14
        if lx + wi > MARGIN + maxw and lx > MARGIN:
            lx, ly = MARGIN, ly + rowh
        leg.append((lx, ly, it))
        lx += wi
    y_notes = ly + rowh + 2
    note_lines = []
    for n in notes:
        for k, ln in enumerate(wrap(n, SZ_NOTE, maxw - 8)):
            note_lines.append(("" if k == 0 else "   ") + ln)
    key_line = "PK = primary key  ·  FK = foreign key  ·  LR = logical reference (no FK)  ·  * = composite FK (see note)"
    note_lines.insert(0, key_line)
    height = y_notes + len(note_lines) * 10.5 + MARGIN

    # ------------------------------------------------------------ SVG
    S = []
    S.append(f'<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="{width:.1f}pt" height="{height:.1f}pt" viewBox="0 0 {width:.1f} {height:.1f}" '
             f'font-family="Arial, Helvetica, sans-serif" role="img" aria-label="{escape(dg["title"])}">')
    S.append(f'<rect x="0" y="0" width="{width:.1f}" height="{height:.1f}" fill="#ffffff"/>')
    S.append(f'<text x="{MARGIN}" y="16" font-size="{SZ_TITLE}" font-weight="bold" fill="{INK}">{escape(dg["title"])}</text>')

    def marker(x0, y, d, kind):
        out = []
        if kind == "||":
            for dx in (6, 10):
                out.append(f'<line x1="{x0 + d*dx:.1f}" y1="{y-4:.1f}" x2="{x0 + d*dx:.1f}" y2="{y+4:.1f}"/>')
        elif kind == "|o":
            out.append(f'<line x1="{x0 + d*6:.1f}" y1="{y-4:.1f}" x2="{x0 + d*6:.1f}" y2="{y+4:.1f}"/>')
            out.append(f'<circle cx="{x0 + d*13.5:.1f}" cy="{y:.1f}" r="3.2" fill="#ffffff"/>')
        elif kind == "o<":
            for dy in (-5, 0, 5):
                out.append(f'<line x1="{x0 + d*9:.1f}" y1="{y:.1f}" x2="{x0:.1f}" y2="{y+dy:.1f}"/>')
            out.append(f'<circle cx="{x0 + d*13.5:.1f}" cy="{y:.1f}" r="3.2" fill="#ffffff"/>')
        elif kind == "o|":
            out.append(f'<line x1="{x0 + d*7:.1f}" y1="{y-4:.1f}" x2="{x0 + d*7:.1f}" y2="{y+4:.1f}"/>')
            out.append(f'<circle cx="{x0 + d*13.5:.1f}" cy="{y:.1f}" r="3.2" fill="#ffffff"/>')
        return out

    # lines first (boxes are drawn over them)
    S.append(f'<g stroke="{LINE}" stroke-width="0.9" fill="none">')
    for r in rels:
        px, cx = side_x(r["parent"], r["pside"]), side_x(r["child"], r["cside"])
        dash = ' stroke-dasharray="3.5,2.5"' if r["logical"] else ""
        S.append(f'<polyline points="{px:.1f},{r["py"]:.1f} {r["lx"]:.1f},{r["py"]:.1f} {r["lx"]:.1f},{r["cy"]:.1f} {cx:.1f},{r["cy"]:.1f}"{dash}/>')
        dp = 1 if r["pside"] == "R" else -1
        dc = 1 if r["cside"] == "R" else -1
        S += marker(px, r["py"], dp, "||" if r["mand"] else "|o")
        S += marker(cx, r["cy"], dc, "o|" if r["uniq"] else "o<")
    S.append("</g>")

    for t in entities:
        b = box[t]
        dash = ' stroke-dasharray="4,2.5"' if b["ref"] else ""
        S.append(f'<g>')
        S.append(f'<rect x="{b["x"]:.1f}" y="{b["y"]:.1f}" width="{b["w"]:.1f}" height="{b["h"]:.1f}" fill="#ffffff" stroke="{INK}" stroke-width="0.9"{dash}/>')
        S.append(f'<rect x="{b["x"]:.1f}" y="{b["y"]:.1f}" width="{b["w"]:.1f}" height="{HEAD_H:.1f}" fill="{REF_FILL if b["ref"] else HEAD_FILL}" stroke="{INK}" stroke-width="0.9"{dash}/>')
        S.append(f'<text x="{b["x"] + PAD:.1f}" y="{b["y"] + 12.6:.1f}" font-size="{SZ_HEAD}" font-weight="bold" fill="{INK}">{escape(t)}'
                 + (f'<tspan font-size="{SZ_SMALL}" font-weight="normal" fill="{GREY}">{escape(b["sub"])}</tspan>' if b["sub"] else "") + '</text>')
        for k, rw in enumerate(rows[t]):
            yb = b["y"] + HEAD_H + ROW_H * k + ROW_H / 2 + 3.3
            if k % 2 == 1:
                S.append(f'<rect x="{b["x"] + 0.5:.1f}" y="{b["y"] + HEAD_H + ROW_H * k:.1f}" width="{b["w"] - 1:.1f}" height="{ROW_H:.1f}" fill="#f5f5f5"/>')
            S.append(f'<text x="{b["x"] + PAD:.1f}" y="{yb:.1f}" font-size="{SZ_SMALL}" font-weight="bold" fill="{INK}">{escape(rw["keys"])}</text>')
            S.append(f'<text x="{b["x"] + PAD + b["wk"] + 6:.1f}" y="{yb:.1f}" font-size="{SZ_NAME}" fill="{INK}">{escape(rw["name"])}</text>')
            if rw["type"]:
                S.append(f'<text x="{b["x"] + b["w"] - PAD:.1f}" y="{yb:.1f}" font-size="{SZ_SMALL}" fill="{GREY}" text-anchor="end">{escape(rw["type"])}</text>')
        S.append("</g>")

    # legend
    S.append(f'<g font-size="{SZ_NOTE}" fill="{INK}">')
    for lx, ly, (a, b_, dashed, label) in leg:
        if a == "box":
            S.append(f'<rect x="{lx:.1f}" y="{ly - 4:.1f}" width="40" height="9" fill="{REF_FILL}" stroke="{INK}" stroke-width="0.8" stroke-dasharray="3,2"/>')
        else:
            dash = ' stroke-dasharray="3.5,2.5"' if dashed else ""
            S.append(f'<g stroke="{LINE}" stroke-width="0.9" fill="none"><line x1="{lx:.1f}" y1="{ly:.1f}" x2="{lx + 46:.1f}" y2="{ly:.1f}"{dash}/>')
            S += marker(lx, ly, 1, a)
            S += marker(lx + 46, ly, -1, b_)
            S.append("</g>")
        S.append(f'<text x="{lx + 50:.1f}" y="{ly + 3:.1f}">{escape(label)}</text>')
    for k, ln in enumerate(note_lines):
        S.append(f'<text x="{MARGIN}" y="{y_notes + k * 10.5 + 3:.1f}" fill="{GREY if k else INK}">{escape(ln)}</text>')
    S.append("</g></svg>")

    # report
    orient, scale = best_fit(width, height)
    info = dict(id=dg["id"], title=dg["title"], mode=mode, width_pt=round(width, 1), height_pt=round(height, 1),
                orientation=orient, fit_scale=round(scale, 3),
                printed_pt=dict(entity_name=round(SZ_HEAD * scale, 1), attribute=round(SZ_NAME * scale, 1),
                                key_type_note=round(SZ_SMALL * scale, 1), legend_note=round(SZ_NOTE * scale, 1)),
                display_width_in=round(width * scale / 72, 2), display_height_in=round(height * scale / 72, 2),
                principal=[t for t in entities if t in principal], references=[t for t in entities if t not in principal],
                cross_refs=sorted({f"{r['child']}.{r['col']} -> {r['parent']}" for r in rels if r["parent"] not in principal}),
                relationships=len(rels), logical=sum(1 for r in rels if r["logical"]),
                omitted_attributes={t: [c for c in tables[t]["cols"] if c not in [rw["col"] for rw in rows[t]]] for t in entities if t in principal})
    return "\n".join(S) + "\n", info

def best_fit(w, h):
    """Largest scale (<= 1) fitting a 6.5 x 9 in portrait or 9 x 6.5 in landscape text area (72 pt per inch)."""
    sp = min(1.0, 468 / w, 648 / h)
    sl = min(1.0, 648 / w, 468 / h)
    if sp >= sl:
        return ("portrait", sp)
    return ("landscape", sl)

report = OrderedDict()
for did, dg in D.items():
    extra = defaultdict(float)
    for _ in range(50):
        try:
            svg, info = build(dg, extra)
            break
        except Grow as e:
            extra[e.args[0]] += e.args[1] + 2
    else:
        raise SystemExit(f"{did}: layout did not converge")
    with open(os.path.join(OUT, did + ".svg"), "w", encoding="utf8", newline="\n") as f:
        f.write(svg)
    report[did] = info

# coverage checks
ov = [t for d in report.values() if d["id"].startswith("ov-") for t in d["principal"]]
md = [t for d in report.values() if not d["id"].startswith("ov-") for t in d["principal"]]
assert sorted(ov) == sorted(tables), ("overview coverage", set(tables) ^ set(ov))
assert sorted(md) == sorted(tables), ("module coverage", set(tables) ^ set(md))
json.dump(report, open(os.path.join(OUT, "layout_report.json"), "w", encoding="utf8"), indent=1)
for d in report.values():
    p = d["printed_pt"]
    print(f'{d["id"]:<44} {d["width_pt"]:>6} x {d["height_pt"]:<6} {d["orientation"]:<9} scale {d["fit_scale"]:<5} '
          f'name {p["entity_name"]} attr {p["attribute"]} small {p["key_type_note"]}  rels {d["relationships"]}')

# ------------------------------------------------------------------ index (written from the same layout report)
def home(t, overview):
    for d in report.values():
        if d["id"].startswith("ov-") == overview and t in d["principal"]:
            return d["id"]

n_attr = sum(1 for r in RELS if r["fk"] is not None and ATTR(r["fk"]))
n_drawn = sum(1 for r in RELS if not (r["fk"] is not None and ATTR(r["fk"])))
L = []
A = L.append
A("# Manuscript ERD Index")
A("")
A("Manuscript-friendly ERD set for the PPC MPA database (Chapter 4). It is a presentation companion to the technical reference; "
  "it does not replace it. Figure numbers are intentionally not assigned.")
A("")
A("- Schema baseline: commit `58cedb5` plus migration 020, MEAT assessment lifecycle (SQL schema + migrations 001-020, Django identity migrations 0001-0004), as recorded in `tools/spec.txt`.")
A("- Technical sources of truth: [`../DATABASE_ERD_REFERENCE.md`](../DATABASE_ERD_REFERENCE.md), "
  "[`../DATABASE_DATA_DICTIONARY.md`](../DATABASE_DATA_DICTIONARY.md) (every column), "
  "[`../DATABASE_RELATIONSHIP_INVENTORY.md`](../DATABASE_RELATIONSHIP_INVENTORY.md) (every FK, including actor-attribution FKs).")
A(f"- Coverage: {len(tables)} application tables. The overview panels and the modular diagrams each show every table as a principal entity exactly once.")
A(f"- Relationships: {n_drawn} drawn relationships (FKs plus {len(lgs)} logical references; composite FKs that share a leading column with a simple FK are folded into one line and footnoted). "
  f"{n_attr} actor-attribution FKs to `users` (created_by, reviewed_by ...) are not drawn as lines; the modular diagrams mark them as `uuid -> users`.")
A("- Regeneration: `python -X utf8 docs/erd/tools/manuscript_erd.py .` then `node docs/erd/tools/manuscript-render.mjs .` (see `tools/README.md`).")
A("")
A("## Notation")
A("")
A("- Crow's-foot notation. `||` = exactly one (FK NOT NULL), `|o` = zero or one (FK nullable), `o<` = zero or many, `o|` = zero or one on a unique FK.")
A("- Solid line = physical FK constraint; dashed line = table-to-table logical reference (no FK, e.g. identity tables -> `users`). "
  "Polymorphic logical references (`approval_requests` and `audit_logs` entity_type + entity_id; `research_api_access_logs.target_filter_id` -> mpas or ordinances) "
  "are marked `LR` in the box and explained in the diagram note, not drawn.")
A("- Blue-grey header, solid border = principal entity of the diagram. Grey header, dashed border, `(ref. Mx)` = reference entity whose full definition is in the module named.")
A("- `PK` primary key, `FK` foreign key, `LR` logical reference, `*` column is part of a composite FK (explained in the diagram note).")
A("- Each line ends at the child's FK row; at the parent end it refers to the parent's primary key (or the composite key named in the note).")
A("")
A("## Page assumptions and readability")
A("")
A("Text area: portrait 6.5 x 9 in, landscape 9 x 6.5 in. Diagram units are points, so printed size = design size x fit scale. "
  "Design sizes: entity name 10.5 pt, attribute 9.5 pt, key markers / types / notes 9.0 pt. Minimum accepted printed size: 8 pt. "
  "Every diagram below meets it when placed at the recommended width.")
A("")
A("| File | Orientation | Design size (pt) | Recommended width (in) | Printed attribute pt | Printed key/type/note pt |")
A("|---|---|---|---|---|---|")
for d in report.values():
    p = d["printed_pt"]
    A(f'| `{d["id"]}` | {d["orientation"]} | {d["width_pt"]} x {d["height_pt"]} | {d["display_width_in"]} x {d["display_height_in"]} | {p["attribute"]} | {p["key_type_note"]} |')
A("")
A("Each diagram has `<id>.svg` (editable vector source, preferred for the manuscript) and `png/<id>.png` (rendered at 300/72 of design size, i.e. at least 300 dpi at the recommended size; "
  "all under 24 megapixels, so the same PNG is suitable for Google Docs; no separate Google Docs PNG is needed).")
A("")
A("## Suggested reading order")
A("")
A("1. Overview panels 1-7 (`ov-*`): the whole schema by keys only, one functional area per panel.")
A("2. Modular diagrams M1-M8 (`m*`): selected attributes with types, in module order; split modules (M3a/b, M4a/b, M5a/b, M8a/b/c) are read in letter order.")
A("3. For any column or constraint not shown, the data dictionary and relationship inventory.")
A("")
A("Suggested placement: overview panels where the chapter introduces the database structure; each modular diagram next to the text describing that subsystem. "
  "All diagrams are landscape except where noted; a landscape diagram fits a rotated page or a full-width placement at the recommended width.")
A("")
A("## Diagrams")
for d in report.values():
    ov = d["id"].startswith("ov-")
    A("")
    A(f'### `{d["id"]}`')
    A("")
    A(f'- Title in diagram: {d["title"]}')
    A(f'- Files: `{d["id"]}.svg`, `png/{d["id"]}.png`')
    A(f'- Mode: {"overview (keys only)" if ov else "module detail (PK, all FKs, selected attributes with types)"}; '
      f'{d["orientation"]}, {d["display_width_in"]} x {d["display_height_in"]} in, attribute text {d["printed_pt"]["attribute"]} pt')
    A(f'- Principal entities ({len(d["principal"])}): ' + ", ".join(f"`{t}`" for t in d["principal"]))
    if d["references"]:
        A("- Reference entities (repeated; principal in): " + ", ".join(f'`{t}` ({home(t, ov)})' for t in d["references"]))
    else:
        A("- Reference entities: none")
    A(f'- Relationships drawn: {d["relationships"]}' + (f' (of which {d["logical"]} logical)' if d["logical"] else ""))
    if d["cross_refs"]:
        A("- Cross-panel relationships (child here -> parent principal elsewhere): " + "; ".join(f"`{c}`" for c in d["cross_refs"]))
    if ov:
        A("- Omitted (presentation simplification): all non-key attributes, and actor-attribution FKs to `users`.")
    else:
        om = d["omitted_attributes"]
        A("- Omitted attributes (presentation simplification; complete in the data dictionary):")
        for t in d["principal"]:
            A(f'  - `{t}`: ' + (", ".join(om[t]) if om[t] else "none"))
A("")
A("## Diagram-to-table coverage")
A("")
A("| Table | Module | Overview panel | Modular diagram |")
A("|---|---|---|---|")
for t in sorted(tables, key=lambda t: (tables[t]["module"], t)):
    A(f'| `{t}` | {tables[t]["module"]} | `{home(t, True)}` | `{home(t, False)}` |')
A("")
A("## Limitations")
A("")
A("- Derived from the repository schema files at the baseline; no database was opened. Later migrations require regenerating `spec.txt` (see `tools/README.md`).")
A("- Overview panels show keys only; modular diagrams show selected attributes. Neither is a complete column listing.")
A("- Actor-attribution FKs to `users` are listed in boxes but not drawn, to keep line counts readable.")
A("- Panel titles carry a panel sequence (\"panel 1 of 7\"), not figure numbers.")
A("- Text widths were measured with Arial; a renderer substituting another font may shift text slightly (box widths include padding).")
with open(os.path.join(OUT, "MANUSCRIPT_ERD_INDEX.md"), "w", encoding="utf8", newline="\n") as f:
    f.write("\n".join(L) + "\n")
print("index written:", n_drawn, "drawn relationships,", n_attr, "attribution FKs")
