import os
import unittest
import uuid
from datetime import date

from django.db import connection, transaction
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.domain.models import (
    AuditLog,
    Mpa,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceDate,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
    OrdinanceSection,
    Role,
    SourceDocument,
    User,
)
from apps.domain.services.mpas import create_mpa
from apps.domain.services.ordinance_commands import create_ordinance
from apps.domain.services.spatial_components import create_spatial_component
from apps.identity.passwords import hash_password


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class OrdinanceDeletionIntegrationTests(TestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        self.admin_id = uuid.uuid4()
        self.other_admin_id = uuid.uuid4()
        self.staff_id = uuid.uuid4()
        admin_role = Role.objects.get(role_code="admin")
        staff_role = Role.objects.get(role_code="staff")
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users "
                "(user_id, role_id, email, display_name, password_hash, status) "
                "VALUES (%s, %s, %s, %s, %s, 'active'), "
                "(%s, %s, %s, %s, %s, 'active'), "
                "(%s, %s, %s, %s, %s, 'active')",
                [
                    self.admin_id,
                    admin_role.role_id,
                    f"{self.admin_id}@example.invalid",
                    "Delete Admin",
                    hash_password("admin-current-password"),
                    self.other_admin_id,
                    admin_role.role_id,
                    f"{self.other_admin_id}@example.invalid",
                    "Other Admin",
                    hash_password("other-admin-password"),
                    self.staff_id,
                    staff_role.role_id,
                    f"{self.staff_id}@example.invalid",
                    "Delete Staff",
                    hash_password("staff-password"),
                ],
            )
        self.admin = User.objects.get(pk=self.admin_id)
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)

    def create_ordinance(self, number, *, title=None, body="Test Council"):
        return create_ordinance(
            actor=self.admin,
            metadata={
                "ordinance_number": number,
                "title": title or f"Test Ordinance {number}",
                "issuing_body": body,
            },
        )

    def delete(
        self,
        ordinance,
        password="admin-current-password",
        reason="test",
        merge_into_ordinance_id=None,
    ):
        payload = {"current_password": password, "reason": reason}
        if merge_into_ordinance_id is not None:
            payload["merge_into_ordinance_id"] = str(merge_into_ordinance_id)
        return self.client.delete(
            f"/api/v1/ordinances/{ordinance.ordinance_id}/delete/",
            payload,
            format="json",
        )

    def test_password_is_authenticated_admins_current_password(self):
        ordinance = self.create_ordinance("DELETE-PASSWORD-1")
        wrong = self.delete(ordinance, password="other-admin-password")
        self.assertEqual(wrong.status_code, 403)
        self.assertTrue(Ordinance.objects.filter(pk=ordinance.pk).exists())

        rejected = self.delete(ordinance, password="wrong-password")
        self.assertEqual(rejected.status_code, 403)
        self.assertTrue(Ordinance.objects.filter(pk=ordinance.pk).exists())

        accepted = self.delete(ordinance)
        self.assertEqual(accepted.status_code, 204, accepted.data)
        self.assertFalse(Ordinance.objects.filter(pk=ordinance.pk).exists())
        audit = AuditLog.objects.get(
            entity_type="ordinance",
            entity_id=ordinance.pk,
            action="ordinance_deleted",
        )
        self.assertIsNone(audit.ordinance_id)
        self.assertEqual(audit.actor_user_id, self.admin_id)
        self.assertEqual(audit.metadata["reason"], "test")
        self.assertNotIn("current_password", audit.metadata)
        self.assertNotIn("admin-current-password", str(audit.metadata))

    def test_staff_and_public_users_cannot_delete(self):
        ordinance = self.create_ordinance("DELETE-ROLE-1")
        staff = User.objects.get(pk=self.staff_id)
        staff_client = APIClient()
        staff_client.force_authenticate(user=staff)
        staff_response = staff_client.delete(
            f"/api/v1/ordinances/{ordinance.pk}/delete/",
            {"current_password": "staff-password", "reason": "test"},
            format="json",
        )
        self.assertEqual(staff_response.status_code, 403)
        self.assertTrue(Ordinance.objects.filter(pk=ordinance.pk).exists())

        public_response = APIClient().delete(
            f"/api/v1/ordinances/{ordinance.pk}/delete/",
            {"current_password": "admin-current-password", "reason": "test"},
            format="json",
        )
        self.assertEqual(public_response.status_code, 401)

    def test_safe_test_aggregate_cleanup_is_atomic_and_preserves_canonical_mpa_link(self):
        mpa = create_mpa(
            actor=self.admin,
            name="Canonical MPA",
            mpa_type="marine sanctuary",
        )
        canonical = create_ordinance(
            actor=self.admin,
            metadata={
                "ordinance_number": "CANONICAL-1",
                "title": "Canonical Instrument",
                "issuing_body": "Test Council",
            },
        )
        erroneous = create_ordinance(
            actor=self.admin,
            metadata={
                "ordinance_number": "CANONICAL-1",
                "title": "Accidental duplicate registration",
                "issuing_body": "Different encoded body",
            },
            mpa_associations=[{
                "mpa_id": mpa.mpa_id,
                "relationship_scope": "primary",
                "is_primary": True,
            }],
        )
        component = create_spatial_component(
            mpa_id=mpa.mpa_id,
            actor=self.admin,
            establishing_ordinance_id=erroneous.ordinance_id,
            name="Duplicate-created component",
            component_type="reef",
            display_order=0,
        )
        source = SourceDocument.objects.create(
            source_document_id=uuid.uuid4(),
            ordinance=erroneous,
            file_name="test-source.pdf",
            document_type="test",
            mime_type="application/pdf",
            storage_key="test/erroneous-source",
            uploaded_at=timezone.now(),
            verification_status="unreviewed",
        )
        section = OrdinanceSection.objects.create(
            section_id=uuid.uuid4(),
            ordinance=erroneous,
            source_document=source,
            section_label="Section 1",
            sequence_number=1,
            content="Test content",
            verification_status="unreviewed",
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )
        rule = OrdinanceRule.objects.create(
            rule_id=uuid.uuid4(),
            ordinance=erroneous,
            section=section,
            source_document=source,
            rule_type="other",
            description="Test rule",
            verification_status="unreviewed",
            created_at=timezone.now(),
            updated_at=timezone.now(),
        )
        OrdinanceDate.objects.create(
            ordinance_date_id=uuid.uuid4(),
            ordinance=erroneous,
            date_role="adoption",
            date_value=date(2000, 1, 1),
            verification_status="unreviewed",
        )

        response = self.delete(
            erroneous,
            reason="duplicate",
            merge_into_ordinance_id=canonical.ordinance_id,
        )

        self.assertEqual(response.status_code, 204, response.data)
        self.assertFalse(Ordinance.objects.filter(pk=erroneous.pk).exists())
        self.assertEqual(
            SourceDocument.objects.get(pk=source.pk).ordinance_id,
            canonical.ordinance_id,
        )
        self.assertEqual(
            OrdinanceSection.objects.get(pk=section.pk).ordinance_id,
            canonical.ordinance_id,
        )
        self.assertEqual(
            OrdinanceRule.objects.get(pk=rule.pk).ordinance_id,
            canonical.ordinance_id,
        )
        self.assertEqual(
            list(OrdinanceMpa.objects.filter(ordinance=canonical).values_list(
                "mpa_id", "is_primary"
            )),
            [(mpa.mpa_id, True)],
        )
        self.assertEqual(
            MpaSpatialComponent.objects.get(
                pk=component.spatial_component_id
            ).source_ordinance_id,
            canonical.ordinance_id,
        )
        self.assertEqual(
            list(OrdinanceDate.objects.filter(ordinance=canonical).values_list(
                "date_role", "date_value"
            )),
            [("adoption", date(2000, 1, 1))],
        )
        audit = AuditLog.objects.get(
            entity_type="ordinance",
            entity_id=erroneous.pk,
            action="ordinance_deleted",
        )
        self.assertEqual(
            audit.metadata["merged_into_ordinance_id"],
            str(canonical.ordinance_id),
        )

    def test_legal_relationship_blocks_deletion_without_partial_cleanup(self):
        source = self.create_ordinance("DELETE-RELATION-SOURCE")
        target = self.create_ordinance("DELETE-RELATION-TARGET")
        relationship = OrdinanceRelationship.objects.create(
            relationship_id=uuid.uuid4(),
            source_ordinance=source,
            target_ordinance=target,
            relationship_type="amends",
            verification_status="unreviewed",
            created_by=self.admin,
            created_at=timezone.now(),
            effective_date=date(2001, 1, 1),
        )

        response = self.delete(source)

        self.assertEqual(response.status_code, 409, response.data)
        self.assertTrue(Ordinance.objects.filter(pk=source.pk).exists())
        self.assertTrue(
            OrdinanceRelationship.objects.filter(pk=relationship.pk).exists()
        )
        self.assertFalse(
            AuditLog.objects.filter(
                entity_type="ordinance",
                entity_id=source.pk,
                action="ordinance_deleted",
            ).exists()
        )
