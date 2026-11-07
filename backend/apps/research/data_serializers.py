"""Researcher-facing MPA metadata serializers.

Fields are listed explicitly (never ModelSerializer / __all__). Excluded on
purpose: created_by, archived_by, archive_reason, archived_at, deleted_at,
legacy_mpa_id. Areas are floats, not strings (DRF would otherwise emit Decimal
as text, which GIS clients read as a string column).
"""

from rest_framework import serializers


class ResearchMpaSerializer(serializers.Serializer):
    id = serializers.UUIDField(source="mpa_id")
    name = serializers.CharField()
    short_name = serializers.CharField(allow_null=True)
    mpa_type = serializers.CharField()
    sitio = serializers.CharField(allow_null=True)
    barangay = serializers.CharField(allow_null=True)
    municipality = serializers.CharField(allow_null=True)
    province = serializers.CharField(allow_null=True)
    # MPA-level declared metadata; distinct from component declared areas and
    # from the calculated areas served by the spatial endpoints.
    declared_area_ha = serializers.FloatField(allow_null=True)
    location_description = serializers.CharField(allow_null=True)
    status = serializers.CharField()
    date_established = serializers.DateField(allow_null=True)
    public_description = serializers.CharField(allow_null=True)
    public_history = serializers.CharField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()
