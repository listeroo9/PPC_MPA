"""Phase 2E-D: the MPA record's Save Changes sends only the fields the user changed.

The backend PATCH /api/v1/mpas/<id>/ is a true partial update: a request that
names one field writes that field only, leaves every other stored value
(including the free-text location description, date established and public
description/history) untouched, and audits exactly the fields it received.
These tests prove that against the real service and an isolated database.
"""

import datetime
import os
import unittest
import uuid

from django.core.cache import cache
from django.db import connection, transaction
from django.test import TransactionTestCase
from rest_framework.test import APIClient

from apps.domain.models import AuditLog, Mpa, Role, User

HAND_WRITTEN = "Hand-written: north cove, past the mangrove boardwalk"


@unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
class PartialMetadataUpdateTests(TransactionTestCase):
    def setUp(self):
        self.atomic = transaction.atomic()
        self.atomic.__enter__()
        cache.clear()
        self.admin_id, self.mpa_id = uuid.uuid4(), uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) VALUES (%s, %s, %s, 'Partial Admin', 'active')",
                [self.admin_id, Role.objects.get(role_code="admin").role_id, f"{self.admin_id}@example.invalid"],
            )
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, short_name, mpa_type, sitio, barangay, municipality, province, "
                "declared_area_ha, location_description, date_established, public_description, public_history, status) "
                "VALUES (%s, 'Partial MPA', 'PM', 'marine sanctuary', 'Sitio Uno', 'Bacungan', 'Puerto Princesa City', "
                "'Palawan', 10.2500, %s, '2004-06-15', 'A community-managed reef.', 'Declared in 2004.', 'active')",
                [self.mpa_id, HAND_WRITTEN],
            )
        self.admin = APIClient()
        self.admin.force_authenticate(User.objects.get(pk=self.admin_id))

    def tearDown(self):
        transaction.set_rollback(True)
        self.atomic.__exit__(None, None, None)
        cache.clear()

    def _unchanged_except(self, mpa, **expected):
        baseline = {
            "name": "Partial MPA", "short_name": "PM", "mpa_type": "marine sanctuary", "sitio": "Sitio Uno",
            "barangay": "Bacungan", "municipality": "Puerto Princesa City", "province": "Palawan",
            "location_description": HAND_WRITTEN, "date_established": datetime.date(2004, 6, 15),
            "public_description": "A community-managed reef.", "public_history": "Declared in 2004.",
        }
        baseline.update(expected)
        for field, value in baseline.items():
            self.assertEqual(getattr(mpa, field), value, field)

    def _last_changed_fields(self):
        audit = AuditLog.objects.filter(entity_id=self.mpa_id, action="mpa_metadata_updated").order_by("-created_at").first()
        return audit.metadata["changed_fields"]

    def test_name_only_patch_leaves_every_other_field_and_audits_only_the_name(self):
        response = self.admin.patch(f"/api/v1/mpas/{self.mpa_id}/", {"name": "Partial MPA (Renamed)"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self._unchanged_except(Mpa.objects.get(pk=self.mpa_id), name="Partial MPA (Renamed)")
        self.assertEqual(self._last_changed_fields(), ["name"])
        self.assertEqual(response.data["location_description"], HAND_WRITTEN)

    def test_sitio_only_patch_never_touches_the_location_description(self):
        response = self.admin.patch(f"/api/v1/mpas/{self.mpa_id}/", {"sitio": "Sitio Dos"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self._unchanged_except(Mpa.objects.get(pk=self.mpa_id), sitio="Sitio Dos")
        self.assertEqual(self._last_changed_fields(), ["sitio"])

    def test_explicitly_clearing_one_field_clears_only_that_field(self):
        response = self.admin.patch(f"/api/v1/mpas/{self.mpa_id}/", {"short_name": None}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self._unchanged_except(Mpa.objects.get(pk=self.mpa_id), short_name=None)
        self.assertEqual(self._last_changed_fields(), ["short_name"])

    def test_an_existing_non_classification_type_is_kept_when_the_type_is_not_sent(self):
        # The record form sends mpa_type only when the classification changes; an existing "marine sanctuary" stays valid.
        response = self.admin.patch(f"/api/v1/mpas/{self.mpa_id}/", {"province": "Palawan Province"}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        self._unchanged_except(Mpa.objects.get(pk=self.mpa_id), province="Palawan Province")

    def test_an_empty_patch_is_refused_and_changes_nothing(self):
        response = self.admin.patch(f"/api/v1/mpas/{self.mpa_id}/", {}, format="json")
        self.assertEqual(response.status_code, 400)
        self._unchanged_except(Mpa.objects.get(pk=self.mpa_id))
