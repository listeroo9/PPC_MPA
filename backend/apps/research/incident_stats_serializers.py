"""Researcher-facing incident statistics serializers (Phase R8A).

Explicit field lists only. Aggregates per (MPA, reporting year); nothing here can carry an incident id,
coordinates, free text, a person, analysis output, priority, report source or an attachment. There is no
category / cause field on purpose (violation_type is free text and has no taxonomy).
"""

from rest_framework import serializers


class IncidentStatsMpaSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    name = serializers.CharField()
    mpa_type = serializers.CharField()
    # true = this MPA is currently available through /research/mpas/; implies nothing about the statistics.
    research_mpa_available = serializers.BooleanField()


class IncidentSeverityCountSerializer(serializers.Serializer):
    # low | medium | high | critical | unspecified
    severity = serializers.CharField()
    count = serializers.IntegerField()


class IncidentResolutionSerializer(serializers.Serializer):
    resolved = serializers.IntegerField()
    unresolved = serializers.IntegerField()
    archived = serializers.IntegerField()


class ResearchIncidentStatisticsSerializer(serializers.Serializer):
    # Deterministic synthetic row key "<mpa_uuid>-<year>"; NOT an incident id.
    id = serializers.CharField()
    mpa = IncidentStatsMpaSerializer()
    # Reporting year (calendar year of reported_at in Asia/Manila).
    year = serializers.IntegerField()
    total_incidents = serializers.IntegerField()
    # true -> by_severity and by_resolution are withheld (total below the minimum bucket size).
    breakdowns_suppressed = serializers.BooleanField()
    by_severity = IncidentSeverityCountSerializer(many=True, allow_null=True)
    by_resolution = IncidentResolutionSerializer(allow_null=True)
