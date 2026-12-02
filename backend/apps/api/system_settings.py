import copy
import uuid
from typing import Any

from django.conf import settings as django_settings
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.models import AuditLog, SystemSetting
from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    PUBLIC_SYSTEM_SETTINGS_CACHE_KEY,
    get_or_build_public_payload,
    invalidate_public_cache_on_commit,
)
from apps.identity.permissions import IsAdmin

SYSTEM_SETTINGS_KEY = "mpa_system_settings"

DEFAULT_SYSTEM_SETTINGS: dict[str, Any] = {
    "systemInformation": {
        "name": "Puerto Princesa MPA Management System",
        "organization": "Puerto Princesa City Environment and Natural Resources Office",
        "description": "Dynamic management and spatial information system for Puerto Princesa marine protected areas.",
        "contactEmail": "mpa@puertoprincesampa.gov",
        "contactPhone": "+63 (48) 434-1234",
        "version": "1.0",
    },
    "map": {
        "defaultBasemap": "street",
        "defaultCenter": {"lat": 9.74, "lng": 118.74},
        "defaultZoom": 11,
        "coordinateSystem": "WGS84",
        "areaUnit": "hectares",
    },
    "publicMap": {
        "defaultBasemap": "street",
        "showEcosystemLayer": True,
        "showMpaInformation": True,
        "showOrdinanceInformation": True,
        "showConservationOverview": True,
    },
    "effectiveness": {
        "enabledFrequencies": ["Monthly", "Quarterly", "Semi-Annual", "Annual"],
        "showAssessmentDates": True,
        "notifyOnReturnedAssessment": True,
    },
    "notifications": {
        "boundaryRequests": True,
        "ordinanceRequests": True,
        "returnedAssessments": True,
        "approvalEvents": True,
    },
    # Researcher target-discovery catalog (Phase 2C-D). Server-side only: never part of
    # the public settings projection. Listing ordinance identities is an explicit Admin
    # disclosure decision and is OFF by default; MPA listing only re-exposes the public
    # map's own MPAs. Each listing also requires the matching publicMap toggle.
    "researchCatalog": {
        "enabled": True,
        "listMpas": True,
        "listOrdinances": False,
    },
}

PUBLIC_PROJECTION_KEYS = {
    "systemInformation": ["name", "organization", "description", "contactEmail", "contactPhone"],
    "map": ["defaultBasemap", "defaultCenter", "defaultZoom", "coordinateSystem", "areaUnit"],
    "publicMap": [
        "defaultBasemap",
        "showEcosystemLayer",
        "showMpaInformation",
        "showOrdinanceInformation",
        "showConservationOverview",
    ],
}

ALLOWED_FREQUENCIES = {"Monthly", "Quarterly", "Semi-Annual", "Annual"}
ALLOWED_BASEMAPS = {"street", "satellite"}
ALLOWED_COORDINATE_SYSTEMS = {"WGS84", "PRS92", "UTM51N"}


def _merge_dicts(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _merge_dicts(merged[key], value)
        else:
            merged[key] = copy.deepcopy(value)
    return merged


def _ensure_default_settings() -> dict[str, Any]:
    record = SystemSetting.objects.filter(setting_key=SYSTEM_SETTINGS_KEY).first()
    if record is None:
        payload = copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
        SystemSetting.objects.create(
            setting_key=SYSTEM_SETTINGS_KEY,
            setting_value=payload,
            updated_at=timezone.now(),
        )
        return payload
    if not isinstance(record.setting_value, dict):
        payload = copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
        record.setting_value = payload
        record.updated_at = timezone.now()
        record.save(update_fields=["setting_value", "updated_at"])
        return payload
    return _merge_dicts(DEFAULT_SYSTEM_SETTINGS, record.setting_value)


def _serialize_public_settings(settings: dict[str, Any]) -> dict[str, Any]:
    public_payload: dict[str, Any] = {}
    for section, allowed_keys in PUBLIC_PROJECTION_KEYS.items():
        if section not in settings:
            continue
        public_payload[section] = {
            key: copy.deepcopy(settings[section].get(key))
            for key in allowed_keys
            if key in settings[section]
        }
    return public_payload


def _changed_setting_paths(before: Any, after: Any, prefix: str = "") -> list[str]:
    if isinstance(before, dict) and isinstance(after, dict):
        changed: list[str] = []
        for key in sorted(before.keys() | after.keys()):
            path = f"{prefix}.{key}" if prefix else key
            if key not in before or key not in after:
                changed.append(path)
            else:
                changed.extend(_changed_setting_paths(before[key], after[key], path))
        return changed
    return [prefix] if before != after and prefix else []


def _validate_settings_payload(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValidationError("System settings payload must be an object.")

    merged = copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
    for key in ("systemInformation", "map", "publicMap", "effectiveness", "notifications", "researchCatalog"):
        if key in payload:
            if not isinstance(payload[key], dict):
                raise ValidationError(f"{key} must be an object.")
            merged[key] = _merge_dicts(merged.get(key, {}), payload[key])

    if "systemInformation" in payload and "version" in payload["systemInformation"]:
        raise ValidationError("The system version is read-only.")

    system_information = merged["systemInformation"]
    if not isinstance(system_information.get("name"), str):
        raise ValidationError("System name must be a string.")
    if not isinstance(system_information.get("organization"), str):
        raise ValidationError("Organization must be a string.")
    if not isinstance(system_information.get("description"), str):
        raise ValidationError("Description must be a string.")
    if not isinstance(system_information.get("contactEmail"), str):
        raise ValidationError("Contact email must be a string.")
    if not isinstance(system_information.get("contactPhone"), str):
        raise ValidationError("Contact phone must be a string.")

    map_settings = merged["map"]
    if map_settings.get("defaultBasemap") not in ALLOWED_BASEMAPS:
        raise ValidationError("defaultBasemap must be 'street' or 'satellite'.")
    if map_settings.get("coordinateSystem") not in ALLOWED_COORDINATE_SYSTEMS:
        raise ValidationError("coordinateSystem is not supported.")
    default_center = map_settings.get("defaultCenter")
    if not isinstance(default_center, dict):
        raise ValidationError("defaultCenter must be an object.")
    lat = default_center.get("lat")
    lng = default_center.get("lng")
    if not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
        raise ValidationError("defaultCenter must include numeric lat and lng values.")
    if not -90 <= float(lat) <= 90 or not -180 <= float(lng) <= 180:
        raise ValidationError("Latitude and longitude must be valid geographic coordinates.")
    default_zoom = map_settings.get("defaultZoom")
    if not isinstance(default_zoom, int) or not 3 <= default_zoom <= 18:
        raise ValidationError("Default zoom must be an integer between 3 and 18.")
    if map_settings.get("areaUnit") != "hectares":
        raise ValidationError("areaUnit must remain 'hectares'.")

    public_map = merged["publicMap"]
    for key in ["showEcosystemLayer", "showMpaInformation", "showOrdinanceInformation", "showConservationOverview"]:
        if not isinstance(public_map.get(key), bool):
            raise ValidationError(f"{key} must be a boolean.")
    if public_map.get("defaultBasemap") not in ALLOWED_BASEMAPS:
        raise ValidationError("publicMap.defaultBasemap must be 'street' or 'satellite'.")

    effectiveness = merged["effectiveness"]
    frequencies = effectiveness.get("enabledFrequencies", [])
    if not isinstance(frequencies, list) or not frequencies:
        raise ValidationError("enabledFrequencies must be a non-empty list.")
    invalid = [value for value in frequencies if value not in ALLOWED_FREQUENCIES]
    if invalid:
        raise ValidationError("Unsupported effectiveness frequency supplied.")
    if not isinstance(effectiveness.get("showAssessmentDates", True), bool):
        raise ValidationError("showAssessmentDates must be a boolean.")
    if not isinstance(effectiveness.get("notifyOnReturnedAssessment", True), bool):
        raise ValidationError("notifyOnReturnedAssessment must be a boolean.")

    notifications = merged["notifications"]
    for key in ["boundaryRequests", "ordinanceRequests", "returnedAssessments", "approvalEvents"]:
        if not isinstance(notifications.get(key), bool):
            raise ValidationError(f"notifications.{key} must be a boolean.")

    research_catalog = merged["researchCatalog"]
    unknown = set(research_catalog) - set(DEFAULT_SYSTEM_SETTINGS["researchCatalog"])
    if unknown:
        raise ValidationError("researchCatalog contains unsupported settings.")
    for key in ["enabled", "listMpas", "listOrdinances"]:
        if not isinstance(research_catalog.get(key), bool):
            raise ValidationError(f"researchCatalog.{key} must be a boolean.")

    return merged


class SystemSettingsView(APIView):
    permission_classes = [IsAdmin]

    def get(self, request, *args, **kwargs):
        settings = _ensure_default_settings()
        return Response(settings)

    @transaction.atomic
    def patch(self, request, *args, **kwargs):
        payload = _validate_settings_payload(request.data)
        existing_setting = SystemSetting.objects.filter(
            setting_key=SYSTEM_SETTINGS_KEY
        ).first()
        previous_payload = (
            _merge_dicts(DEFAULT_SYSTEM_SETTINGS, existing_setting.setting_value)
            if existing_setting is not None
            and isinstance(existing_setting.setting_value, dict)
            else copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
        )
        # A save that does not mention the research catalog (e.g. a client built before
        # Phase 2C-D) keeps the stored catalog choices instead of resetting them.
        if not isinstance(request.data, dict) or "researchCatalog" not in request.data:
            payload["researchCatalog"] = copy.deepcopy(previous_payload["researchCatalog"])
        changed_settings = _changed_setting_paths(previous_payload, payload)
        system_setting, _ = SystemSetting.objects.get_or_create(
            setting_key=SYSTEM_SETTINGS_KEY,
            defaults={"setting_value": payload, "updated_at": timezone.now()},
        )
        system_setting.setting_value = payload
        system_setting.updated_by = request.user
        system_setting.updated_at = timezone.now()
        system_setting.save(update_fields=["setting_value", "updated_by", "updated_at"])

        AuditLog.objects.create(
            audit_log_id=uuid.uuid4(),
            actor_user=request.user,
            action="system_settings_updated",
            entity_type="system_settings",
            status="success",
            module="System Settings",
            target_label=SYSTEM_SETTINGS_KEY,
            details=(
                "Admin updated system settings: "
                f"{', '.join(changed_settings) if changed_settings else 'no effective setting changes'}."
            ),
            metadata={
                "setting_key": SYSTEM_SETTINGS_KEY,
                "changed_settings": changed_settings,
            },
            created_at=timezone.now(),
        )
        invalidate_public_cache_on_commit(PUBLIC_SYSTEM_SETTINGS_CACHE_KEY)
        invalidate_public_cache_on_commit(PUBLIC_MPA_CACHE_KEY)
        return Response(payload)


def public_assessment_dates_shown() -> bool:
    """effectiveness.showAssessmentDates, read per request (the public MEAT responses are not cached)."""
    effectiveness = _ensure_default_settings().get("effectiveness")
    value = effectiveness.get("showAssessmentDates", True) if isinstance(effectiveness, dict) else True
    return value is not False


def get_public_system_settings():
    return get_or_build_public_payload(
        PUBLIC_SYSTEM_SETTINGS_CACHE_KEY,
        lambda: _serialize_public_settings(_ensure_default_settings()),
        timeout=django_settings.PUBLIC_SYSTEM_SETTINGS_CACHE_SECONDS,
    )


class PublicSystemSettingsView(APIView):
    permission_classes = []

    def get(self, request, *args, **kwargs):
        return Response(get_public_system_settings())
