"""Researcher-facing ecosystem serializers (Phase R7B).

Explicit field lists only. `area_value` is the manually entered recorded area of this single record
(baseline = declared/inventory coverage reference; monitoring = a dated recorded observation). It is not
GIS boundary area, not the MPA declared area, not an ordinance-declared area, not a percentage and not
additive across records; no unit conversion is applied (`area_unit` is serialized as stored).

Excluded on purpose: recorded_by, verified_by, notes, free-text status, source_reference,
source_document_id / document data, created_at / updated_at, audit and notification data.
"""

from rest_framework import serializers


class EcosystemMpaSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    name = serializers.CharField()
    mpa_type = serializers.CharField()
    # true = this MPA is currently available through /research/mpas/; implies nothing about the record.
    research_mpa_available = serializers.BooleanField()


class ResearchEcosystemSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    ecosystem_type = serializers.CharField()
    # Exactly as stored: baseline | monitoring.
    record_kind = serializers.CharField()
    # May be null for baseline records; never fabricated.
    observation_date = serializers.DateField(allow_null=True)
    area_value = serializers.FloatField()
    area_unit = serializers.CharField()
    # Release marker (when an Admin verified the record); no actor is exposed.
    verified_at = serializers.DateTimeField()
    mpa = EcosystemMpaSerializer()
