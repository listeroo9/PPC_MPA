from django.contrib.gis.db import models

from .enums import (
    BoundaryVersionStatus,
    GeometryLifecycleStatus,
    MpaStatus,
    SpatialComponentStatus,
    VerificationStatus,
)


class Mpa(models.Model):
    mpa_id = models.UUIDField(primary_key=True)
    legacy_mpa_id = models.CharField(max_length=100, null=True, blank=True, unique=True)
    name = models.CharField(max_length=255)
    short_name = models.CharField(max_length=255, null=True, blank=True)
    mpa_type = models.CharField(max_length=64)
    sitio = models.CharField(max_length=255, null=True, blank=True)
    barangay = models.CharField(max_length=255, null=True, blank=True)
    municipality = models.CharField(max_length=255, null=True, blank=True)
    province = models.CharField(max_length=255, null=True, blank=True)
    declared_area_ha = models.DecimalField(
        max_digits=14, decimal_places=4, null=True, blank=True
    )
    location_description = models.TextField(null=True, blank=True)
    status = models.CharField(max_length=16, choices=MpaStatus.choices)
    date_established = models.DateField(null=True, blank=True)
    public_description = models.TextField(null=True, blank=True)
    public_history = models.TextField(null=True, blank=True)
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.SET_NULL,
        related_name="created_mpas",
        null=True,
        blank=True,
    )
    archived_at = models.DateTimeField(null=True, blank=True)
    archived_by = models.ForeignKey(
        "domain.User",
        db_column="archived_by",
        on_delete=models.RESTRICT,
        related_name="archived_mpas",
        null=True,
        blank=True,
    )
    archive_reason = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "mpas"

    def __str__(self):
        return self.name


class MpaGeometry(models.Model):
    geometry_id = models.UUIDField(primary_key=True)
    mpa = models.ForeignKey(
        Mpa,
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="legacy_geometries",
    )
    geometry = models.MultiPolygonField(srid=4326, null=True, blank=True)
    geometry_status = models.CharField(
        max_length=16, choices=GeometryLifecycleStatus.choices
    )
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    source_type = models.CharField(max_length=64, null=True, blank=True)
    is_current = models.BooleanField()
    verified_by = models.ForeignKey(
        "domain.User",
        db_column="verified_by",
        on_delete=models.SET_NULL,
        related_name="verified_legacy_geometries",
        null=True,
        blank=True,
    )
    verified_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.SET_NULL,
        related_name="created_legacy_geometries",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "mpa_geometries"

    def __str__(self):
        return f"Legacy geometry for {self.mpa}"


class MpaSpatialComponent(models.Model):
    spatial_component_id = models.UUIDField(primary_key=True)
    mpa = models.ForeignKey(
        Mpa,
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="spatial_components",
    )
    ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="legacy_establishing_components",
        null=True,
        blank=True,
    )
    parent_component = models.ForeignKey(
        "self",
        db_column="parent_component_id",
        on_delete=models.RESTRICT,
        related_name="child_components",
        null=True,
        blank=True,
    )
    # The SQL composite FK enforces that a parent belongs to the same MPA.
    name = models.CharField(max_length=255)
    component_type = models.CharField(max_length=100)
    zone_name = models.CharField(max_length=255, null=True, blank=True)
    site_name = models.CharField(max_length=255, null=True, blank=True)
    boundary_description = models.TextField(null=True, blank=True)
    # Legacy compatibility geometry; new authoritative geometry belongs to boundary versions.
    boundary = models.MultiPolygonField(srid=4326, null=True, blank=True)
    geometry_status = models.CharField(
        max_length=16, choices=GeometryLifecycleStatus.choices
    )
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    display_order = models.IntegerField()
    status = models.CharField(max_length=16, choices=SpatialComponentStatus.choices)
    retired_at = models.DateTimeField(null=True, blank=True)
    retired_by = models.ForeignKey(
        "domain.User",
        db_column="retired_by",
        on_delete=models.RESTRICT,
        related_name="retired_spatial_components",
        null=True,
        blank=True,
    )
    retirement_reason = models.TextField(null=True, blank=True)
    source_ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="source_ordinance_id",
        on_delete=models.RESTRICT,
        related_name="established_components",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "mpa_spatial_components"

    def __str__(self):
        return self.name


class MpaComponentBoundaryVersion(models.Model):
    boundary_version_id = models.UUIDField(primary_key=True)
    spatial_component = models.ForeignKey(
        MpaSpatialComponent,
        db_column="spatial_component_id",
        on_delete=models.RESTRICT,
        related_name="boundary_versions",
    )
    # Authoritative future geometry history for a stable component.
    geometry = models.MultiPolygonField(srid=4326, null=True, blank=True)
    status = models.CharField(max_length=16, choices=BoundaryVersionStatus.choices)
    verification_status = models.CharField(
        max_length=16,
        choices=VerificationStatus.choices,
        null=True,
        blank=True,
    )
    verified_by = models.ForeignKey(
        "domain.User",
        db_column="verified_by",
        on_delete=models.RESTRICT,
        related_name="verified_boundary_versions",
        null=True,
        blank=True,
    )
    verified_at = models.DateTimeField(null=True, blank=True)
    verification_note = models.TextField(null=True, blank=True)
    source_checked = models.BooleanField(null=True, blank=True)
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.SET_NULL,
        related_name="created_boundary_versions",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    source_ordinance = models.ForeignKey(
        "domain.Ordinance",
        db_column="source_ordinance_id",
        on_delete=models.RESTRICT,
        related_name="revision_boundary_versions",
        null=True,
        blank=True,
    )
    effective_date = models.DateField(null=True, blank=True)
    declared_area_ha = models.DecimalField(
        max_digits=14, decimal_places=4, null=True, blank=True
    )
    coordinate_source = models.JSONField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "mpa_component_boundary_versions"

    def __str__(self):
        return f"{self.spatial_component.name} boundary ({self.status})"
