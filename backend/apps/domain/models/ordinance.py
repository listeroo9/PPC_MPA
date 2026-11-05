from django.contrib.gis.db import models

from .enums import (
    CoordinateSourceType,
    OrdinanceLegalStatus,
    OrdinanceLifecycleStatus,
    OrdinanceRelationshipType,
    OrdinanceRuleType,
    SpatialPointStatus,
    VerificationStatus,
)
from .fields import UnboundedNumericField


class Ordinance(models.Model):
    ordinance_id = models.UUIDField(primary_key=True)
    legacy_ordinance_id = models.CharField(
        max_length=100, null=True, blank=True, unique=True
    )
    ordinance_number = models.CharField(max_length=100)
    title = models.TextField()
    summary = models.TextField(null=True, blank=True)
    date_enacted = models.DateField(null=True, blank=True)
    effectivity_date = models.DateField(null=True, blank=True)
    issuing_body = models.CharField(max_length=255)
    source_reference = models.TextField(null=True, blank=True)
    legal_status = models.CharField(max_length=16, choices=OrdinanceLegalStatus.choices)
    lifecycle_status = models.CharField(
        max_length=16, choices=OrdinanceLifecycleStatus.choices
    )
    retired_at = models.DateTimeField(null=True, blank=True)
    retired_by = models.ForeignKey(
        "domain.User",
        db_column="retired_by",
        on_delete=models.RESTRICT,
        related_name="retired_ordinances",
        null=True,
        blank=True,
    )
    retirement_reason = models.TextField(null=True, blank=True)
    # Legacy compatibility flag; lifecycle_status is the administrative source of truth.
    is_active = models.BooleanField()
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.SET_NULL,
        related_name="created_ordinances",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    deleted_at = models.DateTimeField(null=True, blank=True)
    mpas = models.ManyToManyField(
        "domain.Mpa",
        through="domain.OrdinanceMpa",
        related_name="ordinances",
    )

    class Meta:
        managed = False
        db_table = "ordinances"

    def __str__(self):
        return f"{self.ordinance_number} — {self.title}"


class OrdinanceMpa(models.Model):
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="mpa_links",
    )
    mpa = models.ForeignKey(
        "domain.Mpa",
        db_column="mpa_id",
        on_delete=models.RESTRICT,
        related_name="ordinance_links",
    )
    pk = models.CompositePrimaryKey("ordinance", "mpa")
    relationship_scope = models.CharField(max_length=64)
    is_primary = models.BooleanField()
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "ordinance_mpas"

    def __str__(self):
        return f"{self.ordinance.ordinance_number} / {self.mpa.name}"


class SourceDocument(models.Model):
    source_document_id = models.UUIDField(primary_key=True)
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="source_documents",
    )
    file_name = models.CharField(max_length=500)
    document_type = models.CharField(max_length=100, null=True, blank=True)
    mime_type = models.CharField(max_length=150, null=True, blank=True)
    storage_key = models.TextField()
    page_count = models.IntegerField(null=True, blank=True)
    checksum = models.CharField(max_length=128, null=True, blank=True)
    uploaded_by = models.ForeignKey(
        "domain.User",
        db_column="uploaded_by",
        on_delete=models.SET_NULL,
        related_name="uploaded_source_documents",
        null=True,
        blank=True,
    )
    uploaded_at = models.DateTimeField()
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    metadata = models.JSONField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "source_documents"

    def __str__(self):
        return self.file_name


class OrdinanceDate(models.Model):
    ordinance_date_id = models.UUIDField(primary_key=True)
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="dates",
    )
    date_role = models.CharField(max_length=64)
    date_value = models.DateField()
    source_document = models.ForeignKey(
        SourceDocument,
        db_column="source_document_id",
        on_delete=models.SET_NULL,
        related_name="ordinance_dates",
        null=True,
        blank=True,
    )
    source_page = models.IntegerField(null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    provenance = models.JSONField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "ordinance_dates"

    def __str__(self):
        return f"{self.date_role}: {self.date_value}"


class OrdinanceSection(models.Model):
    section_id = models.UUIDField(primary_key=True)
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="sections",
    )
    source_document = models.ForeignKey(
        SourceDocument,
        db_column="source_document_id",
        on_delete=models.SET_NULL,
        related_name="sections",
        null=True,
        blank=True,
    )
    section_label = models.CharField(max_length=100)
    sequence_number = models.IntegerField()
    title = models.TextField(null=True, blank=True)
    content = models.TextField()
    category = models.CharField(max_length=80, null=True, blank=True)
    source_page = models.IntegerField(null=True, blank=True)
    source_reference = models.TextField(null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    provenance = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "ordinance_sections"

    def __str__(self):
        return self.section_label


class OrdinanceRule(models.Model):
    rule_id = models.UUIDField(primary_key=True)
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="rules",
    )
    section = models.ForeignKey(
        OrdinanceSection,
        db_column="section_id",
        on_delete=models.RESTRICT,
        related_name="rules",
        null=True,
        blank=True,
    )
    spatial_component = models.ForeignKey(
        "domain.MpaSpatialComponent",
        db_column="spatial_component_id",
        on_delete=models.RESTRICT,
        related_name="ordinance_rules",
        null=True,
        blank=True,
    )
    source_document = models.ForeignKey(
        SourceDocument,
        db_column="source_document_id",
        on_delete=models.SET_NULL,
        related_name="ordinance_rules",
        null=True,
        blank=True,
    )
    rule_type = models.CharField(max_length=16, choices=OrdinanceRuleType.choices)
    rule_label = models.TextField(null=True, blank=True)
    description = models.TextField()
    scope = models.CharField(max_length=80, null=True, blank=True)
    icon_key = models.CharField(max_length=100, null=True, blank=True)
    penalty_amount = models.DecimalField(
        max_digits=14, decimal_places=2, null=True, blank=True
    )
    penalty_currency = models.CharField(max_length=3, null=True, blank=True)
    source_page = models.IntegerField(null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    provenance = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "ordinance_rules"

    def __str__(self):
        return self.description


class OrdinanceRelationship(models.Model):
    relationship_id = models.UUIDField(primary_key=True)
    source_ordinance = models.ForeignKey(
        Ordinance,
        db_column="source_ordinance_id",
        on_delete=models.RESTRICT,
        related_name="outgoing_relationships",
    )
    target_ordinance = models.ForeignKey(
        Ordinance,
        db_column="target_ordinance_id",
        on_delete=models.RESTRICT,
        related_name="incoming_relationships",
    )
    relationship_type = models.CharField(
        max_length=16, choices=OrdinanceRelationshipType.choices
    )
    affected_section = models.CharField(max_length=100, null=True, blank=True)
    source_document = models.ForeignKey(
        SourceDocument,
        db_column="source_document_id",
        on_delete=models.SET_NULL,
        related_name="ordinance_relationships",
        null=True,
        blank=True,
    )
    source_page = models.IntegerField(null=True, blank=True)
    source_reference = models.TextField(null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.SET_NULL,
        related_name="created_ordinance_relationships",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()
    effective_date = models.DateField(null=True, blank=True)
    note = models.TextField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "ordinance_relationships"

    def __str__(self):
        return f"{self.source_ordinance} {self.relationship_type} {self.target_ordinance}"


class OrdinanceDeclaredArea(models.Model):
    declared_area_id = models.UUIDField(primary_key=True)
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="declared_areas",
    )
    spatial_component = models.ForeignKey(
        "domain.MpaSpatialComponent",
        db_column="spatial_component_id",
        on_delete=models.RESTRICT,
        related_name="declared_areas",
        null=True,
        blank=True,
    )
    source_document = models.ForeignKey(
        SourceDocument,
        db_column="source_document_id",
        on_delete=models.RESTRICT,
        related_name="declared_areas",
        null=True,
        blank=True,
    )
    area_name = models.CharField(max_length=255, null=True, blank=True)
    declared_value = models.DecimalField(max_digits=14, decimal_places=4)
    unit = models.CharField(max_length=32)
    scope = models.TextField(null=True, blank=True)
    area_type = models.CharField(max_length=80, null=True, blank=True)
    source_page = models.IntegerField(null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    provenance = models.JSONField(null=True, blank=True)
    raw_declared_value = models.TextField(null=True, blank=True)
    source_reference = models.TextField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "ordinance_declared_areas"

    def __str__(self):
        return self.area_name or f"{self.declared_value} {self.unit}"


class OrdinanceMapReference(models.Model):
    map_reference_id = models.UUIDField(primary_key=True)
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="map_references",
    )
    source_document = models.ForeignKey(
        SourceDocument,
        db_column="source_document_id",
        on_delete=models.RESTRICT,
        related_name="map_references",
        null=True,
        blank=True,
    )
    label = models.CharField(max_length=255)
    reference_type = models.CharField(max_length=64)
    description = models.TextField(null=True, blank=True)
    source_page = models.IntegerField(null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    provenance = models.JSONField(null=True, blank=True)
    source_reference = models.TextField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "ordinance_map_references"

    def __str__(self):
        return self.label


class OrdinanceSpatialSource(models.Model):
    spatial_source_id = models.UUIDField(primary_key=True)
    ordinance = models.ForeignKey(
        Ordinance,
        db_column="ordinance_id",
        on_delete=models.RESTRICT,
        related_name="spatial_sources",
    )
    spatial_component = models.ForeignKey(
        "domain.MpaSpatialComponent",
        db_column="spatial_component_id",
        on_delete=models.RESTRICT,
        related_name="spatial_sources",
        null=True,
        blank=True,
    )
    source_document = models.ForeignKey(
        SourceDocument,
        db_column="source_document_id",
        on_delete=models.RESTRICT,
        related_name="spatial_sources",
        null=True,
        blank=True,
    )
    source_type = models.CharField(max_length=24, choices=CoordinateSourceType.choices)
    coordinate_table_label = models.CharField(max_length=255, null=True, blank=True)
    raw_legal_description = models.TextField(null=True, blank=True)
    raw_coordinate_text = models.TextField(null=True, blank=True)
    source_page = models.IntegerField(null=True, blank=True)
    source_reference = models.TextField(null=True, blank=True)
    axis_description = models.TextField(null=True, blank=True)
    units = models.CharField(max_length=64, null=True, blank=True)
    crs_raw_text = models.TextField(null=True, blank=True)
    datum = models.TextField(null=True, blank=True)
    projection = models.TextField(null=True, blank=True)
    grid_zone = models.TextField(null=True, blank=True)
    epsg_code = models.CharField(max_length=32, null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    unresolved_note = models.TextField(null=True, blank=True)
    provenance = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()
    boundary_version = models.ForeignKey(
        "domain.MpaComponentBoundaryVersion",
        db_column="boundary_version_id",
        on_delete=models.RESTRICT,
        related_name="spatial_sources",
        null=True,
        blank=True,
    )
    source_x = UnboundedNumericField(null=True, blank=True)
    source_y = UnboundedNumericField(null=True, blank=True)
    map_reference = models.ForeignKey(
        OrdinanceMapReference,
        db_column="map_reference_id",
        on_delete=models.RESTRICT,
        related_name="spatial_sources",
        null=True,
        blank=True,
    )

    class Meta:
        managed = False
        db_table = "ordinance_spatial_sources"

    def __str__(self):
        return self.coordinate_table_label or f"{self.ordinance.ordinance_number} source"


class OrdinanceSpatialPoint(models.Model):
    spatial_point_id = models.UUIDField(primary_key=True)
    spatial_source = models.ForeignKey(
        OrdinanceSpatialSource,
        db_column="spatial_source_id",
        on_delete=models.RESTRICT,
        related_name="points",
    )
    point_label = models.CharField(max_length=100, null=True, blank=True)
    raw_coordinate_text = models.TextField(null=True, blank=True)
    raw_row_text = models.TextField(null=True, blank=True)
    candidate_first = models.TextField(null=True, blank=True)
    candidate_second = models.TextField(null=True, blank=True)
    status = models.CharField(max_length=16, choices=SpatialPointStatus.choices)
    source_note = models.TextField(null=True, blank=True)
    latitude = models.DecimalField(
        max_digits=10, decimal_places=7, null=True, blank=True
    )
    longitude = models.DecimalField(
        max_digits=10, decimal_places=7, null=True, blank=True
    )
    geometry = models.PointField(srid=4326, null=True, blank=True)
    verification_status = models.CharField(
        max_length=16, choices=VerificationStatus.choices
    )
    source_page = models.IntegerField(null=True, blank=True)
    sequence_number = models.IntegerField(null=True, blank=True)

    class Meta:
        managed = False
        db_table = "ordinance_spatial_points"

    def __str__(self):
        return self.point_label or str(self.spatial_point_id)
