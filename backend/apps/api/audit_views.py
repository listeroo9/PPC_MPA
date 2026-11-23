from django.conf import settings
from django.db.models import Q
from rest_framework import serializers
from rest_framework.generics import GenericAPIView
from rest_framework.response import Response

from apps.domain.models import AuditLog
from apps.identity.permissions import IsAdmin
from .pagination import OperationalPageNumberPagination


class AuditLogListFilters(serializers.Serializer):
    search = serializers.CharField(
        required=False,
        max_length=settings.API_MAX_SEARCH_QUERY_LENGTH,
        trim_whitespace=True,
    )
    status = serializers.ChoiceField(
        required=False,
        choices=(
            ("success", "Success"),
            ("failed", "Failed"),
            ("approved", "Approved"),
            ("rejected", "Rejected"),
        ),
    )
    user = serializers.CharField(required=False, max_length=254)
    action = serializers.CharField(required=False, max_length=100)
    module = serializers.CharField(required=False, max_length=100)
    mpa_id = serializers.UUIDField(required=False)
    role = serializers.ChoiceField(
        required=False,
        choices=(("admin", "Admin"), ("staff", "Staff")),
    )
    date_from = serializers.DateField(required=False)
    date_to = serializers.DateField(required=False)

    def validate(self, attrs):
        if (
            attrs.get("date_from")
            and attrs.get("date_to")
            and attrs["date_from"] > attrs["date_to"]
        ):
            raise serializers.ValidationError(
                {"date_to": "Must be on or after date_from."}
            )
        return attrs


class AuditLogListView(GenericAPIView):
    permission_classes = [IsAdmin]
    pagination_class = OperationalPageNumberPagination

    def get(self, request, *args, **kwargs):
        filter_params = request.query_params.copy()
        filter_params.pop("page", None)
        filter_params.pop("page_size", None)
        filters = AuditLogListFilters(data=filter_params)
        filters.is_valid(raise_exception=True)
        values = filters.validated_data
        records = AuditLog.objects.select_related(
            "actor_user",
            "actor_user__role",
            "mpa",
        )
        if values.get("search"):
            query = values["search"]
            records = records.filter(
                Q(actor_user__email__icontains=query)
                | Q(action__icontains=query)
                | Q(details__icontains=query)
                | Q(target_label__icontains=query)
            )
        if values.get("status"):
            if values["status"] in {"success", "approved", "rejected"}:
                records = records.filter(status__iexact=values["status"])
            else:
                records = records.filter(
                    Q(status__iexact="failure") | Q(status__iexact="failed")
                )
        if values.get("action"):
            records = records.filter(action__icontains=values["action"])
        if values.get("module"):
            records = records.filter(module__icontains=values["module"])
        if values.get("user"):
            records = records.filter(
                actor_user__email__icontains=values["user"]
            )
        if values.get("role"):
            records = records.filter(actor_user__role__role_code=values["role"])
        if values.get("mpa_id"):
            records = records.filter(mpa_id=values["mpa_id"])
        if values.get("date_from"):
            records = records.filter(created_at__date__gte=values["date_from"])
        if values.get("date_to"):
            records = records.filter(created_at__date__lte=values["date_to"])
        records = records.order_by("-created_at", "-audit_log_id")
        page = self.paginate_queryset(records)
        data = [
                {
                    "id": str(record.audit_log_id),
                    "timestamp": record.created_at,
                    "user": record.actor_user.email if record.actor_user else "System",
                    "role": record.actor_user.role.role_code if record.actor_user else None,
                    "action": record.action,
                    "target": record.target_label,
                    "mpaId": str(record.mpa_id) if record.mpa_id else None,
                    "mpaName": record.mpa.name if record.mpa else None,
                    "details": record.details,
                    "status": record.status,
                    "ipAddress": record.ip_address,
                    "device": record.device,
                    "browser": record.browser,
                    "severity": record.severity,
                    "module": record.module,
                }
                for record in page
        ]
        return self.get_paginated_response(data)
