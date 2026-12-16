from dataclasses import dataclass
import json

from django.db import connection

from apps.domain.models import MpaComponentBoundaryVersion
from apps.domain.selectors import mpas as mpa_selectors
from apps.domain.services.spatial import area_hectares_sql, validate_boundary_geometry


@dataclass(frozen=True)
class PublicBoundaryResolution:
    component_id: object
    boundary_version: MpaComponentBoundaryVersion | None
    geometry: object | None
    source: str
    verification_state: str
    reason: str | None = None

    @property
    def eligible(self):
        return self.geometry is not None


def _verification_state_from_value(verification):
    if verification == "verified":
        return "verified"
    if verification is None:
        return "legacy_unknown"
    return "explicitly_unverified"


def _verification_state(version, *, current_component_status=None):
    verification = version.verification_status
    if verification is None and version.status == "current":
        verification = current_component_status
    return _verification_state_from_value(verification)


def _usable_geometry(geometry, verification_state):
    if verification_state not in {"verified", "legacy_unknown"}:
        return False
    return geometry is not None and validate_boundary_geometry(geometry).valid


def _usable_version(version, verification_state):
    return _usable_geometry(version.geometry, verification_state)


def resolve_public_boundary(component) -> PublicBoundaryResolution:
    component_id = component.spatial_component_id
    mpa = getattr(component, "mpa", None)
    if mpa is not None and (mpa.status != "active" or mpa.archived_at is not None):
        return PublicBoundaryResolution(
            component_id,
            None,
            None,
            "none",
            "unavailable",
            "Archived or inactive MPAs are not publicly eligible.",
        )
    if component.status != "active":
        return PublicBoundaryResolution(
            component_id,
            None,
            None,
            "none",
            "unavailable",
            "Retired components are not publicly eligible.",
        )

    if hasattr(component, "api_boundary_versions"):
        versions = list(component.api_boundary_versions)
    else:
        versions = list(
            component.boundary_versions.order_by("-created_at", "boundary_version_id")
        )
    if not versions:
        state = _verification_state_from_value(component.verification_status)
        if _usable_geometry(component.boundary, state):
            return PublicBoundaryResolution(
                component_id,
                None,
                component.boundary,
                "legacy",
                state,
            )
        return PublicBoundaryResolution(
            component_id,
            None,
            None,
            "none",
            state,
            "No eligible boundary-version or legacy compatibility geometry is available.",
        )

    current_versions = [version for version in versions if version.status == "current"]
    if len(current_versions) > 1:
        return PublicBoundaryResolution(
            component_id,
            None,
            None,
            "none",
            "unavailable",
            "Multiple current boundary versions violate the component invariant.",
        )
    if current_versions:
        current = current_versions[0]
        state = _verification_state(
            current, current_component_status=component.verification_status
        )
        if _usable_version(current, state):
            return PublicBoundaryResolution(
                component_id,
                current,
                current.geometry,
                "current",
                state,
            )

    historical_versions = sorted(
        (version for version in versions if version.status == "historical"),
        key=lambda version: (
            version.created_at,
            str(version.boundary_version_id),
        ),
        reverse=True,
    )
    for version in historical_versions:
        state = _verification_state(version)
        if _usable_version(version, state):
            return PublicBoundaryResolution(
                component_id,
                version,
                version.geometry,
                "historical_fallback",
                state,
            )

    if current_versions:
        current_state = _verification_state(
            current_versions[0],
            current_component_status=component.verification_status,
        )
        reason = "The current boundary is not eligible for public publication."
        return PublicBoundaryResolution(
            component_id,
            current_versions[0],
            None,
            "none",
            current_state,
            reason,
        )
    if any(version.status == "pending" for version in versions):
        state = "pending"
    elif any(version.status == "rejected" for version in versions):
        state = "rejected"
    else:
        state = "unavailable"
    return PublicBoundaryResolution(
        component_id,
        None,
        None,
        "none",
        state,
        "No current or historically eligible boundary is available.",
    )


def _public_extent(components, measured=()):
    """One statement per MPA: the union of ``components`` (GeoJSON + area) and,
    in the same round trip, the canonical area of each ``measured`` geometry
    (in order; None where it cannot be measured).
    """
    geometry_hex = [bytes(component.geometry.ewkb).hex() for component in components]
    measured_hex = [bytes(item.geometry.ewkb).hex() for item in measured]
    with connection.cursor() as cursor:
        cursor.execute(
            f"""
            WITH supplied AS (
                SELECT ST_GeomFromEWKB(decode(value, 'hex')) AS geometry
                FROM unnest(%s::text[]) AS value
            ),
            merged AS (
                SELECT ST_Union(geometry) AS geometry
                FROM supplied
            ),
            measured AS (
                SELECT position, ST_GeomFromEWKB(decode(value, 'hex')) AS geometry
                FROM unnest(%s::text[]) WITH ORDINALITY AS item(value, position)
            )
            SELECT
                ST_AsGeoJSON(merged.geometry),
                ST_Area(merged.geometry::geography) / 10000.0,
                ARRAY(
                    SELECT {area_hectares_sql("measured.geometry")}
                    FROM measured
                    ORDER BY measured.position
                )::double precision[]
            FROM merged
            WHERE merged.geometry IS NOT NULL AND NOT ST_IsEmpty(merged.geometry)
            """,
            [geometry_hex, measured_hex],
        )
        result = cursor.fetchone()
    if result is None:
        return None, None, []
    geometry_json, area_ha, measured_areas = result
    return (
        json.loads(geometry_json),
        float(area_ha),
        [None if value is None else float(value) for value in measured_areas],
    )


def project_public_mpa(mpa):
    components = getattr(mpa, "api_spatial_components", ())
    active_components = [
        component for component in components if component.status == "active"
    ]
    top_level_components = [
        component
        for component in active_components
        if component.parent_component_id is None
    ]
    if not top_level_components:
        return None

    resolutions = {
        component.spatial_component_id: resolve_public_boundary(component)
        for component in active_components
    }
    if any(
        not resolutions[component.spatial_component_id].eligible
        for component in top_level_components
    ):
        return None

    eligible_components = [
        component
        for component in active_components
        if resolutions[component.spatial_component_id].eligible
    ]
    # Each component's area is measured on exactly the geometry it publishes
    # (current verified, historical fallback or legacy), in the same statement.
    geometry, area_ha, component_areas = _public_extent(
        [
            resolutions[component.spatial_component_id]
            for component in top_level_components
        ],
        [
            resolutions[component.spatial_component_id]
            for component in eligible_components
        ],
    )
    if geometry is None:
        return None

    public_components = []
    for component, component_area_ha in zip(eligible_components, component_areas, strict=True):
        resolution = resolutions[component.spatial_component_id]
        public_components.append(
            {
                "id": str(component.spatial_component_id),
                "name": component.name,
                "component_type": component.component_type,
                "parent_component_id": (
                    str(component.parent_component_id)
                    if component.parent_component_id
                    else None
                ),
                "display_order": component.display_order,
                "geometry": json.loads(resolution.geometry.geojson),
                "calculated_area_ha": component_area_ha,
                # The declared (legal/source) area of exactly the version published above (current verified or historical
                # fallback); legacy geometry has no version and so no declared value. Never derived from GIS or other versions.
                "declared_area_ha": (
                    resolution.boundary_version.declared_area_ha
                    if resolution.boundary_version is not None
                    else None
                ),
            }
        )

    return {
        "id": str(mpa.mpa_id),
        "name": mpa.name,
        "mpa_type": mpa.mpa_type,
        "barangay": mpa.barangay,
        "status": "active",
        "date_established": (
            mpa.date_established.isoformat() if mpa.date_established else None
        ),
        "public_description": mpa.public_description,
        "public_history": mpa.public_history,
        "area_ha": area_ha,
        # The MPA record's officially recorded declared area (approved changes only); never a sum of components.
        "declared_area_ha": mpa.declared_area_ha,
        "geometry": geometry,
        "spatial_components": public_components,
    }


def list_public_mpa_projections():
    projections = []
    for mpa in mpa_selectors.list_public_mpa_sources():
        projection = project_public_mpa(mpa)
        if projection is not None:
            projections.append(projection)
    return projections
