"""Custom activity icons: management and the rules for referencing them from ordinance rules.

Locking (always in this order, so management, rule writers and proposals cannot deadlock with each other):

1. the records a command already locks (users, approval request, ordinance, rules);
2. icon rows, in identifier order: ``FOR SHARE`` to reference them, ``FOR UPDATE`` to manage them.

Management locks nothing after the icon, it only reads. A reference therefore either commits first (and management sees it) or waits
(and sees the managed state). The foreign key of migration 019 is the backstop.
"""

import re
import unicodedata
import uuid

from django.db import IntegrityError, connection, transaction
from django.db.models import TextField
from django.db.models.functions import Cast
from django.utils import timezone

from apps.domain.models import ActivityIcon, ApprovalRequest, AuditLog, OrdinanceRule
from apps.domain.services.errors import ValidationResult
from apps.domain.services.icon_images import InvalidIconImage, normalize_icon_image

MAX_CUSTOM_ICONS = 200
ICON_CATEGORIES = ("allowed", "prohibited")
CUSTOM_PREFIX = "custom:"
_CUSTOM_KEY = re.compile(r"custom:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})")
_CATEGORY_BY_RULE_TYPE = {"permitted": "allowed", "prohibited": "prohibited"}
_LIBRARY_LOCK = 7190190019  # the same key as trigger activity_icons_capacity (migration 019)


class ActivityIconConflict(Exception):
    def __init__(self, code, message, **details):
        self.code, self.details = code, details
        super().__init__(message)


class ActivityIconMissing(Exception):
    pass


# --- Keys -------------------------------------------------------------------------


def custom_icon_key(icon_id):
    return f"{CUSTOM_PREFIX}{icon_id}"


def is_custom_key(value):
    return isinstance(value, str) and value.strip().lower().startswith(CUSTOM_PREFIX)


def custom_icon_id(value):
    """The icon a key refers to; None for bundled, legacy, empty or malformed keys."""
    match = _CUSTOM_KEY.fullmatch(value.strip()) if isinstance(value, str) else None
    return uuid.UUID(match.group(1)) if match else None


# --- References -------------------------------------------------------------------


def _lock_shared(icon_ids):
    ordered = sorted(set(icon_ids), key=str)
    if not ordered:
        return {}
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT activity_icon_id, category, is_active FROM activity_icons "
            "WHERE activity_icon_id = ANY(%s) ORDER BY activity_icon_id FOR SHARE",
            [ordered],
        )
        return {row[0]: (row[1], row[2]) for row in cursor.fetchall()}


def validate_rule_icons(assignments):
    """Check the icon of every rule about to be written. Call inside the writing transaction, before writing.

    ``assignments``: ``(rule_type, icon_key, is_new)``. ``is_new`` is False when the rule keeps the icon it already has; then only the
    category is checked (for a rule-type change), so archived icons stay usable on existing rules. Bundled and legacy keys are never
    restricted.
    """
    custom = [(rule_type, key, new) for rule_type, key, new in assignments if is_custom_key(key)]
    if not custom:
        return
    result = ValidationResult()
    icons = _lock_shared(icon_id for icon_id in (custom_icon_id(key) for _, key, _ in custom) if icon_id)
    for rule_type, key, is_new in custom:
        icon = icons.get(custom_icon_id(key))
        if icon is None:
            result.add_error("rule_icon_invalid", "The selected icon does not exist. Choose another icon.", field="icon_key")
            continue
        category, is_active = icon
        if _CATEGORY_BY_RULE_TYPE.get(rule_type) != category:
            result.add_error(
                "rule_icon_category_mismatch",
                "Allowed icons can be used only for permitted activities and Prohibited icons only for prohibited activities.",
                field="icon_key",
            )
        if is_new and not is_active:
            result.add_error(
                "rule_icon_archived",
                "The selected icon is archived. Choose another icon, or ask an Admin to restore it.",
                field="icon_key",
            )
    result.raise_if_invalid()


def validate_rule_icon_change(rule, *, rule_type, icon_key):
    """For an existing rule: ``icon_key`` and ``rule_type`` are the values it will have."""
    new_key = (icon_key or "").strip() or None
    same_icon = new_key == ((rule.icon_key or "").strip() or None)
    if same_icon and rule_type == rule.rule_type:
        return  # an unrelated edit never revalidates the existing reference
    validate_rule_icons([(rule_type, new_key, not same_icon)])


def _payload_icon_ids(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "icon_key":
                icon_id = custom_icon_id(item)
                if icon_id:
                    yield icon_id
            else:
                yield from _payload_icon_ids(item)
    elif isinstance(value, list):
        for item in value:
            yield from _payload_icon_ids(item)


def lock_proposal_icons(payload):
    """Hold the icons a proposal refers to until it is stored.

    The submission dry run validates them, but inside a savepoint that is rolled back, and PostgreSQL releases the row locks taken in
    it. Without this lock an icon could be deleted between that check and the insert of the pending request.
    """
    _lock_shared(_payload_icon_ids(payload))


def _pending_proposal_count(icon_id):
    return (
        ApprovalRequest.objects.filter(status="pending")
        .annotate(payload_text=Cast("proposed_payload", TextField()))
        .filter(payload_text__contains=custom_icon_key(icon_id))
        .count()
    )


def icon_usage(icon_id):
    return {
        "rules": OrdinanceRule.objects.filter(icon_key=custom_icon_key(icon_id)).count(),
        "pending_proposals": _pending_proposal_count(icon_id),
    }


# --- Management (Admin) -------------------------------------------------------------


def _clean_name(value):
    name = " ".join(unicodedata.normalize("NFC", value).split()) if isinstance(value, str) else ""
    if not name or len(name) > 80 or any(unicodedata.category(char) in {"Cc", "Cf", "Cs", "Co", "Cn"} for char in name):
        raise ActivityIconConflict("icon_name_invalid", "Enter an icon name of 1 to 80 characters.")
    return name


def _clean_category(value):
    if value not in ICON_CATEGORIES:
        raise ActivityIconConflict("icon_category_invalid", "Select Allowed or Prohibited.")
    return value


def _lock_library():
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [_LIBRARY_LOCK])


def _locked_icon(icon_id):
    icon = ActivityIcon.objects.defer("image").select_for_update(of=("self",)).filter(pk=icon_id).first()
    if icon is None:
        raise ActivityIconMissing
    return icon


def _refuse_duplicate_name(category, name, *, exclude=None):
    others = ActivityIcon.objects.filter(category=category).exclude(pk=exclude).values_list("name", flat=True)
    if any(other.lower() == name.lower() for other in others):
        raise ActivityIconConflict("icon_name_duplicate", "An icon with this name already exists in this category.")


def _refuse_duplicate_image(category, sha256, *, exclude=None):
    if ActivityIcon.objects.filter(category=category, image_sha256=sha256).exclude(pk=exclude).exists():
        raise ActivityIconConflict("icon_image_duplicate", "This image is already in the library for this category.")


def _refuse_if_used(icon, code, message):
    usage = icon_usage(icon.pk)
    if any(usage.values()):
        raise ActivityIconConflict(code, message, **usage)


def _audit(*, actor, icon, action, metadata):
    AuditLog.objects.create(
        audit_log_id=uuid.uuid4(),
        actor_user=actor,
        action=action,
        entity_type="activity_icon",
        entity_id=icon.pk,
        status="Success",
        module="Ordinance System",
        target_label=f"Activity icon {icon.name}",
        details=f"{action.replace('_', ' ').capitalize()}: {icon.name}.",
        metadata={"icon_key": custom_icon_key(icon.pk), "category": icon.category, **metadata},
        created_at=timezone.now(),
    )


def _integrity_conflict(exc):
    return ActivityIconConflict("icon_conflict", "The icon library changed or the icon is in use. Reload and try again.")


def create_icon(*, actor, name, category, image):
    name, category = _clean_name(name), _clean_category(category)
    try:
        normalized = normalize_icon_image(image)  # before any lock: decoding must not hold the library
    except InvalidIconImage as exc:
        raise ActivityIconConflict(
            "icon_image_invalid", "The image could not be accepted. Use a still PNG image of at most 256 x 256 pixels and 300 KB."
        ) from exc
    try:
        with transaction.atomic():
            _lock_library()
            if ActivityIcon.objects.count() >= MAX_CUSTOM_ICONS:
                raise ActivityIconConflict("icon_limit_reached", f"The library can hold at most {MAX_CUSTOM_ICONS} custom icons.")
            _refuse_duplicate_name(category, name)
            _refuse_duplicate_image(category, normalized.sha256)
            now = timezone.now()
            icon = ActivityIcon.objects.create(
                activity_icon_id=uuid.uuid4(), name=name, category=category, image=normalized.data, image_sha256=normalized.sha256,
                width=normalized.width, height=normalized.height, is_active=True, created_by=actor, created_at=now, updated_at=now,
            )
            _audit(actor=actor, icon=icon, action="activity_icon_created",
                   metadata={"image_sha256": normalized.sha256, "width": normalized.width, "height": normalized.height})
            return icon
    except IntegrityError as exc:
        raise _integrity_conflict(exc) from exc


def update_icon(*, actor, icon_id, name=None, category=None):
    """Rename, or change the category of an icon nothing refers to. The image never changes."""
    try:
        with transaction.atomic():
            _lock_library()
            icon = _locked_icon(icon_id)
            before = {"name": icon.name, "category": icon.category}
            new_name = icon.name if name is None else _clean_name(name)
            new_category = icon.category if category is None else _clean_category(category)
            changed = {}
            if new_name != icon.name:
                changed["name"] = {"from": before["name"], "to": new_name}
            if new_category != icon.category:
                _refuse_if_used(icon, "icon_category_in_use", "The category cannot change while a rule or a pending proposal uses this icon.")
                _refuse_duplicate_image(new_category, icon.image_sha256, exclude=icon.pk)
                changed["category"] = {"from": before["category"], "to": new_category}
            if not changed:
                return icon
            _refuse_duplicate_name(new_category, new_name, exclude=icon.pk)
            icon.name, icon.category = new_name, new_category
            icon.save(update_fields=["name", "category"])
            icon.refresh_from_db(fields=["updated_at"])
            _audit(actor=actor, icon=icon, action="activity_icon_updated", metadata={"changes": changed})
            return icon
    except IntegrityError as exc:
        raise _integrity_conflict(exc) from exc


def set_icon_active(*, actor, icon_id, is_active):
    """Archive (existing rules keep showing it, new rules cannot use it) or restore. Repeating it changes nothing."""
    with transaction.atomic():
        icon = _locked_icon(icon_id)
        if icon.is_active != is_active:
            icon.is_active = is_active
            icon.save(update_fields=["is_active"])
            icon.refresh_from_db(fields=["updated_at"])
            _audit(actor=actor, icon=icon, action="activity_icon_restored" if is_active else "activity_icon_archived",
                   metadata=icon_usage(icon.pk))
        return icon


def delete_icon(*, actor, icon_id):
    try:
        with transaction.atomic():
            icon = _locked_icon(icon_id)
            _refuse_if_used(icon, "icon_in_use", "This icon is used by a rule or a pending proposal. Archive it instead.")
            _audit(actor=actor, icon=icon, action="activity_icon_deleted", metadata={"image_sha256": icon.image_sha256})
            ActivityIcon.objects.filter(pk=icon.pk).delete()
    except IntegrityError as exc:
        raise _integrity_conflict(exc) from exc
