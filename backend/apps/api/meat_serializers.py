from collections.abc import Mapping

from rest_framework import serializers

from apps.domain.models import MeatItem
from apps.domain.services.meat import calculate_meat_result


class StrictSerializer(serializers.Serializer):
    def to_internal_value(self, data):
        if isinstance(data, Mapping):
            unknown_fields = sorted(set(data) - set(self.fields))
            if unknown_fields:
                raise serializers.ValidationError(
                    {"unsupported_fields": unknown_fields}
                )
        return super().to_internal_value(data)


class MeatItemReadSerializer(serializers.ModelSerializer):
    item_code = serializers.CharField()

    class Meta:
        model = MeatItem
        fields = (
            "meat_item_id",
            "item_code",
            "level_number",
            "section_code",
            "title",
            "guide_question",
            "verification_guidance",
            "max_points",
            "is_threshold",
            "sequence_number",
        )


class MeatResponseReadSerializer(serializers.Serializer):
    item_code = serializers.CharField(source="meat_item.item_code")
    actual_points = serializers.IntegerField(allow_null=True)
    remarks = serializers.CharField(allow_null=True)


class MeatAssessmentReadSerializer(serializers.Serializer):
    assessment_id = serializers.UUIDField()
    mpa_id = serializers.UUIDField()
    mpa_name = serializers.CharField(source="mpa.name")
    assessment_date = serializers.DateField()
    submitted_by_id = serializers.UUIDField(source="submitted_by.user_id")
    submitted_by_name = serializers.CharField(source="submitted_by.display_name")
    status = serializers.CharField()
    evaluator_name = serializers.CharField()
    evaluator_organization = serializers.CharField(allow_null=True)
    evaluator_role = serializers.CharField(allow_null=True)
    notes = serializers.CharField(allow_null=True)
    admin_feedback = serializers.CharField(allow_null=True)
    reviewed_by_id = serializers.UUIDField(source="reviewed_by.user_id", allow_null=True)
    reviewed_by_name = serializers.CharField(source="reviewed_by.display_name", allow_null=True)
    reviewed_at = serializers.DateTimeField(allow_null=True)
    returned_by_id = serializers.UUIDField(source="returned_by.user_id", allow_null=True)
    returned_by_name = serializers.CharField(source="returned_by.display_name", allow_null=True)
    returned_at = serializers.DateTimeField(allow_null=True)
    created_at = serializers.DateTimeField()
    updated_at = serializers.DateTimeField()
    # Operational only (authenticated Admin/Staff). Never part of the public or Research projections.
    lifecycle_status = serializers.CharField()
    lifecycle_changed_at = serializers.DateTimeField(allow_null=True)
    lifecycle_changed_by_id = serializers.UUIDField(source="lifecycle_changed_by.user_id", allow_null=True)
    lifecycle_changed_by_name = serializers.CharField(source="lifecycle_changed_by.display_name", allow_null=True)
    lifecycle_reason = serializers.CharField(allow_null=True)
    responses = serializers.SerializerMethodField()
    result = serializers.SerializerMethodField()

    def get_responses(self, instance):
        responses = sorted(
            instance.responses.all(),
            key=lambda response: response.meat_item.sequence_number,
        )
        return MeatResponseReadSerializer(responses, many=True).data

    def get_result(self, instance):
        items = list(MeatItem.objects.order_by("sequence_number", "meat_item_id"))
        if len(items) != 48 or instance.mpa.date_established is None:
            return None
        return calculate_meat_result(
            items=items,
            responses=list(instance.responses.all()),
            assessment_date=instance.assessment_date,
            establishment_date=instance.mpa.date_established,
        )


class MeatAssessmentCreateSerializer(StrictSerializer):
    mpa_id = serializers.UUIDField()
    assessment_date = serializers.DateField()
    evaluator_name = serializers.CharField(
        max_length=200, required=False, allow_blank=True, trim_whitespace=True
    )
    evaluator_organization = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True,
        trim_whitespace=True,
    )
    evaluator_role = serializers.CharField(
        max_length=128, required=False, allow_null=True, allow_blank=True,
        trim_whitespace=True,
    )
    notes = serializers.CharField(required=False, allow_null=True, allow_blank=True)


class MeatAssessmentUpdateSerializer(StrictSerializer):
    mpa_id = serializers.UUIDField(required=False)
    assessment_date = serializers.DateField(required=False)
    evaluator_name = serializers.CharField(
        max_length=200, required=False, allow_blank=True, trim_whitespace=True
    )
    evaluator_organization = serializers.CharField(
        max_length=255, required=False, allow_null=True, allow_blank=True,
        trim_whitespace=True,
    )
    evaluator_role = serializers.CharField(
        max_length=128, required=False, allow_null=True, allow_blank=True,
        trim_whitespace=True,
    )
    notes = serializers.CharField(required=False, allow_null=True, allow_blank=True)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("Provide at least one assessment field.")
        return attrs


class MeatResponseWriteItemSerializer(StrictSerializer):
    item_code = serializers.CharField(max_length=16, trim_whitespace=True)
    actual_points = serializers.IntegerField(required=False, allow_null=True)
    remarks = serializers.CharField(required=False, allow_null=True, allow_blank=True)


class MeatResponsesWriteSerializer(StrictSerializer):
    responses = MeatResponseWriteItemSerializer(many=True)


class MeatReturnSerializer(StrictSerializer):
    reason = serializers.CharField(trim_whitespace=True, allow_blank=False)


class MeatLifecycleSerializer(StrictSerializer):
    """Deactivate / reactivate body. The service re-checks the reason (non-blank, at most 4000 characters)."""

    reason = serializers.CharField(trim_whitespace=True, allow_blank=False, max_length=4000)


class MeatAssessmentListQuerySerializer(serializers.Serializer):
    """Optional list filters; unknown values are a 400, never silently ignored."""

    lifecycle = serializers.ChoiceField(choices=("active", "inactive"), required=False)
    status = serializers.ChoiceField(choices=("draft", "submitted", "returned", "reviewed"), required=False)


class EmptyMeatCommandSerializer(StrictSerializer):
    pass


class PublicMeatAssessmentSerializer(serializers.Serializer):
    """Public projection. Context ``show_assessment_dates`` (System Settings effectiveness.showAssessmentDates,
    default True): when False the evaluation date is withheld (null), and so is the result's ``age_years``,
    which with the public date established would reveal it."""

    mpa_id = serializers.UUIDField()
    assessment_date = serializers.DateField()
    result = serializers.SerializerMethodField()

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not self.context.get("show_assessment_dates", True):
            data["assessment_date"] = None
            if data["result"] is not None:
                data["result"] = {**data["result"], "age_years": None}
        return data

    def get_result(self, instance):
        items = list(MeatItem.objects.order_by("sequence_number", "meat_item_id"))
        if len(items) != 48 or instance.mpa.date_established is None:
            return None
        return calculate_meat_result(
            items=items,
            responses=list(instance.responses.all()),
            assessment_date=instance.assessment_date,
            establishment_date=instance.mpa.date_established,
        )
