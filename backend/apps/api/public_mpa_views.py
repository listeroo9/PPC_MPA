import json

from django.conf import settings
from rest_framework.permissions import AllowAny
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response
from rest_framework.serializers import (
    DecimalField,
    FloatField,
    IntegerField,
    JSONField,
    Serializer,
    UUIDField,
    CharField,
    DateField,
)
from rest_framework.views import APIView

from apps.core.throttles import CacheFailureSafeAnonRateThrottle
from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    get_or_build_public_payload,
)
from apps.api.system_settings import get_public_system_settings
from apps.domain.services.publication import list_public_mpa_projections

from .throttles import PublicGisRateThrottle


class PublicMpaComponentSerializer(Serializer):
    id = UUIDField()
    name = CharField()
    component_type = CharField()
    parent_component_id = UUIDField(allow_null=True)
    display_order = IntegerField()
    geometry = JSONField()
    # PostGIS area (hectares) of exactly the published `geometry`; null when it cannot be measured.
    calculated_area_ha = FloatField(allow_null=True)
    # Declared (legal/source) area of the published version, as recorded; null when none is recorded.
    declared_area_ha = DecimalField(max_digits=14, decimal_places=4, allow_null=True)


class PublicMpaSerializer(Serializer):
    id = UUIDField()
    name = CharField()
    mpa_type = CharField()
    barangay = CharField(allow_null=True)
    status = CharField()
    date_established = DateField(allow_null=True)
    public_description = CharField(allow_null=True)
    public_history = CharField(allow_null=True)
    area_ha = FloatField()
    # The MPA record's officially recorded declared area; null when none is recorded.
    declared_area_ha = DecimalField(max_digits=14, decimal_places=4, allow_null=True)
    geometry = JSONField()
    spatial_components = PublicMpaComponentSerializer(many=True)


def _build_public_mpa_payload():
    public_settings = get_public_system_settings()
    if not public_settings["publicMap"]["showMpaInformation"]:
        return []
    projections = list_public_mpa_projections()
    serialized = PublicMpaSerializer(projections, many=True).data
    return json.loads(JSONRenderer().render(serialized))


def public_mpa_payload():
    """The exact (cached) public MPA list served by GET /api/v1/public/mpas/.

    Shared with the Research access catalog so that catalog MPA identities are,
    by construction, only what the public map already discloses.
    """
    return get_or_build_public_payload(
        PUBLIC_MPA_CACHE_KEY,
        _build_public_mpa_payload,
        timeout=settings.PUBLIC_MPA_CACHE_SECONDS,
    )


class PublicMpaListView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [CacheFailureSafeAnonRateThrottle, PublicGisRateThrottle]
    throttle_scope = "public_gis"

    def get(self, request):
        return Response(public_mpa_payload())
