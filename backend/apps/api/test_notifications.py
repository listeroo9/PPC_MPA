import os
import unittest
import uuid
from datetime import date
from unittest.mock import patch

from django.db import connection, transaction
from django.test import SimpleTestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    EffectivenessAssessment,
    FieldIncident,
    Mpa,
    Notification,
    Role,
    User,
)
from apps.domain.services.incidents import (
    change_field_incident_status,
    review_field_incident,
    submit_field_incident,
)
from apps.domain.services.meat import (
    review_meat_assessment,
    return_meat_assessment,
    submit_meat_assessment,
)
from apps.domain.services.notifications import notify_active_admins


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class NotificationApiTests(unittest.TestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.admin_role = Role.objects.get(role_code="admin")
        self.staff_role = Role.objects.get(role_code="staff")
        self.admin_id, self.inactive_admin_id, self.staff_id, self.other_staff_id = [
            uuid.uuid4() for _ in range(4)
        ]
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users "
                "(user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'Notification Admin', 'active'), "
                "(%s, %s, %s, 'Inactive Notification Admin', 'inactive'), "
                "(%s, %s, %s, 'Notification Staff', 'active'), "
                "(%s, %s, %s, 'Other Notification Staff', 'active')",
                [
                    self.admin_id,
                    self.admin_role.role_id,
                    f"{self.admin_id}@example.invalid",
                    self.inactive_admin_id,
                    self.admin_role.role_id,
                    f"{self.inactive_admin_id}@example.invalid",
                    self.staff_id,
                    self.staff_role.role_id,
                    f"{self.staff_id}@example.invalid",
                    self.other_staff_id,
                    self.staff_role.role_id,
                    f"{self.other_staff_id}@example.invalid",
                ],
            )
        self.admin = User.objects.get(pk=self.admin_id)
        self.staff = User.objects.get(pk=self.staff_id)
        self.active_admin_ids = set(
            User.objects.filter(status="active", role__role_code="admin").values_list(
                "user_id", flat=True
            )
        )

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def test_admin_broadcast_excludes_inactive_admins_and_deduplicates(self):
        event_time = timezone.now()
        first = notify_active_admins(
            event_key="approval_submitted",
            entity_id=uuid.uuid4(),
            title="Approval request submitted",
            message="A request is ready for review.",
            created_at=event_time,
        )

        self.assertEqual(
            {notification.recipient_user_id for notification in first},
            self.active_admin_ids,
        )
        self.assertNotIn(self.inactive_admin_id, {
            notification.recipient_user_id for notification in first
        })
        entity_id = first[0].deduplication_key.split(":")[1]
        repeated = notify_active_admins(
            event_key="approval_submitted",
            entity_id=entity_id,
            title="Approval request submitted",
            message="A request is ready for review.",
            created_at=event_time,
        )
        self.assertEqual(
            {item.notification_id for item in repeated},
            {item.notification_id for item in first},
        )
        self.assertEqual(
            Notification.objects.filter(
                deduplication_key__startswith=f"approval_submitted:{entity_id}:"
            ).count(),
            len(self.active_admin_ids),
        )

    def test_api_isolates_recipients_and_read_operations_are_idempotent(self):
        notification = Notification.objects.create(
            notification_id=uuid.uuid4(),
            recipient_user=self.staff,
            notification_type="field_incident_approved",
            title="Field incident approved",
            message="Your report was approved.",
            is_read=False,
            created_at=timezone.now(),
            deduplication_key=f"field_incident_approved:{uuid.uuid4()}:{self.staff_id}:event",
        )
        other_notification = Notification.objects.create(
            notification_id=uuid.uuid4(),
            recipient_user_id=self.other_staff_id,
            notification_type="field_incident_approved",
            title="Other report approved",
            message="Another report was approved.",
            is_read=False,
            created_at=timezone.now(),
            deduplication_key=f"field_incident_approved:{uuid.uuid4()}:{self.other_staff_id}:event",
        )
        unread_notification = Notification.objects.create(
            notification_id=uuid.uuid4(),
            recipient_user=self.staff,
            notification_type="meat_assessment_returned",
            title="MEAT assessment returned",
            message="Please revise your assessment.",
            is_read=False,
            created_at=timezone.now(),
            deduplication_key=f"meat_assessment_returned:{uuid.uuid4()}:{self.staff_id}:event",
        )
        client = APIClient()
        client.force_authenticate(self.staff)

        listed = client.get("/api/v1/notifications/")
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(listed.data["unreadCount"], 2)
        self.assertEqual(
            {item["id"] for item in listed.data["results"]},
            {str(notification.pk), str(unread_notification.pk)},
        )
        incident_row = next(
            item
            for item in listed.data["results"]
            if item["id"] == str(notification.pk)
        )
        self.assertEqual(
            incident_row["entityId"],
            notification.deduplication_key.split(":")[1],
        )

        cross_user_read = client.post(
            f"/api/v1/notifications/{other_notification.pk}/read/"
        )
        self.assertEqual(cross_user_read.status_code, 404)

        first_read = client.post(f"/api/v1/notifications/{notification.pk}/read/")
        self.assertEqual(first_read.status_code, 200)
        self.assertTrue(first_read.data["notification"]["read"])
        self.assertEqual(first_read.data["unreadCount"], 1)
        read_at = first_read.data["notification"]["readAt"]

        repeated_read = client.post(f"/api/v1/notifications/{notification.pk}/read/")
        self.assertEqual(repeated_read.status_code, 200)
        self.assertEqual(repeated_read.data["notification"]["readAt"], read_at)

        self.assertEqual(
            client.get("/api/v1/notifications/unread-count/").data["unreadCount"],
            1,
        )
        read_all = client.post("/api/v1/notifications/read-all/")
        self.assertEqual(read_all.status_code, 200)
        self.assertEqual(read_all.data["unreadCount"], 0)
        self.assertFalse(Notification.objects.get(pk=other_notification.pk).is_read)

    def test_notifications_require_active_admin_or_staff(self):
        client = APIClient()
        client.force_authenticate(User.objects.get(pk=self.inactive_admin_id))
        self.assertEqual(client.get("/api/v1/notifications/").status_code, 403)

    def test_meat_and_incident_workflows_create_persistent_targeted_notifications(self):
        now = timezone.now()
        mpa = Mpa.objects.create(
            mpa_id=uuid.uuid4(),
            name=f"Notification MPA {uuid.uuid4()}",
            mpa_type="marine sanctuary",
            status="active",
            date_established=date(2020, 1, 1),
            created_at=now,
            updated_at=now,
        )
        assessment = EffectivenessAssessment.objects.create(
            assessment_id=uuid.uuid4(),
            mpa=mpa,
            assessment_date=date.today(),
            submitted_by=self.staff,
            status="draft",
            evaluator_name="Staff evaluator",
            created_at=now,
            updated_at=now,
        )
        with patch("apps.domain.services.meat._validate_submission"):
            submit_meat_assessment(assessment_id=assessment.pk, actor=self.staff)
        self.assertSetEqual(
            set(
                Notification.objects.filter(
                    notification_type="meat_assessment_submitted",
                    deduplication_key__contains=str(assessment.pk),
                ).values_list("recipient_user_id", flat=True)
            ),
            self.active_admin_ids,
        )
        return_meat_assessment(
            assessment_id=assessment.pk,
            actor=self.admin,
            reason="Please clarify the supporting evidence.",
        )
        self.assertTrue(
            Notification.objects.filter(
                recipient_user_id=self.staff_id,
                notification_type="meat_assessment_returned",
                rejection_reason="Please clarify the supporting evidence.",
            ).exists()
        )

        reviewed_assessment = EffectivenessAssessment.objects.create(
            assessment_id=uuid.uuid4(),
            mpa=mpa,
            assessment_date=date.today(),
            submitted_by=self.staff,
            status="submitted",
            evaluator_name="Staff evaluator",
            created_at=now,
            updated_at=now,
        )
        with patch("apps.domain.services.meat._validate_submission"):
            review_meat_assessment(
                assessment_id=reviewed_assessment.pk,
                actor=self.admin,
            )
        self.assertTrue(
            Notification.objects.filter(
                recipient_user_id=self.staff_id,
                notification_type="meat_assessment_reviewed",
            ).exists()
        )

        approved_incident = self._create_incident(mpa, "draft")
        with patch("apps.domain.services.incidents._validate_submission"):
            submit_field_incident(
                incident_id=approved_incident.pk,
                actor=self.staff,
            )
        review_field_incident(
            incident_id=approved_incident.pk,
            actor=self.admin,
            approve=True,
        )
        self.assertTrue(
            Notification.objects.filter(
                recipient_user_id=self.staff_id,
                notification_type="field_incident_approved",
            ).exists()
        )
        change_field_incident_status(
            incident_id=approved_incident.pk,
            actor=self.admin,
            new_status="Investigating",
        )
        change_field_incident_status(
            incident_id=approved_incident.pk,
            actor=self.staff,
            new_status="Resolved",
        )
        self.assertEqual(
            Notification.objects.filter(
                recipient_user_id=self.staff_id,
                notification_type="field_incident_status_changed",
            ).count(),
            1,
        )

        returned_incident = self._create_incident(mpa, "draft")
        with patch("apps.domain.services.incidents._validate_submission"):
            submit_field_incident(
                incident_id=returned_incident.pk,
                actor=self.staff,
            )
        review_field_incident(
            incident_id=returned_incident.pk,
            actor=self.admin,
            approve=False,
            feedback="Add the time of observation.",
        )
        self.assertTrue(
            Notification.objects.filter(
                recipient_user_id=self.staff_id,
                notification_type="field_incident_returned",
                rejection_reason="Add the time of observation.",
            ).exists()
        )

    def _create_incident(self, mpa, review_status):
        now = timezone.now()
        return FieldIncident.objects.create(
            incident_id=uuid.uuid4(),
            mpa=mpa,
            reported_by=self.staff,
            status="Open",
            review_status=review_status,
            reported_at=now,
            created_at=now,
            updated_at=now,
        )


class NotificationApiContractTests(SimpleTestCase):
    def test_notification_routes_are_scoped_under_v1_api(self):
        from django.urls import resolve

        self.assertEqual(
            resolve("/api/v1/notifications/").url_name,
            "notification-list",
        )
