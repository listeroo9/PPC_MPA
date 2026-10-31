import uuid

from django.db import transaction
from django.db.models.functions import Coalesce
from django.utils import timezone

from apps.domain.models import Notification, User


def create_notification(
    *,
    recipient_user_id,
    notification_type,
    title,
    message,
    deduplication_key,
    request_id=None,
    mpa_id=None,
    ordinance_id=None,
    spatial_component_id=None,
    boundary_version_id=None,
    rejection_reason=None,
    created_at=None,
):
    now = created_at or timezone.now()
    notification, _ = Notification.objects.get_or_create(
        deduplication_key=deduplication_key,
        defaults={
            "notification_id": uuid.uuid4(),
            "recipient_user_id": recipient_user_id,
            "request_id": request_id,
            "mpa_id": mpa_id,
            "ordinance_id": ordinance_id,
            "spatial_component_id": spatial_component_id,
            "boundary_version_id": boundary_version_id,
            "notification_type": notification_type,
            "title": title,
            "message": message,
            "rejection_reason": rejection_reason,
            "is_read": False,
            "created_at": now,
        },
    )
    return notification


def notify_active_admins(
    *,
    event_key,
    entity_id,
    title,
    message,
    mpa_id=None,
    request_id=None,
    spatial_component_id=None,
    boundary_version_id=None,
    created_at=None,
):
    created_at = created_at or timezone.now()
    admin_ids = User.objects.filter(
        status="active", role__role_code="admin"
    ).values_list("user_id", flat=True)
    return [
        create_notification(
            recipient_user_id=admin_id,
            notification_type=event_key,
            title=title,
            message=message,
            deduplication_key=f"{event_key}:{entity_id}:{admin_id}:{created_at.isoformat()}",
            request_id=request_id,
            mpa_id=mpa_id,
            spatial_component_id=spatial_component_id,
            boundary_version_id=boundary_version_id,
            created_at=created_at,
        )
        for admin_id in admin_ids
    ]


@transaction.atomic
def mark_notification_read(*, notification_id, recipient_user_id):
    now = timezone.now()
    updated = Notification.objects.filter(
        notification_id=notification_id,
        recipient_user_id=recipient_user_id,
        is_read=False,
    ).update(is_read=True, read_at=now)
    if updated:
        return Notification.objects.get(notification_id=notification_id)
    return Notification.objects.filter(
        notification_id=notification_id,
        recipient_user_id=recipient_user_id,
        is_read=True,
    ).first()


@transaction.atomic
def mark_all_notifications_read(*, recipient_user_id):
    now = timezone.now()
    return Notification.objects.filter(
        recipient_user_id=recipient_user_id,
        is_read=False,
    ).update(is_read=True, read_at=Coalesce("read_at", now))
