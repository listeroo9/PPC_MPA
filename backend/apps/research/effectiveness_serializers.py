"""Researcher-facing effectiveness (MEAT) serializers (Phase R6A).

Explicit field lists only. `result` mirrors the output of the domain function `calculate_meat_result`
key for key (string level keys, unrounded floats); this API adds no score, percentage, grade or
maximum of its own. Excluded on purpose: submitter / evaluator / reviewer / returner identity,
evaluator organization and role, assessment notes, admin_feedback, response remarks,
verification_guidance, created_at / updated_at / returned_at, audit and notification data.
"""

from rest_framework import serializers


class EffectivenessMpaSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    name = serializers.CharField()
    mpa_type = serializers.CharField()
    # The MPA's CURRENT date_established at request time (drives age_years / age-gated levels);
    # not an assessment-time snapshot.
    date_established = serializers.DateField()
    # true = this MPA is currently available through /research/mpas/; implies nothing about the
    # validity of the assessment.
    research_mpa_available = serializers.BooleanField()


class FocusScoreSerializer(serializers.Serializer):
    actual = serializers.IntegerField()
    max = serializers.IntegerField()
    percentage = serializers.FloatField()
    item_codes = serializers.ListField(child=serializers.CharField())


class EffectivenessResultSerializer(serializers.Serializer):
    level_scores = serializers.DictField(child=serializers.IntegerField())
    total_cumulative_score = serializers.IntegerField()
    overall_rating = serializers.CharField()
    management_level_achieved = serializers.CharField()
    thresholds_satisfied = serializers.DictField(child=serializers.BooleanField())
    age_years = serializers.IntegerField()
    management_focus_scores = serializers.DictField(child=FocusScoreSerializer())


class EffectivenessResponseSerializer(serializers.Serializer):
    item_code = serializers.CharField()
    sequence = serializers.IntegerField()
    level_number = serializers.IntegerField()
    section_code = serializers.CharField(allow_null=True)
    title = serializers.CharField()
    guide_question = serializers.CharField()
    max_points = serializers.IntegerField()
    is_threshold = serializers.BooleanField()
    actual_points = serializers.IntegerField(allow_null=True)


class ResearchEffectivenessAssessmentSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    assessment_date = serializers.DateField()
    status = serializers.CharField()
    reviewed_at = serializers.DateTimeField(allow_null=True)
    mpa = EffectivenessMpaSerializer()
    result = EffectivenessResultSerializer()
    responses = EffectivenessResponseSerializer(many=True)
