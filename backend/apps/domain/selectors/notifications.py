from apps.domain.models import Notification


def list_notifications(*, recipient_user_id):
    return (
        Notification.objects.filter(recipient_user_id=recipient_user_id)
        .select_related("request", "mpa", "ordinance", "spatial_component", "boundary_version")
        .order_by("-created_at", "-notification_id")
    )


def count_unread_notifications(*, recipient_user_id):
    return Notification.objects.filter(
        recipient_user_id=recipient_user_id,
        is_read=False,
    ).count()
