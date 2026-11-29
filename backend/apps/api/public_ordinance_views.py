import json
from datetime import datetime, time, timedelta

from django.conf import settings
from django.http import Http404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.permissions import AllowAny
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.api.system_settings import get_public_system_settings
from apps.core.public_cache import PUBLIC_MPA_LEGAL_CACHE_KEY, get_or_build_public_payload
from apps.core.throttles import CacheFailureSafeAnonRateThrottle
from apps.domain.services.public_ordinances import (
    empty_projection,
    project_public_ordinances,
)

from .public_mpa_views import public_mpa_payload


class PublicOrdinanceRuleSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    type = serializers.CharField()
    label = serializers.CharField(allow_null=True)
    description = serializers.CharField()
    icon_key = serializers.CharField(allow_null=True)
    scope_type = serializers.CharField()
    component_id = serializers.UUIDField(allow_null=True)
    component_name = serializers.CharField(allow_null=True)
    penalty_amount = serializers.DecimalField(
        max_digits=14, decimal_places=2, allow_null=True
    )
    penalty_currency = serializers.CharField(allow_null=True)


class PublicOrdinanceDateSerializer(serializers.Serializer):
    role = serializers.CharField()
    date = serializers.DateField()


class PublicOrdinanceInstrumentSerializer(serializers.Serializer):
    number = serializers.CharField()
    title = serializers.CharField()
    issuing_body = serializers.CharField()
    legal_status = serializers.CharField()
    date_enacted = serializers.DateField(allow_null=True)
    effectivity_date = serializers.DateField(allow_null=True)
    dates = PublicOrdinanceDateSerializer(many=True)
    rules = PublicOrdinanceRuleSerializer(many=True)


class PublicMpaOrdinanceSerializer(serializers.Serializer):
    state = serializers.CharField()
    ordinance = PublicOrdinanceInstrumentSerializer(allow_null=True)
    amendment = PublicOrdinanceInstrumentSerializer(allow_null=True)


def legal_cache_timeout(now=None):
    """Public MPA lifetime, cut at local midnight: legal effect changes by calendar date."""
    local = timezone.localtime(now)
    midnight = timezone.make_aware(
        datetime.combine(local.date() + timedelta(days=1), time.min)
    )
    return max(
        1,
        min(settings.PUBLIC_MPA_CACHE_SECONDS, int((midnight - local).total_seconds())),
    )


def _build_public_legal_payload():
    projections = project_public_ordinances(public_mpa_payload())
    return {
        mpa_id: json.loads(
            JSONRenderer().render(PublicMpaOrdinanceSerializer(projection).data)
        )
        for mpa_id, projection in projections.items()
    }


class PublicMpaOrdinanceView(APIView):
    """Public legal information for one MPA that the public map already discloses."""

    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [CacheFailureSafeAnonRateThrottle]
    http_method_names = ["get", "head", "options"]

    def get(self, request, mpa_id):
        mpa_id = str(mpa_id)
        if not any(mpa["id"] == mpa_id for mpa in public_mpa_payload()):
            raise Http404
        if not get_public_system_settings()["publicMap"]["showOrdinanceInformation"]:
            return Response(empty_projection("not_disclosed"))
        payload = get_or_build_public_payload(
            PUBLIC_MPA_LEGAL_CACHE_KEY,
            _build_public_legal_payload,
            timeout=legal_cache_timeout(),
        )
        if mpa_id not in payload:
            raise Http404
        return Response(payload[mpa_id])
