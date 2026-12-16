from dataclasses import dataclass
from uuid import UUID

from django.db import DatabaseError, connection, transaction

from apps.domain.models import MpaComponentBoundaryVersion, MpaSpatialComponent

from .errors import SpatialValidationError, ValidationResult

CONTAINMENT_TOLERANCE_HECTARES = 0.0001


@dataclass(frozen=True)
class MpaExtentResult:
    complete: bool
    area_ha: float | None
    missing_component_ids: tuple[UUID, ...] = ()
    invalid_component_ids: tuple[UUID, ...] = ()
    warnings: tuple[dict, ...] = ()


def area_hectares_sql(expression: str) -> str:
    """The canonical GIS area expression (WGS84 ellipsoid, hectares) with a NULL guard.

    Every calculated area exposed by the API uses this expression, so equal
    geometries give bit-identical values everywhere. Missing, empty or invalid
    geometry gives NULL (never 0 and never an error). GeoDjango ``Area()`` and
    GEOS ``.area`` are never used: without the ``::geography`` cast they
    return square degrees.
    """
    return (
        f"CASE WHEN {expression} IS NULL OR ST_IsEmpty({expression}) "
        f"OR NOT ST_IsValid({expression}) THEN NULL "
        f"ELSE ST_Area(({expression})::geography) / 10000.0 END"
    )


@dataclass(frozen=True)
class CurrentExtent:
    """Current-only extent of one MPA, as ``calculate_mpa_extent`` defines it.

    ``boundary_version_ids`` are the current versions that were measured, so a
    client can show the value only beside exactly those boundaries.
    """

    complete: bool
    area_ha: float | None
    boundary_version_ids: tuple[UUID, ...]

    def as_dict(self):
        return {
            "area_ha": self.area_ha,
            "complete": self.complete,
            "boundary_version_ids": [str(value) for value in self.boundary_version_ids],
        }


def _ewkb_hex(geometry):
    return bytes(geometry.ewkb).hex()


def _postgis_geometry_facts(geometry):
    sql = """
        WITH supplied AS (
            SELECT ST_GeomFromEWKB(decode(%s, 'hex')) AS geom
        )
        SELECT
            ST_IsEmpty(geom),
            ST_IsValid(geom),
            ST_IsValidReason(geom),
            ST_GeometryType(geom),
            ST_SRID(geom),
            ST_XMin(ST_Envelope(geom)),
            ST_XMax(ST_Envelope(geom)),
            ST_YMin(ST_Envelope(geom)),
            ST_YMax(ST_Envelope(geom))
        FROM supplied
    """
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql, [_ewkb_hex(geometry)])
            return cursor.fetchone()
    except DatabaseError as exc:
        result = ValidationResult()
        result.add_error(
            "postgis_validation_failed",
            "PostGIS could not validate the proposed boundary geometry.",
        )
        raise SpatialValidationError(result) from exc


def validate_boundary_geometry(geometry) -> ValidationResult:
    result = ValidationResult()
    if geometry is None:
        result.add_error("geometry_required", "Boundary geometry is required.")
        return result
    if not hasattr(geometry, "geom_type") or not hasattr(geometry, "srid"):
        result.add_error(
            "geometry_type_unsupported",
            "Boundary geometry must be a GeoDjango geometry.",
        )
        return result
    if geometry.geom_type != "MultiPolygon":
        result.add_error(
            "geometry_type_invalid",
            "Boundary geometry must be MULTIPOLYGON.",
            geometry_type=geometry.geom_type,
        )
        return result
    if geometry.srid != 4326:
        result.add_error(
            "geometry_srid_invalid",
            "Boundary geometry must use SRID 4326.",
            srid=geometry.srid,
        )
        return result

    is_empty, is_valid, validity_reason, geometry_type, srid, xmin, xmax, ymin, ymax = (
        _postgis_geometry_facts(geometry)
    )
    if is_empty:
        result.add_error("geometry_empty", "Boundary geometry cannot be empty.")
    if geometry_type != "ST_MultiPolygon" or srid != 4326:
        result.add_error(
            "geometry_storage_type_invalid",
            "Boundary geometry must be MULTIPOLYGON in SRID 4326.",
            geometry_type=geometry_type,
            srid=srid,
        )
    if not is_valid:
        result.add_error(
            "geometry_invalid",
            "Boundary geometry is invalid.",
            reason=validity_reason,
        )
    if not is_empty and (xmin < -180 or xmax > 180 or ymin < -90 or ymax > 90):
        result.add_error(
            "coordinates_out_of_range",
            "Boundary coordinates must be longitude/latitude in EPSG:4326.",
            longitude_min=xmin,
            longitude_max=xmax,
            latitude_min=ymin,
            latitude_max=ymax,
        )
    result.metrics.update(
        geometry_type=geometry_type,
        srid=srid,
        is_empty=is_empty,
        is_valid=is_valid,
        validity_reason=validity_reason,
    )
    return result


def _containment_facts(child_geometry, parent_geometry):
    sql = """
        WITH supplied AS (
            SELECT
                ST_GeomFromEWKB(decode(%s, 'hex')) AS child,
                ST_GeomFromEWKB(decode(%s, 'hex')) AS parent
        ),
        outside_area AS (
            SELECT
                ST_CoveredBy(child, parent) AS covered_by,
                ST_Difference(child, parent) AS outside_geometry
            FROM supplied
        )
        SELECT
            covered_by,
            CASE
                WHEN ST_IsEmpty(outside_geometry) THEN 0
                ELSE ST_Area(ST_CollectionExtract(outside_geometry, 3)::geography) / 10000.0
            END AS outside_area_ha
        FROM outside_area
    """
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql, [_ewkb_hex(child_geometry), _ewkb_hex(parent_geometry)])
            return cursor.fetchone()
    except DatabaseError as exc:
        result = ValidationResult()
        result.add_error(
            "containment_calculation_failed",
            "PostGIS could not compare child and parent boundaries.",
        )
        raise SpatialValidationError(result) from exc


def validate_child_containment(
    child_geometry,
    parent_geometry,
    *,
    tolerance_hectares=CONTAINMENT_TOLERANCE_HECTARES,
) -> ValidationResult:
    result = ValidationResult()
    child_check = validate_boundary_geometry(child_geometry)
    parent_check = validate_boundary_geometry(parent_geometry)
    result.errors.extend(child_check.errors)
    result.errors.extend(parent_check.errors)
    if not result.valid:
        return result

    covered_by, outside_area_ha = _containment_facts(child_geometry, parent_geometry)
    result.metrics.update(
        covered_by=covered_by,
        outside_area_ha=float(outside_area_ha),
        tolerance_hectares=tolerance_hectares,
    )
    if not covered_by and outside_area_ha > tolerance_hectares:
        result.add_error(
            "child_outside_parent",
            "Child boundary extends outside its parent beyond the allowed tolerance.",
            outside_area_ha=float(outside_area_ha),
            tolerance_hectares=tolerance_hectares,
        )
    elif not covered_by:
        result.add_warning(
            "containment_precision_tolerance",
            "A small area outside the parent is within the numerical tolerance.",
            outside_area_ha=float(outside_area_ha),
            tolerance_hectares=tolerance_hectares,
        )
    return result


def _boundary_geometry(component_id):
    return (
        MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id=component_id,
            status="current",
        )
        .values_list("geometry", flat=True)
        .first()
    )


def validate_child_revision(component, proposed_geometry) -> ValidationResult:
    result = validate_boundary_geometry(proposed_geometry)
    if not result.valid:
        return result
    if component.status != "active":
        result.add_error(
            "component_not_active",
            "A boundary revision can only be proposed for an active component.",
            component_id=str(component.spatial_component_id),
        )
        return result
    if component.parent_component_id is None:
        return result
    parent = MpaSpatialComponent.objects.filter(
        spatial_component_id=component.parent_component_id
    ).only("spatial_component_id", "mpa_id", "status").first()
    if parent is None:
        result.add_error(
            "parent_component_missing",
            "Parent component does not exist.",
        )
        return result
    if parent.mpa_id != component.mpa_id:
        result.add_error(
            "parent_mpa_mismatch",
            "Parent and child components must belong to the same MPA.",
        )
        return result
    if parent.status != "active":
        result.add_error(
            "parent_component_inactive",
            "An active child cannot use an inactive parent component.",
        )
        return result
    parent_geometry = _boundary_geometry(parent.spatial_component_id)
    if parent_geometry is None:
        result.add_error(
            "parent_current_boundary_missing",
            "Parent component has no current operational boundary.",
        )
        return result
    containment = validate_child_containment(proposed_geometry, parent_geometry)
    result.errors.extend(containment.errors)
    result.warnings.extend(containment.warnings)
    result.metrics.update(containment.metrics)
    return result


def validate_parent_revision(component, proposed_geometry) -> ValidationResult:
    result = validate_boundary_geometry(proposed_geometry)
    if not result.valid:
        return result
    if component.status != "active":
        result.add_error(
            "component_not_active",
            "A boundary revision can only be proposed for an active component.",
            component_id=str(component.spatial_component_id),
        )
        return result
    children = list(
        MpaSpatialComponent.objects.filter(
            parent_component_id=component.spatial_component_id,
            mpa_id=component.mpa_id,
            status="active",
        )
        .order_by("spatial_component_id")
        .values("spatial_component_id", "name")
    )
    if not children:
        return result
    has_existing_current_boundary = MpaComponentBoundaryVersion.objects.filter(
        spatial_component_id=component.spatial_component_id,
        status="current",
    ).exists()
    current_versions = {
        row["spatial_component_id"]: row["geometry"]
        for row in MpaComponentBoundaryVersion.objects.filter(
            spatial_component_id__in=[
                child["spatial_component_id"] for child in children
            ],
            status="current",
        ).values("spatial_component_id", "geometry")
    }
    for child in children:
        child_id = child["spatial_component_id"]
        child_geometry = current_versions.get(child_id)
        if child_geometry is None:
            if not has_existing_current_boundary:
                continue
            result.add_error(
                "active_child_current_boundary_missing",
                "An active direct child has no current operational boundary.",
                child_component_id=str(child_id),
                child_name=child["name"],
            )
            continue
        containment = validate_child_containment(child_geometry, proposed_geometry)
        if not containment.valid:
            result.add_error(
                "parent_revision_excludes_child",
                f"Proposed parent boundary does not contain active child {child['name']}.",
                child_component_id=str(child_id),
                child_name=child["name"],
                outside_area_ha=containment.metrics.get("outside_area_ha"),
            )
        result.warnings.extend(containment.warnings)
    return result


def validate_boundary_revision(
    component,
    proposed_geometry,
    *,
    revision_ordinance=None,
) -> ValidationResult:
    result = validate_boundary_geometry(proposed_geometry)
    if not result.valid:
        return result
    if component.status != "active":
        result.add_error(
            "component_not_active",
            "A boundary revision can only be proposed for an active component.",
            component_id=str(component.spatial_component_id),
        )
        return result
    if revision_ordinance is not None:
        from .scope import validate_component_ordinance_context

        context = validate_component_ordinance_context(component, revision_ordinance)
        result.errors.extend(context.errors)
    if not result.valid:
        return result
    if component.parent_component_id is None:
        parent_revision = validate_parent_revision(component, proposed_geometry)
        result.warnings.extend(parent_revision.warnings)
        result.errors.extend(parent_revision.errors)
    else:
        containment = validate_child_revision(component, proposed_geometry)
        result.errors.extend(containment.errors)
        result.warnings.extend(containment.warnings)
        result.metrics.update(containment.metrics)
    return result


def calculate_geometry_area_hectares(geometry) -> float:
    validation = validate_boundary_geometry(geometry)
    validation.raise_if_invalid(SpatialValidationError)
    try:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT ST_Area(ST_GeomFromEWKB(decode(%s, 'hex'))::geography) / 10000.0",
                [_ewkb_hex(geometry)],
            )
            return float(cursor.fetchone()[0])
    except DatabaseError as exc:
        result = ValidationResult()
        result.add_error(
            "area_calculation_failed",
            "PostGIS could not calculate boundary area.",
        )
        raise SpatialValidationError(result) from exc


def geometry_area_hectares_or_none(geometry) -> float | None:
    """PostGIS area of exactly this geometry, or None when it cannot be measured.

    Unlike ``calculate_geometry_area_hectares`` this never raises, so it is safe
    to call while serializing a response. It runs inside a savepoint so a
    database error cannot break an enclosing transaction.
    """
    if geometry is None:
        return None
    sql = f"""
        WITH supplied AS (SELECT ST_GeomFromEWKB(decode(%s, 'hex')) AS geom)
        SELECT {area_hectares_sql("geom")} FROM supplied
    """
    try:
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(sql, [_ewkb_hex(geometry)])
            row = cursor.fetchone()
    except (DatabaseError, ValueError, TypeError):
        return None
    if row is None or row[0] is None:
        return None
    return float(row[0])


def calculate_current_extents(mpa_ids) -> dict:
    """Batched ``calculate_mpa_extent`` for many MPAs in one statement.

    Same semantics: the union of the current versions of active top-level
    components; ``area_ha`` is None (and ``complete`` False) when any of them
    has no current version or an unusable geometry; an MPA with no active
    top-level component is complete with 0.0. Returns ``{mpa_id: CurrentExtent}``
    for every requested id. On a database error the extents are omitted
    (never guessed), so clients show the area as unavailable.
    """
    ids = list(dict.fromkeys(str(value) for value in mpa_ids))
    if not ids:
        return {}
    sql = """
        WITH top_level AS (
            SELECT component.mpa_id, boundary.boundary_version_id, boundary.geometry
            FROM mpa_spatial_components AS component
            LEFT JOIN mpa_component_boundary_versions AS boundary
              ON boundary.spatial_component_id = component.spatial_component_id
             AND boundary.status = 'current'
            WHERE component.mpa_id = ANY(%s::uuid[])
              AND component.parent_component_id IS NULL
              AND component.status = 'active'
        ),
        inspected AS (
            SELECT
                mpa_id,
                boundary_version_id,
                geometry,
                COALESCE(
                    geometry IS NOT NULL
                      AND NOT ST_IsEmpty(geometry)
                      AND ST_SRID(geometry) = 4326
                      AND ST_GeometryType(geometry) = 'ST_MultiPolygon'
                      AND ST_IsValid(geometry),
                    false
                ) AS usable
            FROM top_level
        ),
        grouped AS (
            SELECT
                mpa_id,
                bool_and(usable) AS all_usable,
                COALESCE(
                    array_agg(boundary_version_id ORDER BY boundary_version_id)
                        FILTER (WHERE boundary_version_id IS NOT NULL),
                    ARRAY[]::uuid[]
                ) AS version_ids,
                ST_Union(geometry) FILTER (WHERE usable) AS merged
            FROM inspected
            GROUP BY mpa_id
        )
        SELECT
            mpa_id,
            all_usable,
            version_ids,
            CASE
                WHEN NOT all_usable THEN NULL
                WHEN merged IS NULL OR ST_IsEmpty(merged) THEN 0.0
                ELSE ST_Area(merged::geography) / 10000.0
            END AS area_ha
        FROM grouped
    """
    try:
        with transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(sql, [ids])
            rows = cursor.fetchall()
    except DatabaseError:
        return {}
    extents = {
        value: CurrentExtent(complete=True, area_ha=0.0, boundary_version_ids=())
        for value in ids
    }
    for mpa_id, all_usable, version_ids, area_ha in rows:
        complete = bool(all_usable)
        extents[str(mpa_id)] = CurrentExtent(
            complete=complete,
            area_ha=float(area_ha) if complete and area_ha is not None else None,
            boundary_version_ids=tuple(version_ids or ()),
        )
    return extents


def calculate_mpa_extent(mpa_id) -> MpaExtentResult:
    sql = """
        WITH top_level AS (
            SELECT component.spatial_component_id, boundary.geometry
            FROM mpa_spatial_components AS component
            LEFT JOIN mpa_component_boundary_versions AS boundary
              ON boundary.spatial_component_id = component.spatial_component_id
             AND boundary.status = 'current'
            WHERE component.mpa_id = %s
              AND component.parent_component_id IS NULL
              AND component.status = 'active'
        ),
        inspected AS (
            SELECT
                spatial_component_id,
                geometry,
                geometry IS NOT NULL
                  AND NOT ST_IsEmpty(geometry)
                  AND ST_SRID(geometry) = 4326
                  AND ST_GeometryType(geometry) = 'ST_MultiPolygon'
                  AND ST_IsValid(geometry) AS usable
            FROM top_level
        ),
        merged AS (
            SELECT ST_Union(geometry) FILTER (WHERE usable) AS geometry
            FROM inspected
        )
        SELECT
            COALESCE(
                array_agg(inspected.spatial_component_id)
                    FILTER (WHERE inspected.geometry IS NULL),
                ARRAY[]::uuid[]
            ) AS missing_ids,
            COALESCE(
                array_agg(inspected.spatial_component_id)
                    FILTER (
                        WHERE inspected.geometry IS NOT NULL
                          AND NOT inspected.usable
                    ),
                ARRAY[]::uuid[]
            ) AS invalid_ids,
            CASE
                WHEN count(inspected.spatial_component_id) = 0 THEN 0.0
                WHEN bool_or(NOT inspected.usable) THEN NULL
                WHEN ST_IsEmpty(merged.geometry) THEN 0.0
                ELSE ST_Area(merged.geometry::geography) / 10000.0
            END AS area_ha,
            count(inspected.spatial_component_id) AS component_count
        FROM inspected
        CROSS JOIN merged
        GROUP BY merged.geometry
    """
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql, [mpa_id])
            row = cursor.fetchone()
    except DatabaseError as exc:
        result = ValidationResult()
        result.add_error(
            "extent_calculation_failed",
            "PostGIS could not calculate the MPA extent.",
        )
        raise SpatialValidationError(result) from exc
    if row is None:
        return MpaExtentResult(
            complete=True,
            area_ha=0.0,
            warnings=tuple(find_component_overlap_warnings(mpa_id)),
        )
    missing_ids, invalid_ids, area_ha, _component_count = row
    complete = not missing_ids and not invalid_ids
    return MpaExtentResult(
        complete=complete,
        area_ha=float(area_ha) if complete and area_ha is not None else None,
        missing_component_ids=tuple(missing_ids),
        invalid_component_ids=tuple(invalid_ids),
        warnings=tuple(find_component_overlap_warnings(mpa_id)),
    )


def find_component_overlap_warnings(mpa_id, parent_component_id=None) -> list[dict]:
    sql = """
        WITH peer_geometries AS (
            SELECT
                component.spatial_component_id,
                component.name,
                boundary.geometry
            FROM mpa_spatial_components AS component
            JOIN mpa_component_boundary_versions AS boundary
              ON boundary.spatial_component_id = component.spatial_component_id
             AND boundary.status = 'current'
            WHERE component.mpa_id = %s
              AND component.parent_component_id IS NOT DISTINCT FROM %s
              AND component.status = 'active'
              AND boundary.geometry IS NOT NULL
              AND NOT ST_IsEmpty(boundary.geometry)
              AND ST_IsValid(boundary.geometry)
        )
        SELECT
            left_component.spatial_component_id,
            left_component.name,
            right_component.spatial_component_id,
            right_component.name,
            ST_Equals(left_component.geometry, right_component.geometry),
            ST_Area(
                ST_CollectionExtract(
                    ST_Intersection(left_component.geometry, right_component.geometry),
                    3
                )::geography
            ) / 10000.0
        FROM peer_geometries AS left_component
        JOIN peer_geometries AS right_component
          ON left_component.spatial_component_id < right_component.spatial_component_id
        WHERE ST_Intersects(left_component.geometry, right_component.geometry)
    """
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql, [mpa_id, parent_component_id])
            rows = cursor.fetchall()
    except DatabaseError as exc:
        result = ValidationResult()
        result.add_error(
            "overlap_detection_failed",
            "PostGIS could not compare peer component boundaries.",
        )
        raise SpatialValidationError(result) from exc
    warnings = []
    for left_id, left_name, right_id, right_name, is_duplicate, overlap_ha in rows:
        overlap_ha = float(overlap_ha or 0)
        if overlap_ha <= CONTAINMENT_TOLERANCE_HECTARES:
            continue
        warnings.append(
            {
                "code": "duplicate_geometry" if is_duplicate else "component_overlap",
                "message": (
                    f"{left_name} duplicates {right_name}."
                    if is_duplicate
                    else f"{left_name} overlaps {right_name}."
                ),
                "component_ids": [left_id, right_id],
                "overlap_area_ha": overlap_ha,
            }
        )
    return warnings
