from django.http import Http404
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.selectors.notifications import (
    count_unread_notifications,
    list_notifications,
)
from apps.domain.services.notifications import (
    mark_all_notifications_read,
    mark_notification_read,
)
from apps.identity.permissions import IsAdminOrStaff

from .notification_serializers import NotificationReadSerializer


class NotificationListView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get(self, request):
        notifications = list_notifications(recipient_user_id=request.user.user_id)
        unread_count = count_unread_notifications(
            recipient_user_id=request.user.user_id
        )
        return Response(
            {
                "results": NotificationReadSerializer(
                    notifications, many=True
                ).data,
                "unreadCount": unread_count,
            }
        )


class NotificationUnreadCountView(APIView):
    permission_classes = [IsAdminOrStaff]

    def get(self, request):
        return Response(
            {
                "unreadCount": count_unread_notifications(
                    recipient_user_id=request.user.user_id
                )
            }
        )


class NotificationReadView(APIView):
    permission_classes = [IsAdminOrStaff]

    def post(self, request, notification_id):
        notification = mark_notification_read(
            notification_id=notification_id,
            recipient_user_id=request.user.user_id,
        )
        if notification is None:
            raise Http404
        return Response(
            {
                "notification": NotificationReadSerializer(notification).data,
                "unreadCount": count_unread_notifications(
                    recipient_user_id=request.user.user_id
                ),
            }
        )


class NotificationReadAllView(APIView):
    permission_classes = [IsAdminOrStaff]

    def post(self, request):
        mark_all_notifications_read(recipient_user_id=request.user.user_id)
        return Response(
            {
                "unreadCount": count_unread_notifications(
                    recipient_user_id=request.user.user_id
                )
            }
        )
