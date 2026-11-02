from django.db.models import Q
from django.http import Http404
from rest_framework import serializers
from rest_framework.generics import GenericAPIView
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
from .pagination import OperationalPageNumberPagination


class NotificationListFilters(serializers.Serializer):
    category = serializers.ChoiceField(
        required=False,
        choices=(
            ("all", "All"),
            ("unread", "Unread"),
            ("mpa", "MPA"),
            ("ordinance", "Ordinance"),
            ("meat", "MEAT"),
            ("incident", "Incident"),
        ),
    )


class NotificationListView(GenericAPIView):
    permission_classes = [IsAdminOrStaff]
    pagination_class = OperationalPageNumberPagination

    def get(self, request):
        filter_params = request.query_params.copy()
        filter_params.pop("page", None)
        filter_params.pop("page_size", None)
        filters = NotificationListFilters(data=filter_params)
        filters.is_valid(raise_exception=True)
        category = filters.validated_data.get("category", "all")
        notifications = list_notifications(recipient_user_id=request.user.user_id)
        if category == "unread":
            notifications = notifications.filter(is_read=False)
        elif category == "mpa":
            notifications = notifications.filter(
                notification_type__startswith="approval_",
                mpa__isnull=False,
            )
        elif category == "ordinance":
            notifications = notifications.filter(
                Q(notification_type__icontains="ordinance")
                | Q(ordinance__isnull=False)
            )
        elif category == "meat":
            notifications = notifications.filter(
                notification_type__startswith="meat_assessment_"
            )
        elif category == "incident":
            notifications = notifications.filter(
                notification_type__startswith="field_incident_"
            )
        unread_count = count_unread_notifications(
            recipient_user_id=request.user.user_id
        )
        page = self.paginate_queryset(notifications)
        response = self.get_paginated_response(
            NotificationReadSerializer(page, many=True).data
        )
        response.data["unreadCount"] = unread_count
        return response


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
