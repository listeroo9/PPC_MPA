"""Custom activity icon library (Admin manages, Staff selects) and the public image."""

import base64
import binascii
import math

from django.http import HttpResponse
from rest_framework import serializers
from rest_framework.exceptions import APIException
from rest_framework.permissions import AllowAny
from rest_framework.renderers import JSONRenderer
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.throttles import AuthenticatedUserRateThrottle, CacheFailureSafeScopedRateThrottle
from apps.domain.models import ActivityIcon
from apps.domain.services.activity_icons import (
    ICON_CATEGORIES,
    ActivityIconConflict,
    ActivityIconMissing,
    create_icon,
    custom_icon_key,
    delete_icon,
    icon_usage,
    set_icon_active,
    update_icon,
)
from apps.domain.services.icon_images import MAX_ICON_BYTES
from apps.identity.permissions import IsAdmin, IsAdminOrStaff

from .serializers import StrictMetadataSerializer

PUBLIC_IMAGE_MAX_AGE = 24 * 60 * 60
_MAX_BASE64 = 4 * math.ceil(MAX_ICON_BYTES / 3)
_BAD_REQUEST = {"icon_name_invalid", "icon_category_invalid", "icon_image_invalid"}


class Base64ImageField(serializers.CharField):
    """Raw base64 only: no data URL, no declared type or file name, because none of that would be trusted."""

    def __init__(self, **kwargs):
        super().__init__(max_length=_MAX_BASE64, trim_whitespace=False, write_only=True, **kwargs)

    def run_validation(self, data=serializers.empty):
        text = super().run_validation(data)
        try:
            return base64.b64decode(text, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise serializers.ValidationError("Provide the PNG image as base64.") from exc


class ActivityIconCreateSerializer(StrictMetadataSerializer):
    name = serializers.CharField(max_length=80)
    category = serializers.ChoiceField(choices=ICON_CATEGORIES)
    image_base64 = Base64ImageField()


class ActivityIconUpdateSerializer(StrictMetadataSerializer):
    name = serializers.CharField(max_length=80, required=False)
    category = serializers.ChoiceField(choices=ICON_CATEGORIES, required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError({"detail": "Provide a name or a category."})
        return attrs


class EmptySerializer(StrictMetadataSerializer):
    pass


def _representation(icon):
    return {
        "id": str(icon.pk),
        "icon_key": custom_icon_key(icon.pk),
        "name": icon.name,
        "category": icon.category,
        "is_active": icon.is_active,
        "width": icon.width,
        "height": icon.height,
        "created_at": icon.created_at,
        "updated_at": icon.updated_at,
    }


def _run(command, **values):
    try:
        return command(**values)
    except ActivityIconMissing as exc:
        error = APIException({"detail": "Not found."})
        error.status_code = 404
        raise error from exc
    except ActivityIconConflict as exc:
        error = APIException({"code": exc.code, "detail": str(exc), **({"usage": exc.details} if exc.details else {})})
        error.status_code = 400 if exc.code in _BAD_REQUEST else 409
        raise error from exc


class _IconView(APIView):
    throttle_scope = "activity_icon_write"

    def get_throttles(self):
        if self.request.method in ("GET", "HEAD", "OPTIONS"):
            return super().get_throttles()
        return [AuthenticatedUserRateThrottle(), CacheFailureSafeScopedRateThrottle()]


class ActivityIconListView(_IconView):
    permission_classes = [IsAdminOrStaff]

    def get_permissions(self):
        if self.request.method == "POST":
            return [IsAdmin()]
        return super().get_permissions()

    def get(self, request):
        icons = ActivityIcon.objects.defer("image").order_by("category", "name", "activity_icon_id")
        if request.user.role_code != "admin":
            icons = icons.filter(is_active=True)  # Staff only select; archived icons are an Admin concern
        return Response({"results": [_representation(icon) for icon in icons]})

    def post(self, request):
        serializer = ActivityIconCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        icon = _run(create_icon, actor=request.user, name=values["name"], category=values["category"], image=values["image_base64"])
        return Response(_representation(icon), status=201)


class ActivityIconDetailView(_IconView):
    permission_classes = [IsAdmin]

    def get(self, request, icon_id):
        icon = ActivityIcon.objects.defer("image").filter(pk=icon_id).first()
        if icon is None:
            return Response({"detail": "Not found."}, status=404)
        return Response({**_representation(icon), "usage": icon_usage(icon.pk)})

    def patch(self, request, icon_id):
        serializer = ActivityIconUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(_representation(_run(update_icon, actor=request.user, icon_id=icon_id, **serializer.validated_data)))

    def delete(self, request, icon_id):
        _run(delete_icon, actor=request.user, icon_id=icon_id)
        return Response(status=204)


class _ActiveStateView(_IconView):
    permission_classes = [IsAdmin]
    is_active = None

    def post(self, request, icon_id):
        EmptySerializer(data=request.data).is_valid(raise_exception=True)
        return Response(_representation(_run(set_icon_active, actor=request.user, icon_id=icon_id, is_active=self.is_active)))


class ActivityIconArchiveView(_ActiveStateView):
    is_active = False


class ActivityIconRestoreView(_ActiveStateView):
    is_active = True


class PublicActivityIconImageView(APIView):
    """One icon's PNG bytes, by identifier. No name, creator, state or listing. Archived icons still display on existing rules."""

    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "public_activity_icon"
    http_method_names = ["get", "head", "options"]

    def perform_content_negotiation(self, request, force=False):
        # <img> requests may accept only image types; the JSON renderer is used for errors alone.
        return JSONRenderer(), JSONRenderer.media_type

    def get(self, request, icon_id):
        image = ActivityIcon.objects.filter(pk=icon_id).values_list("image", flat=True).first()
        if image is None:
            return Response({"detail": "Not found."}, status=404)
        return HttpResponse(bytes(image), content_type="image/png")

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        if response.status_code == 200 and request.method in ("GET", "HEAD"):
            response["Cache-Control"] = f"public, max-age={PUBLIC_IMAGE_MAX_AGE}"
            response["Content-Disposition"] = 'inline; filename="activity-icon.png"'
            response["Content-Security-Policy"] = "default-src 'none'; sandbox"
            response["Cross-Origin-Resource-Policy"] = "cross-origin"
            response["X-Content-Type-Options"] = "nosniff"
        else:
            response["Cache-Control"] = "private, no-store"
        return response
