import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from django.test import SimpleTestCase
from rest_framework.test import APIRequestFactory, force_authenticate

from apps.api.audit_views import AuditLogListView, AuditLogListFilters
from apps.api.incident_views import (
    FieldIncidentListCreateView,
    IncidentListFilters,
    PublicFieldIncidentListView,
    _public_incident_summaries,
)
from apps.api.meat_views import (
    MeatAssessmentListCreateView,
    MeatItemListView,
    PublicLatestMeatAssessmentListView,
)
from apps.api.notification_views import NotificationListView
from apps.core.pagination import OperationalPageNumberPagination
from apps.identity.account_views import ManagedUserListCreateView, ManagedUserListFilters
from apps.domain.selectors.meat import latest_reviewed_meat_assessments
from django.conf import settings


class PaginatedEndpointConfigurationTests(SimpleTestCase):
    def test_growing_authenticated_lists_share_the_bounded_paginator(self):
        for view in (
            FieldIncidentListCreateView,
            MeatAssessmentListCreateView,
            NotificationListView,
            ManagedUserListCreateView,
            AuditLogListView,
        ):
            with self.subTest(view=view.__name__):
                self.assertIs(
                    view.pagination_class,
                    OperationalPageNumberPagination,
                )

    def test_fixed_catalog_and_public_projection_contracts_remain_unpaginated(self):
        for view in (
            MeatItemListView,
            PublicFieldIncidentListView,
            PublicLatestMeatAssessmentListView,
        ):
            with self.subTest(view=view.__name__):
                self.assertIsNone(getattr(view, "pagination_class", None))

    def test_incident_user_and_audit_search_filters_are_length_bounded(self):
        long_search = "x" * 201
        for serializer_class, payload in (
            (IncidentListFilters, {"search": long_search}),
            (ManagedUserListFilters, {"search": long_search}),
            (AuditLogListFilters, {"search": long_search}),
        ):
            with self.subTest(serializer=serializer_class.__name__):
                serializer = serializer_class(data=payload)
                self.assertFalse(serializer.is_valid())

    def test_audit_date_range_must_be_ordered(self):
        serializer = AuditLogListFilters(
            data={"date_from": "2026-02-01", "date_to": "2026-01-31"}
        )
        self.assertFalse(serializer.is_valid())
        self.assertIn("date_to", serializer.errors)

    def test_notification_unread_total_is_not_limited_to_the_current_page(self):
        request = APIRequestFactory().get("/api/v1/notifications/")
        user = SimpleNamespace(
            user_id=uuid.uuid4(),
            role_code="admin",
            is_authenticated=True,
            status="active",
            must_change_password=False,
        )
        force_authenticate(request, user=user)
        with (
            patch("apps.api.notification_views.list_notifications", return_value=[]),
            patch(
                "apps.api.notification_views.count_unread_notifications",
                return_value=37,
            ) as count_unread,
            patch.object(NotificationListView, "throttle_classes", []),
        ):
            response = NotificationListView.as_view()(request)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 0)
        self.assertEqual(response.data["results"], [])
        self.assertEqual(response.data["unreadCount"], 37)
        count_unread.assert_called_once_with(recipient_user_id=user.user_id)

    def test_public_incident_payload_is_bounded_per_mpa_with_exact_counts(self):
        source = MagicMock()
        count_query = MagicMock()
        count_query.annotate.return_value = count_query
        count_query.__iter__.return_value = iter(
            [
                {
                    "mpa_id": uuid.uuid4(),
                    "mpa__name": "Public MPA",
                    "total_count": 135,
                    "active_count": 4,
                    "resolved_count": 131,
                }
            ]
        )
        source.order_by.return_value = source
        source.values.return_value = count_query
        ranked = MagicMock()
        recent = MagicMock()
        ranked.filter.return_value = recent
        recent.order_by.return_value = recent
        recent.__iter__.return_value = iter([])
        source.annotate.return_value = ranked

        with (
            patch(
                "apps.api.incident_views.incident_selectors.list_public_field_incidents",
                return_value=source,
            ),
            patch(
                "apps.api.incident_views.PublicIncidentReadSerializer",
                return_value=SimpleNamespace(data=[]),
            ),
        ):
            summaries = _public_incident_summaries()

        self.assertEqual(len(summaries), 1)
        self.assertEqual(summaries[0]["total_approved_count"], 135)
        self.assertEqual(summaries[0]["active_count"], 4)
        self.assertEqual(summaries[0]["resolved_count"], 131)
        self.assertEqual(summaries[0]["incidents"], [])
        ranked.filter.assert_called_once_with(
            public_rank__lte=settings.MAX_PUBLIC_INCIDENTS_PER_MPA
        )

    def test_public_meat_list_selects_only_latest_reviewed_assessment_per_mpa(self):
        queryset = latest_reviewed_meat_assessments()
        self.assertEqual(queryset.query.distinct_fields, ("mpa_id",))
