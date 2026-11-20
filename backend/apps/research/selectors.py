"""Strict Research API eligibility and projection (Phase R3).

Deliberately NOT built on resolve_public_boundary (falls back to component
verification, historical versions and legacy geometry) or calculate_mpa_extent
(filters status='current' only). Researchers only ever see:

    MPA        status='active', not archived, not deleted
    component  status='active'
    boundary   status='current' AND verification_status='verified'
               AND geometry present, non-empty and valid

No fallback to draft / pending / rejected / historical / legacy geometry /
NULL verification. A unique partial index guarantees at most one current
version per component, so no tie-breaking is needed.
"""

from datetime import date
import json

from django.db import connection

from apps.domain.models import Mpa

# Single source of truth for boundary eligibility (aliases: v = boundary version).
ELIGIBLE_BOUNDARY_SQL = """
    v.status = 'current'
    AND v.verification_status = 'verified'
    AND v.geometry IS NOT NULL
    AND NOT ST_IsEmpty(v.geometry)
    AND ST_IsValid(v.geometry)
"""

# GeoJSON digits: 7 decimal places is ~1 cm and keeps payloads small.
_GEOJSON_DIGITS = 7


def eligible_mpas():
    """MPAs a research client may see metadata for (independent of spatial data)."""
    return Mpa.objects.filter(
        status="active",
        archived_at__isnull=True,
        deleted_at__isnull=True,
    ).order_by("name", "mpa_id")


def get_eligible_mpa(mpa_id):
    return eligible_mpas().filter(mpa_id=mpa_id).first()


def _float_or_none(value):
    return float(value) if value is not None else None


def _fetch_dicts(sql, params):
    with connection.cursor() as cursor:
        cursor.execute(sql, params)
        columns = [column.name for column in cursor.description]
        return [dict(zip(columns, row)) for row in cursor.fetchall()]


def _component_rows(mpa_ids):
    """Eligible (active component + Current/Verified boundary) rows, one pass."""
    return _fetch_dicts(
        f"""
        SELECT
            c.mpa_id,
            c.spatial_component_id,
            c.name,
            c.component_type,
            c.parent_component_id,
            c.display_order,
            v.boundary_version_id,
            v.declared_area_ha,
            v.effective_date,
            ST_AsGeoJSON(ST_ForcePolygonCCW(v.geometry), {_GEOJSON_DIGITS}) AS geometry_json,
            ST_Area(v.geometry::geography) / 10000.0 AS calculated_area_ha
        FROM mpa_spatial_components AS c
        JOIN mpa_component_boundary_versions AS v
          ON v.spatial_component_id = c.spatial_component_id
        WHERE c.mpa_id = ANY(%s::uuid[])
          AND c.status = 'active'
          AND {ELIGIBLE_BOUNDARY_SQL}
        ORDER BY c.mpa_id, c.display_order, c.spatial_component_id
        """,
        [list(mpa_ids)],
    )


def _extent_rows(mpa_ids, include_geometry=True):
    """Top-level components only: totals, eligible count and their union.

    Children never contribute, so internal zones cannot inflate the extent.
    `include_geometry=False` skips ST_AsGeoJSON (used by the light MPA boundary summary); the union
    area is computed by the very same expression either way.
    """
    extent_json = (
        f"ST_AsGeoJSON(ST_Multi(ST_ForcePolygonCCW(geometry)), {_GEOJSON_DIGITS})"
        if include_geometry
        else "NULL::text"
    )
    return _fetch_dicts(
        f"""
        WITH top_level AS (
            SELECT
                c.mpa_id,
                c.spatial_component_id,
                CASE WHEN {ELIGIBLE_BOUNDARY_SQL} THEN v.geometry END AS geometry
            FROM mpa_spatial_components AS c
            LEFT JOIN mpa_component_boundary_versions AS v
              ON v.spatial_component_id = c.spatial_component_id
             AND {ELIGIBLE_BOUNDARY_SQL}
            WHERE c.mpa_id = ANY(%s::uuid[])
              AND c.status = 'active'
              AND c.parent_component_id IS NULL
        ),
        merged AS (
            SELECT
                mpa_id,
                count(*) AS total_top_level,
                count(geometry) AS eligible_top_level,
                ST_Union(geometry) AS geometry
            FROM top_level
            GROUP BY mpa_id
        )
        SELECT
            mpa_id,
            total_top_level,
            eligible_top_level,
            CASE WHEN geometry IS NULL THEN NULL
                 ELSE {extent_json}
            END AS extent_json,
            CASE WHEN geometry IS NULL THEN NULL
                 ELSE ST_Area(geometry::geography) / 10000.0
            END AS extent_area_ha
        FROM merged
        """,
        [list(mpa_ids)],
    )


def _keep_with_eligible_ancestors(rows):
    """Drop orphans: a child is kept only if every ancestor is itself eligible,
    so every parent_component_id in a response resolves to a present component."""
    by_id = {row["spatial_component_id"]: row for row in rows}
    kept = []
    for row in rows:
        seen = {row["spatial_component_id"]}
        parent_id = row["parent_component_id"]
        ok = True
        while parent_id is not None:
            if parent_id in seen or parent_id not in by_id:
                ok = False
                break
            seen.add(parent_id)
            parent_id = by_id[parent_id]["parent_component_id"]
        if ok:
            kept.append(row)
    return kept


def _component_projection(row):
    return {
        "component_id": str(row["spatial_component_id"]),
        "component_name": row["name"],
        "component_type": row["component_type"],
        "parent_component_id": (
            str(row["parent_component_id"]) if row["parent_component_id"] else None
        ),
        "display_order": row["display_order"],
        "boundary_version_id": str(row["boundary_version_id"]),
        "declared_area_ha": _float_or_none(row["declared_area_ha"]),
        "calculated_area_ha": float(row["calculated_area_ha"]),
        "effective_date": (
            row["effective_date"].isoformat() if isinstance(row["effective_date"], date) else None
        ),
        "geometry": json.loads(row["geometry_json"]),
    }


def build_mpa_boundaries(mpas):
    """Project strict boundary data for the given Mpa instances (one list, 2 queries).

    The single builder behind both the JSON and the GeoJSON responses.
    """
    mpas = list(mpas)
    if not mpas:
        return []
    mpa_ids = [mpa.mpa_id for mpa in mpas]
    components_by_mpa = {}
    for row in _component_rows(mpa_ids):
        components_by_mpa.setdefault(row["mpa_id"], []).append(row)
    extent_by_mpa = {row["mpa_id"]: row for row in _extent_rows(mpa_ids)}

    projections = []
    for mpa in mpas:
        rows = _keep_with_eligible_ancestors(components_by_mpa.get(mpa.mpa_id, []))
        extent = extent_by_mpa.get(mpa.mpa_id)
        total = extent["total_top_level"] if extent else 0
        eligible = extent["eligible_top_level"] if extent else 0
        # A partial union is never presented as the MPA boundary.
        complete = total > 0 and eligible == total
        projections.append(
            {
                "mpa_id": str(mpa.mpa_id),
                "mpa_name": mpa.name,
                "mpa_type": mpa.mpa_type,
                "extent": (
                    json.loads(extent["extent_json"]) if complete and extent["extent_json"] else None
                ),
                "extent_area_ha": (
                    float(extent["extent_area_ha"]) if complete and extent["extent_json"] else None
                ),
                "extent_complete": complete,
                "components": [_component_projection(row) for row in rows],
            }
        )
    return projections


def _eligible_component_refs(mpa_ids):
    """Ids only (no geometry) of every component with an eligible boundary."""
    return _fetch_dicts(
        f"""
        SELECT c.mpa_id, c.spatial_component_id, c.parent_component_id
        FROM mpa_spatial_components AS c
        JOIN mpa_component_boundary_versions AS v
          ON v.spatial_component_id = c.spatial_component_id
        WHERE c.mpa_id = ANY(%s::uuid[])
          AND c.status = 'active'
          AND {ELIGIBLE_BOUNDARY_SQL}
        """,
        [list(mpa_ids)],
    )


def build_boundary_summaries(mpas):
    """Light, geometry-free boundary summary per MPA id, derived from the SAME strict rules as Spatial.

        available             at least one eligible component (the MPA appears in the Spatial dataset)
        calculated_area_ha    Spatial's `extent_area_ha` (union of the top-level components); null unless every
                              top-level component is eligible, so a partial union is never presented
        component_count       number of GeoJSON features Spatial returns for the MPA (orphans already dropped)

    No fallback: draft / pending / rejected / historical / legacy geometry never counts.
    """
    mpa_ids = [mpa.mpa_id for mpa in mpas]
    if not mpa_ids:
        return {}
    refs_by_mpa = {}
    for row in _eligible_component_refs(mpa_ids):
        refs_by_mpa.setdefault(row["mpa_id"], []).append(row)
    extent_by_mpa = {row["mpa_id"]: row for row in _extent_rows(mpa_ids, include_geometry=False)}
    summaries = {}
    for mpa_id in mpa_ids:
        kept = _keep_with_eligible_ancestors(refs_by_mpa.get(mpa_id, []))
        extent = extent_by_mpa.get(mpa_id)
        total = extent["total_top_level"] if extent else 0
        eligible = extent["eligible_top_level"] if extent else 0
        complete = total > 0 and eligible == total and extent["extent_area_ha"] is not None
        summaries[mpa_id] = {
            "available": len(kept) > 0,
            "calculated_area_ha": float(extent["extent_area_ha"]) if complete else None,
            "component_count": len(kept),
        }
    return summaries


def attach_boundary_summaries(mpas):
    """Set `research_boundary` on each Mpa instance (two queries per call, whatever the page size)."""
    mpas = list(mpas)
    summaries = build_boundary_summaries(mpas)
    for mpa in mpas:
        mpa.research_boundary = summaries[mpa.mpa_id]
    return mpas


def count_geojson_features(mpas):
    """Exact total component features across the given MPAs (all pages).

    `mpas` is the SAME queryset the collection paginates, already restricted to
    the credential's spatial targets (Phase 2C-C), so `numberMatched` never
    counts features of MPAs outside the grant. Applies the same eligibility
    predicate and orphan rule as the projection but reads only ids.
    """
    mpa_ids = list(mpas.values_list("mpa_id", flat=True))
    if not mpa_ids:
        return 0
    rows = _eligible_component_refs(mpa_ids)
    by_mpa = {}
    for row in rows:
        by_mpa.setdefault(row["mpa_id"], []).append(row)
    return sum(len(_keep_with_eligible_ancestors(group)) for group in by_mpa.values())


def geojson_features(boundary):
    """Component features only: no extent feature, so GIS tools never double-draw."""
    features = []
    for component in boundary["components"]:
        features.append(
            {
                "type": "Feature",
                "id": component["component_id"],
                "geometry": component["geometry"],
                "properties": {
                    "mpa_id": boundary["mpa_id"],
                    "mpa_name": boundary["mpa_name"],
                    "mpa_type": boundary["mpa_type"],
                    "component_id": component["component_id"],
                    "component_name": component["component_name"],
                    "component_type": component["component_type"],
                    "parent_component_id": component["parent_component_id"],
                    "display_order": component["display_order"],
                    "is_top_level": component["parent_component_id"] is None,
                    "boundary_version_id": component["boundary_version_id"],
                    "declared_area_ha": component["declared_area_ha"],
                    "calculated_area_ha": component["calculated_area_ha"],
                    "effective_date": component["effective_date"],
                },
            }
        )
    return features
