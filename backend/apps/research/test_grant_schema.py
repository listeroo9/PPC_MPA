"""Phase 2C-B: migration 016 grant schema, triggers, service compatibility and backfill.

All database tests need RUN_DATABASE_TESTS=true and run against the isolated
`test_` database built from the SQL files by AuthoritativeSchemaDiscoverRunner.

Deferred constraint triggers fire at COMMIT. Django's TestCase never commits, so
these tests force them with `SET CONSTRAINTS ... IMMEDIATE` (which executes the
queued checks at that statement), and DeferredCommitTests proves the same check
fires on a real COMMIT.
"""

import re
import secrets
import uuid
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.db import IntegrityError, connection, transaction
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone

from apps.domain.models import (
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessRequest,
    ResearchAccessRequestItem,
    ResearchApiClaim,
    ResearchApiClient,
    User,
)

from .access_requests import (
    approve_access_request,
    claim_access_request,
    create_access_request,
    reject_access_request,
)
from .services import ResearchClientStateError, issue_research_client, rotate_research_client
from .test_access_requests import DATABASE_TESTS, make_user

HMAC_KEY = "research-grant-schema-tests-hmac-key"
MIGRATION_DIR = Path(settings.BASE_DIR).parent / "database" / "migrations"


def _sql(statement, params=None):
    # params=None (not []) so SQL text containing '%' (format() calls in the
    # migration blocks) is sent verbatim, without placeholder interpolation.
    with connection.cursor() as cursor:
        cursor.execute(statement, params if params else None)
        return cursor.fetchall() if cursor.description else None


def _one(statement, params=None):
    return _sql(statement, params)[0][0]


class SchemaFixtures:
    """Raw-SQL fixtures: these tests exercise the database rules, not the services."""

    def setUp(self):
        self.admin = make_user("admin", f"grant-{uuid.uuid4().hex[:6]}")
        self.mpa_a, self.mpa_b, self.mpa_c = (self._mpa(name) for name in ("A", "B", "C"))
        self.ord_x, self.ord_y = (self._ordinance(number) for number in ("X-1", "Y-2"))

    def _mpa(self, name):
        return _one(
            "INSERT INTO mpas (name, mpa_type, created_by) VALUES (%s, 'reserve', %s) RETURNING mpa_id",
            [f"Grant test MPA {name} {uuid.uuid4().hex[:4]}", self.admin.pk],
        )

    def _ordinance(self, number):
        return _one(
            "INSERT INTO ordinances (ordinance_number, title, issuing_body, created_by) "
            "VALUES (%s, 'Grant test ordinance', 'Council', %s) RETURNING ordinance_id",
            [f"{number}-{uuid.uuid4().hex[:4]}", self.admin.pk],
        )

    def request(self, scopes):
        return _one(
            "INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes) "
            "VALUES ('Researcher', 'r@example.invalid', 'study', %s) RETURNING request_id",
            [list(scopes)],
        )

    def item(self, request_id, scope, mode, description=None):
        kind = "ordinance" if scope == "ordinances:read" else "mpa"
        return _one(
            "INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode, assisted_description) "
            "VALUES (%s, %s, %s, %s, %s) RETURNING request_item_id",
            [request_id, scope, kind, mode, description],
        )

    def target(self, item_id, target_id, kind="mpa", origin="researcher"):
        column = "mpa_id" if kind == "mpa" else "ordinance_id"
        resolved = (self.admin.pk, timezone.now()) if origin == "admin_resolution" else (None, None)
        return _one(
            f"INSERT INTO research_access_request_item_targets (request_item_id, target_kind, {column}, origin, resolved_by, resolved_at) "
            "VALUES (%s, %s, %s, %s, %s, %s) RETURNING request_item_target_id",
            [item_id, kind, target_id, origin, *resolved],
        )

    def approve(self, request_id, approved_scopes, rejected_scopes=()):
        now = timezone.now()
        _sql(
            "UPDATE research_access_request_items SET decision = CASE WHEN scope = ANY(%s) THEN 'approved' ELSE 'rejected' END, "
            "decided_at = %s, decided_by = %s WHERE request_id = %s",
            [list(approved_scopes), now, self.admin.pk, request_id],
        )
        _sql(
            "UPDATE research_access_requests SET status = 'approved', reviewed_at = %s, reviewed_by = %s, "
            "granted_scopes = %s, claim_lifetime_days = 1, token_lifetime_days = 3 WHERE request_id = %s",
            [now, self.admin.pk, sorted(approved_scopes), request_id],
        )

    def grant(self, request_id=None, confirmation="not_required"):
        return _one(
            "INSERT INTO research_access_grants (request_id, created_by, researcher_confirmation) VALUES (%s, %s, %s) RETURNING grant_id",
            [request_id, self.admin.pk, confirmation],
        )

    def grant_item(self, grant_id, scope, mode, source=None):
        kind = "ordinance" if scope == "ordinances:read" else "mpa"
        return _one(
            "INSERT INTO research_access_grant_items (grant_id, scope, target_kind, target_mode, source_request_item_id) "
            "VALUES (%s, %s, %s, %s, %s) RETURNING grant_item_id",
            [grant_id, scope, kind, mode, source],
        )

    def grant_target(self, grant_item_id, target_id, origin, source=None, kind="mpa"):
        column = "mpa_id" if kind == "mpa" else "ordinance_id"
        return _one(
            f"INSERT INTO research_access_grant_item_targets (grant_item_id, target_kind, {column}, origin, source_request_target_id) "
            "VALUES (%s, %s, %s, %s, %s) RETURNING grant_item_target_id",
            [grant_item_id, kind, target_id, origin, source],
        )

    def credential(self, grant_id, scopes, **extra):
        values = {
            "name": "Researcher", "organization": "Org", "contact_email": "r@example.invalid", "purpose": "study",
            "token_prefix": secrets.token_hex(6), "token_hash": secrets.token_hex(32), "scopes": list(scopes),
            "created_by": self.admin.pk, "grant_id": grant_id, **extra,
        }
        columns = ", ".join(values)
        placeholders = ", ".join(["%s"] * len(values))
        return _one(
            f"INSERT INTO research_api_clients ({columns}) VALUES ({placeholders}) RETURNING research_client_id",
            list(values.values()),
        )

    def check_deferred(self):
        _sql("SET CONSTRAINTS ALL IMMEDIATE")
        _sql("SET CONSTRAINTS ALL DEFERRED")

    def assertRejected(self, function, *args, **kwargs):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                function(*args, **kwargs)

    def assertDeferredRejected(self):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                _sql("SET CONSTRAINTS ALL IMMEDIATE")


# --------------------------------------------------------------------------- requested access
@DATABASE_TESTS
class RequestItemSchemaTests(SchemaFixtures, TestCase):
    def test_dataset_and_target_kind_must_pair(self):
        request_id = self.request(["ordinances:read", "mpas:read"])
        self.assertRejected(_sql,
            "INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode) VALUES (%s, 'ordinances:read', 'mpa', 'all')",
            [request_id])
        self.assertRejected(_sql,
            "INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode) VALUES (%s, 'mpas:read', 'ordinance', 'all')",
            [request_id])
        self.assertRejected(_sql,
            "INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode) VALUES (%s, 'incidents:read', 'mpa', 'all')",
            [request_id])

    def test_one_item_per_dataset_and_valid_modes(self):
        request_id = self.request(["mpas:read"])
        self.item(request_id, "mpas:read", "all")
        self.assertRejected(self.item, request_id, "mpas:read", "all")
        other = self.request(["spatial:read"])
        self.assertRejected(self.item, other, "spatial:read", "everything")

    def test_assisted_description_belongs_only_to_assisted_items(self):
        request_id = self.request(["ordinances:read", "mpas:read", "spatial:read"])
        self.assertRejected(self.item, request_id, "ordinances:read", "assisted")          # missing
        self.assertRejected(self.item, request_id, "ordinances:read", "assisted", "   ")   # blank
        self.assertRejected(self.item, request_id, "ordinances:read", "assisted", "x" * 1001)
        self.assertRejected(self.item, request_id, "mpas:read", "selected", "not allowed")
        self.assertRejected(self.item, request_id, "spatial:read", "all", "not allowed")
        self.item(request_id, "ordinances:read", "assisted", "The ordinance that created reserve A")

    def test_single_and_multiple_selected_targets(self):
        request_id = self.request(["mpas:read", "ecosystems:read"])
        single = self.item(request_id, "mpas:read", "selected")
        self.target(single, self.mpa_a)
        multiple = self.item(request_id, "ecosystems:read", "selected")
        for mpa in (self.mpa_a, self.mpa_b, self.mpa_c):
            self.target(multiple, mpa)
        self.check_deferred()
        self.assertEqual(_one("SELECT count(*) FROM research_access_request_item_targets WHERE request_item_id = %s", [multiple]), 3)
        self.assertRejected(self.target, multiple, self.mpa_a)  # duplicate target

    def test_selected_item_without_targets_fails_the_deferred_check(self):
        request_id = self.request(["mpas:read"])
        item = self.item(request_id, "mpas:read", "selected")
        self.assertDeferredRejected()
        _sql("DELETE FROM research_access_request_items WHERE request_item_id = %s", [item])

    def test_removing_the_last_selected_target_fails_the_deferred_check(self):
        request_id = self.request(["mpas:read"])
        item = self.item(request_id, "mpas:read", "selected")
        self.target(item, self.mpa_a)
        self.check_deferred()
        _sql("DELETE FROM research_access_request_item_targets WHERE request_item_id = %s", [item])
        self.assertDeferredRejected()
        _sql("DELETE FROM research_access_request_items WHERE request_item_id = %s", [item])

    def test_all_items_list_no_targets_and_target_kind_must_match(self):
        request_id = self.request(["mpas:read", "ordinances:read"])
        all_item = self.item(request_id, "mpas:read", "all")
        self.assertRejected(self.target, all_item, self.mpa_a)
        ordinance_item = self.item(request_id, "ordinances:read", "assisted", "Ordinance No. X-1")
        self.assertRejected(self.target, ordinance_item, self.mpa_a, kind="mpa")  # composite FK
        self.assertRejected(_sql,
            "INSERT INTO research_access_request_item_targets (request_item_id, target_kind, mpa_id, ordinance_id, origin) "
            "VALUES (%s, 'ordinance', %s, %s, 'researcher')", [ordinance_item, self.mpa_a, self.ord_x])

    def test_admin_matches_only_on_assisted_items_with_provenance(self):
        request_id = self.request(["mpas:read", "ordinances:read"])
        selected = self.item(request_id, "mpas:read", "selected")
        self.target(selected, self.mpa_a)
        self.assertRejected(self.target, selected, self.mpa_b, origin="admin_resolution")
        assisted = self.item(request_id, "ordinances:read", "assisted", "Ordinances for reserve A")
        self.target(assisted, self.ord_x, kind="ordinance")                              # researcher pick
        self.target(assisted, self.ord_y, kind="ordinance", origin="admin_resolution")   # Admin match
        self.assertRejected(_sql,  # Admin match without who/when
            "INSERT INTO research_access_request_item_targets (request_item_id, target_kind, mpa_id, origin) "
            "VALUES (%s, 'mpa', %s, 'admin_resolution')", [selected, self.mpa_c])
        self.assertRejected(_sql,  # researcher pick must not carry Admin provenance
            "INSERT INTO research_access_request_item_targets (request_item_id, target_kind, ordinance_id, origin, resolved_by, resolved_at) "
            "VALUES (%s, 'ordinance', %s, 'researcher', %s, now())", [assisted, self.ord_x, self.admin.pk])
        _sql("UPDATE research_access_request_items SET resolution_note = 'Matched by ordinance number' WHERE request_item_id = %s", [assisted])
        self.assertRejected(_sql, "UPDATE research_access_request_items SET resolution_note = 'x' WHERE request_item_id = %s", [selected])
        origins = _sql("SELECT origin, resolved_by IS NOT NULL FROM research_access_request_item_targets WHERE request_item_id = %s ORDER BY origin", [assisted])
        self.assertEqual(origins, [("admin_resolution", True), ("researcher", False)])

    def test_requested_scope_is_frozen_after_the_decision(self):
        request_id = self.request(["mpas:read", "spatial:read"])
        item = self.item(request_id, "mpas:read", "selected")
        self.target(item, self.mpa_a)
        self.item(request_id, "spatial:read", "all")
        self.assertRejected(_sql, "UPDATE research_access_request_items SET target_mode = 'all' WHERE request_item_id = %s", [item])
        self.assertRejected(_sql, "UPDATE research_access_request_item_targets SET mpa_id = %s WHERE request_item_id = %s", [self.mpa_b, item])
        self.approve(request_id, ["mpas:read"])
        self.assertRejected(self.target, item, self.mpa_b)  # no targets after the decision
        self.assertRejected(_sql, "UPDATE research_access_request_items SET decision = 'approved' WHERE scope = 'spatial:read' AND request_id = %s", [request_id])
        self.assertRejected(self.item, request_id, "ecosystems:read", "all")  # request no longer pending
        self.assertRejected(_sql,  # decision consistency: decided needs who/when
            "UPDATE research_access_request_items SET decided_by = NULL WHERE request_item_id = %s", [item])


# --------------------------------------------------------------------------- approved access
@DATABASE_TESTS
class GrantSchemaTests(SchemaFixtures, TestCase):
    def _approved(self):
        """mpas: selected A,B; ordinances: assisted (+ Admin match Y); ecosystems: all; spatial: rejected."""
        request_id = self.request(["mpas:read", "ordinances:read", "ecosystems:read", "spatial:read"])
        mpas = self.item(request_id, "mpas:read", "selected")
        self.rt_a = self.target(mpas, self.mpa_a)
        self.rt_b = self.target(mpas, self.mpa_b)
        ordinances = self.item(request_id, "ordinances:read", "assisted", "Ordinance No. Y-2 and its amendments")
        self.rt_y = self.target(ordinances, self.ord_y, kind="ordinance", origin="admin_resolution")
        ecosystems = self.item(request_id, "ecosystems:read", "all")
        spatial = self.item(request_id, "spatial:read", "all")
        self.approve(request_id, ["mpas:read", "ordinances:read", "ecosystems:read"])
        self.check_deferred()
        return request_id, mpas, ordinances, ecosystems, spatial

    def test_grant_needs_an_approved_request(self):
        pending = self.request(["mpas:read"])
        self.item(pending, "mpas:read", "all")
        self.assertRejected(self.grant, pending)
        self.assertRejected(self.grant, None, "pending")      # direct grants never need confirmation
        self.assertRejected(self.grant, None, "accepted")

    def test_partial_approval_never_widens(self):
        request_id, mpas, ordinances, ecosystems, spatial = self._approved()
        grant = self.grant(request_id, "pending")
        self.assertRejected(self.grant_item, grant, "spatial:read", "all", spatial)        # rejected dataset
        self.assertRejected(self.grant_item, grant, "incident-stats:read", "all")           # unrequested dataset
        self.assertRejected(self.grant_item, grant, "spatial:read", "all", ecosystems)      # dataset != source (FK)
        self.assertRejected(self.grant_item, grant, "ordinances:read", "all", ordinances)   # assisted -> all
        self.assertRejected(self.grant_item, grant, "mpas:read", "all", mpas)               # selected -> all

        mpa_item = self.grant_item(grant, "mpas:read", "selected", mpas)
        self.grant_target(mpa_item, self.mpa_a, "researcher", self.rt_a)                   # narrowed to A
        self.assertRejected(self.grant_target, mpa_item, self.mpa_c, "researcher", self.rt_a)  # id != requested row
        self.assertRejected(self.grant_target, mpa_item, self.mpa_c, "admin_narrowed_all")     # widening a selection
        self.assertRejected(self.grant_target, mpa_item, self.mpa_c, "admin_issued")
        self.assertRejected(self.grant_target, mpa_item, self.mpa_b, "admin_resolution", self.rt_b)  # origin mismatch

        ord_item = self.grant_item(grant, "ordinances:read", "selected", ordinances)
        self.grant_target(ord_item, self.ord_y, "admin_resolution", self.rt_y, kind="ordinance")
        eco_item = self.grant_item(grant, "ecosystems:read", "all", ecosystems)
        self.assertRejected(self.grant_target, eco_item, self.mpa_a, "admin_narrowed_all")   # all item lists nothing
        self.assertRejected(self.grant_item, grant, "mpas:read", "selected", mpas)           # one grant item per dataset
        self.check_deferred()

        other_request = self.request(["mpas:read"])
        other_item = self.item(other_request, "mpas:read", "all")
        self.approve(other_request, ["mpas:read"])
        self.assertRejected(self.grant_item, grant, "mpas:read", "all", other_item)          # item of another request

    def test_all_request_may_stay_all_or_be_narrowed(self):
        request_id = self.request(["ecosystems:read", "incident-stats:read"])
        ecosystems = self.item(request_id, "ecosystems:read", "all")
        stats = self.item(request_id, "incident-stats:read", "all")
        self.approve(request_id, ["ecosystems:read", "incident-stats:read"])
        grant = self.grant(request_id)
        self.grant_item(grant, "ecosystems:read", "all", ecosystems)
        narrowed = self.grant_item(grant, "incident-stats:read", "selected", stats)
        self.grant_target(narrowed, self.mpa_a, "admin_narrowed_all")
        self.grant_target(narrowed, self.mpa_b, "admin_narrowed_all")
        self.check_deferred()

    def test_selected_grant_item_without_targets_fails_the_deferred_check(self):
        request_id = self.request(["ecosystems:read"])
        item = self.item(request_id, "ecosystems:read", "all")
        self.approve(request_id, ["ecosystems:read"])
        grant = self.grant(request_id)
        grant_item = self.grant_item(grant, "ecosystems:read", "selected", item)
        self.assertDeferredRejected()
        _sql("DELETE FROM research_access_grant_items WHERE grant_item_id = %s", [grant_item])

    def test_direct_grant_targets_are_admin_issued(self):
        grant = self.grant(None)
        item = self.grant_item(grant, "mpas:read", "selected")
        self.grant_target(item, self.mpa_a, "admin_issued")
        self.assertRejected(self.grant_target, item, self.mpa_b, "admin_narrowed_all")
        self.grant_item(grant, "ordinances:read", "all")
        request_id, mpas, *_ = self._approved()
        self.assertRejected(self.grant_item, grant, "spatial:read", "all", mpas)  # direct grant has no source
        self.check_deferred()

    def test_admin_matches_require_researcher_confirmation_before_any_credential(self):
        request_id, mpas, ordinances, *_ = self._approved()
        unconfirmed = self.grant(request_id, "not_required")
        ord_item = self.grant_item(unconfirmed, "ordinances:read", "selected", ordinances)
        self.assertRejected(self.grant_target, ord_item, self.ord_y, "admin_resolution", self.rt_y, kind="ordinance")
        _sql("DELETE FROM research_access_grant_items WHERE grant_id = %s", [unconfirmed])
        _sql("DELETE FROM research_access_grants WHERE grant_id = %s", [unconfirmed])

        grant = self.grant(request_id, "pending")
        ord_item = self.grant_item(grant, "ordinances:read", "selected", ordinances)
        self.grant_target(ord_item, self.ord_y, "admin_resolution", self.rt_y, kind="ordinance")
        self.check_deferred()

        self.assertRejected(self.credential, grant, ["ordinances:read"])                     # pending -> no credential
        self.assertRejected(_sql, "UPDATE research_access_grants SET researcher_confirmation = 'accepted' WHERE grant_id = %s", [grant])  # needs timestamp
        _sql("UPDATE research_access_grants SET researcher_confirmation = 'accepted', researcher_responded_at = now() WHERE grant_id = %s", [grant])
        self.credential(grant, ["ordinances:read"])
        self.assertRejected(_sql,  # final
            "UPDATE research_access_grants SET researcher_confirmation = 'declined' WHERE grant_id = %s", [grant])

    def test_grant_is_frozen_after_acceptance_and_once_a_credential_exists(self):
        request_id, mpas, ordinances, ecosystems, _ = self._approved()
        ord_y2 = self._ordinance("Y-3")
        # An assisted request with two Admin-matched rows; only one is granted before acceptance.
        late_request = self.request(["ordinances:read"])
        late_item = self.item(late_request, "ordinances:read", "assisted", "Two ordinances")
        late_y = self.target(late_item, self.ord_y, kind="ordinance", origin="admin_resolution")
        late_y2 = self.target(late_item, ord_y2, kind="ordinance", origin="admin_resolution")
        self.approve(late_request, ["ordinances:read"])
        grant = self.grant(late_request, "pending")
        late_grant_item = self.grant_item(grant, "ordinances:read", "selected", late_item)
        self.grant_target(late_grant_item, self.ord_y, "admin_resolution", late_y, kind="ordinance")
        _sql("UPDATE research_access_grants SET researcher_confirmation = 'accepted', researcher_responded_at = now() WHERE grant_id = %s", [grant])
        # Accepted = exactly what was previewed: no further Admin match, even before any credential.
        self.assertRejected(self.grant_target, late_grant_item, ord_y2, "admin_resolution", late_y2, kind="ordinance")

        # Request grant narrowed {A, B} -> {A}; once a credential exists B can never be re-added.
        main = self.grant(request_id)
        mpa_item = self.grant_item(main, "mpas:read", "selected", mpas)
        self.grant_target(mpa_item, self.mpa_a, "researcher", self.rt_a)
        self.check_deferred()
        self.credential(main, ["mpas:read"])
        self.assertRejected(self.grant_target, mpa_item, self.mpa_b, "researcher", self.rt_b)
        self.assertRejected(self.grant_item, main, "ecosystems:read", "all", ecosystems)   # nor gain a dataset

        # Direct grant: Admin-issued targets are frozen too once a credential uses it.
        direct = self.grant(None)
        direct_item = self.grant_item(direct, "spatial:read", "selected")
        self.grant_target(direct_item, self.mpa_a, "admin_issued")
        self.check_deferred()
        self.credential(direct, ["spatial:read"])
        self.assertRejected(self.grant_target, direct_item, self.mpa_c, "admin_issued")
        self.assertRejected(self.grant_item, direct, "mpas:read", "all")

    def test_declined_matches_revoke_the_grant_and_block_credentials(self):
        request_id, mpas, ordinances, *_ = self._approved()
        grant = self.grant(request_id, "pending")
        ord_item = self.grant_item(grant, "ordinances:read", "selected", ordinances)
        self.grant_target(ord_item, self.ord_y, "admin_resolution", self.rt_y, kind="ordinance")
        self.assertRejected(_sql,  # declining without revoking is impossible
            "UPDATE research_access_grants SET researcher_confirmation = 'declined', researcher_responded_at = now() WHERE grant_id = %s", [grant])
        _sql("UPDATE research_access_grants SET researcher_confirmation = 'declined', researcher_responded_at = now(), "
             "revoked_at = now(), revocation_reason = 'Researcher declined the matched records.' WHERE grant_id = %s", [grant])
        self.assertRejected(self.credential, grant, ["ordinances:read"])
        self.assertRejected(_sql, "UPDATE research_access_grants SET revoked_at = NULL, revocation_reason = NULL WHERE grant_id = %s", [grant])

    def test_credential_scopes_must_be_live_datasets_of_its_grant(self):
        grant = self.grant(None)
        mpas_item = self.grant_item(grant, "mpas:read", "all")
        self.grant_item(grant, "spatial:read", "all")
        self.assertRejected(self.credential, grant, ["ecosystems:read"])
        client = self.credential(grant, ["mpas:read"])
        self.assertRejected(_sql, "UPDATE research_api_clients SET scopes = ARRAY['mpas:read','spatial:read'] WHERE research_client_id = %s", [client])
        other = self.grant(None)
        self.grant_item(other, "mpas:read", "all")
        self.assertRejected(_sql, "UPDATE research_api_clients SET grant_id = %s WHERE research_client_id = %s", [other, client])
        self.assertRejected(self.credential, None, ["mpas:read"])  # every credential needs a grant

        _sql("UPDATE research_access_grant_items SET revoked_at = now(), revoked_by = %s, revocation_reason = 'Out of scope' "
             "WHERE grant_item_id = %s", [self.admin.pk, mpas_item])
        self.assertRejected(self.credential, grant, ["mpas:read"])                            # revoked dataset
        self.assertRejected(_sql, "UPDATE research_access_grant_items SET revoked_at = NULL, revoked_by = NULL, revocation_reason = NULL "
                            "WHERE grant_item_id = %s", [mpas_item])
        self.assertRejected(_sql, "UPDATE research_access_grant_items SET target_mode = 'selected' WHERE grant_item_id = %s", [mpas_item])
        self.assertRejected(_sql,  # Admin item revocation needs who + why
            "UPDATE research_access_grant_items SET revoked_at = now(), revocation_reason = 'x' WHERE grant_id = %s AND scope = 'spatial:read'", [grant])

        _sql("UPDATE research_access_grants SET revoked_at = now(), revoked_by = %s, revocation_reason = 'Ended' WHERE grant_id = %s",
             [self.admin.pk, grant])
        self.assertRejected(self.credential, grant, ["spatial:read"])                         # revoked grant
        self.assertRejected(self.grant_item, grant, "ecosystems:read", "all")


@DATABASE_TESTS
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class DeferredCommitTests(TransactionTestCase):
    """Proves the deferred non-empty check fires on a REAL commit, not only on SET CONSTRAINTS."""

    def setUp(self):
        self.admin = make_user("admin", f"deferred-{uuid.uuid4().hex[:6]}")
        self.request_id = _one(
            "INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes) "
            "VALUES ('R', 'r@example.invalid', 'p', ARRAY['mpas:read']) RETURNING request_id"
        )

    def tearDown(self):
        _sql("DELETE FROM research_access_request_items WHERE request_id = %s", [self.request_id])
        _sql("DELETE FROM research_access_requests WHERE request_id = %s", [self.request_id])
        User.objects.filter(pk=self.admin.pk).delete()

    def test_commit_of_an_empty_selected_item_is_rolled_back(self):
        with self.assertRaises(IntegrityError):
            with transaction.atomic():
                _sql(
                    "INSERT INTO research_access_request_items (request_id, scope, target_kind, target_mode) "
                    "VALUES (%s, 'mpas:read', 'mpa', 'selected')", [self.request_id],
                )
        self.assertEqual(_one("SELECT count(*) FROM research_access_request_items WHERE request_id = %s", [self.request_id]), 0)


# --------------------------------------------------------------------------- service compatibility
@DATABASE_TESTS
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY)
class GrantServiceCompatibilityTests(TestCase):
    """The existing services now write grants; their external behaviour is unchanged."""

    def setUp(self):
        self.admin = make_user("admin", f"svc-{uuid.uuid4().hex[:6]}")

    def _request(self, scopes):
        return create_access_request(
            requester_name="Researcher", requester_email="r@example.invalid", purpose="study", requested_scopes=scopes,
        )

    def test_submission_stores_one_all_item_per_dataset(self):
        request = self._request(["spatial:read", "mpas:read"])
        items = list(ResearchAccessRequestItem.objects.filter(request=request).order_by("scope").values_list("scope", "target_mode", "decision", "target_kind"))
        self.assertEqual(items, [("mpas:read", "all", "pending", "mpa"), ("spatial:read", "all", "pending", "mpa")])
        self.assertFalse(ResearchAccessGrant.objects.filter(request=request).exists())

    def test_partial_approval_then_claim_uses_the_request_grant(self):
        request = self._request(["mpas:read", "ordinances:read", "spatial:read"])
        issued = approve_access_request(actor=self.admin, request_id=request.pk, granted_scopes=["mpas:read", "ordinances:read"])
        decisions = dict(ResearchAccessRequestItem.objects.filter(request=request).values_list("scope", "decision"))
        self.assertEqual(decisions, {"mpas:read": "approved", "ordinances:read": "approved", "spatial:read": "rejected"})
        grant = ResearchAccessGrant.objects.get(request=request)
        self.assertEqual(grant.researcher_confirmation, "not_required")
        self.assertEqual(
            sorted(ResearchAccessGrantItem.objects.filter(grant=grant).values_list("scope", "target_mode")),
            [("mpas:read", "all"), ("ordinances:read", "all")],
        )
        credential = claim_access_request(issued.secret)
        self.assertEqual(credential.client.grant_id, grant.pk)
        self.assertEqual(sorted(credential.client.scopes), ["mpas:read", "ordinances:read"])

    def test_rejection_rejects_every_item_and_creates_no_grant(self):
        request = self._request(["mpas:read", "ecosystems:read"])
        reject_access_request(actor=self.admin, request_id=request.pk, admin_note="Out of scope")
        self.assertEqual(set(ResearchAccessRequestItem.objects.filter(request=request).values_list("decision", flat=True)), {"rejected"})
        self.assertFalse(ResearchAccessGrant.objects.filter(request=request).exists())

    def test_claim_fails_generically_on_a_revoked_grant(self):
        from .access_requests import ClaimInvalid, GENERIC_CLAIM_FAILURE

        request = self._request(["mpas:read"])
        issued = approve_access_request(actor=self.admin, request_id=request.pk, granted_scopes=["mpas:read"])
        ResearchAccessGrant.objects.filter(request=request).update(
            revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="Withdrawn"
        )
        with self.assertRaisesMessage(ClaimInvalid, GENERIC_CLAIM_FAILURE):
            claim_access_request(issued.secret)
        self.assertIsNone(ResearchApiClaim.objects.get(pk=issued.claim.pk).claimed_at)

    def test_direct_issue_and_rotation_share_one_direct_grant(self):
        issued = issue_research_client(
            actor=self.admin, name="Direct", organization="Org", contact_email="d@example.invalid",
            purpose="study", scopes=["spatial:read", "mpas:read"],
        )
        grant = issued.client.grant
        self.assertIsNone(grant.request_id)
        self.assertEqual(sorted(grant.items.values_list("scope", "target_mode")), [("mpas:read", "all"), ("spatial:read", "all")])
        rotated = rotate_research_client(actor=self.admin, client_id=issued.client.pk)
        self.assertEqual(rotated.client.grant_id, grant.pk)
        self.assertEqual(ResearchAccessGrant.objects.filter(created_by=self.admin).count(), 1)
        self.assertEqual(ResearchApiClient.objects.get(pk=issued.client.pk).status, "revoked")

    def test_rotation_drops_revoked_datasets_and_refuses_an_empty_grant(self):
        issued = issue_research_client(
            actor=self.admin, name="Direct", organization="Org", contact_email="d@example.invalid",
            purpose="study", scopes=["spatial:read", "mpas:read"],
        )
        ResearchAccessGrantItem.objects.filter(grant=issued.client.grant, scope="spatial:read").update(
            revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="Withdrawn"
        )
        rotated = rotate_research_client(actor=self.admin, client_id=issued.client.pk)
        self.assertEqual(rotated.client.scopes, ["mpas:read"])
        ResearchAccessGrantItem.objects.filter(grant=issued.client.grant, scope="mpas:read").update(
            revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="Withdrawn"
        )
        with self.assertRaises(ResearchClientStateError):
            rotate_research_client(actor=self.admin, client_id=rotated.client.pk)


# --------------------------------------------------------------------------- backfill equivalence
_GUARD_TRIGGERS = {
    "research_access_request_items": ("trg_research_request_item_guard", "trg_research_request_item_targets_present"),
    "research_access_grants": ("trg_research_grant_guard",),
    "research_access_grant_items": ("trg_research_grant_item_guard", "trg_research_grant_item_targets_present"),
    "research_api_clients": ("trg_research_client_grant_guard",),
}


def _migration_block(path, begin, end):
    text = path.read_text(encoding="utf-8")
    match = re.search(re.escape(begin) + r"(.*?)" + re.escape(end), text, re.S)
    if match is None:
        raise AssertionError(f"Markers not found in {path.name}")
    return match.group(1)


@DATABASE_TESTS
class BackfillEquivalenceTests(TestCase):
    """Runs the migration's OWN backfill block on legacy-shaped rows.

    The migration runs the backfill before its guard triggers exist and before
    grant_id becomes NOT NULL; the test recreates exactly that state inside its
    (rolled-back) transaction, then restores the final schema and re-checks.
    """

    def setUp(self):
        self.backfill = _migration_block(
            MIGRATION_DIR / "016_research_access_targets.sql", "-- >>> 016 BACKFILL BEGIN", "-- <<< 016 BACKFILL END"
        )
        self.invariants = _migration_block(
            MIGRATION_DIR / "016_research_access_targets_validation.sql",
            "-- ------------------------------------------------ data invariants (real rows)",
            "-- ------------------------------------------------- behaviour (own fixtures)",
        )
        self.admin = make_user("admin", f"backfill-{uuid.uuid4().hex[:6]}")
        self.other_admin = make_user("admin", f"backfill2-{uuid.uuid4().hex[:6]}")
        _sql("ALTER TABLE research_api_clients ALTER COLUMN grant_id DROP NOT NULL")
        for table, triggers in _GUARD_TRIGGERS.items():
            for trigger in triggers:
                _sql(f"ALTER TABLE {table} DISABLE TRIGGER {trigger}")

    def _restore_final_schema(self):
        _sql("ALTER TABLE research_api_clients ALTER COLUMN grant_id SET NOT NULL")
        for table, triggers in _GUARD_TRIGGERS.items():
            for trigger in triggers:
                _sql(f"ALTER TABLE {table} ENABLE TRIGGER {trigger}")

    # legacy rows, written exactly as migrations 011/012 allowed them
    def _request(self, scopes, status="pending", granted=None):
        now = timezone.now()
        reviewed = status != "pending"
        return _one(
            "INSERT INTO research_access_requests (requester_name, requester_email, purpose, requested_scopes, status, "
            "reviewed_at, reviewed_by, granted_scopes, claim_lifetime_days, token_lifetime_days, admin_note) "
            "VALUES ('Legacy', 'l@example.invalid', 'p', %s, %s, %s, %s, %s, %s, %s, %s) RETURNING request_id",
            [
                scopes, status, now if reviewed else None, self.other_admin.pk if reviewed else None,
                granted if status == "approved" else None,
                1 if status == "approved" else None, 3 if status == "approved" else None,
                "Rejected" if status == "rejected" else None,
            ],
        )

    def _client(self, scopes, *, status="active", rotated_from=None, expires_at=None, created_by=None):
        revoked = status == "revoked"
        created_at = (expires_at - timedelta(days=30)) if expires_at else timezone.now()
        return _one(
            "INSERT INTO research_api_clients (name, organization, contact_email, purpose, status, token_prefix, token_hash, scopes, "
            "created_by, created_at, expires_at, revoked_at, revoked_by, revocation_reason, rotated_from_client_id, grant_id) "
            "VALUES ('Legacy', 'Org', 'l@example.invalid', 'p', %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NULL) RETURNING research_client_id",
            [
                status, secrets.token_hex(6), secrets.token_hex(32), scopes, (created_by or self.admin).pk, created_at, expires_at,
                timezone.now() if revoked else None, self.admin.pk if revoked else None, "Legacy revoke" if revoked else None,
                rotated_from,
            ],
        )

    def _claim(self, request_id, client_id=None, invalidated=False):
        now = timezone.now()
        _sql(
            "INSERT INTO research_api_claims (request_id, research_client_id, claim_prefix, claim_hash, created_at, expires_at, claimed_at, invalidated_at) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            [request_id, client_id, secrets.token_hex(6), secrets.token_hex(32), now - timedelta(hours=1), now + timedelta(days=1),
             now if client_id else None, now if invalidated else None],
        )

    def _snapshot(self, table, key):
        return {row[0]: row[1] for row in _sql(f"SELECT {key}, row_to_json(t)::jsonb - 'grant_id' FROM {table} t")}

    def test_backfill_preserves_every_historical_permission(self):
        past = timezone.now() - timedelta(days=2)
        pending = self._request(["mpas:read", "spatial:read"])
        rejected = self._request(["ecosystems:read"], status="rejected")
        full = self._request(["mpas:read", "spatial:read"], status="approved", granted=["mpas:read", "spatial:read"])
        partial = self._request(["mpas:read", "ordinances:read", "incident-stats:read"], status="approved",
                                granted=["incident-stats:read", "mpas:read"])
        never_claimed = self._request(["effectiveness:read"], status="approved", granted=["effectiveness:read"])
        self._claim(never_claimed, invalidated=True)

        direct = self._client(["mpas:read"])
        direct_root = self._client(["spatial:read", "ordinances:read"], status="revoked")
        direct_successor = self._client(["spatial:read", "ordinances:read"], rotated_from=direct_root)
        expired = self._client(["ecosystems:read"], expires_at=past)
        revoked = self._client(["incident-stats:read"], status="revoked")
        claimed = self._client(["mpas:read", "spatial:read"], created_by=self.other_admin)
        self._claim(full, claimed)
        claimed_root = self._client(["incident-stats:read", "mpas:read"], status="revoked", created_by=self.other_admin)
        self._claim(partial, claimed_root)
        claimed_successor = self._client(["incident-stats:read", "mpas:read"], rotated_from=claimed_root, created_by=self.other_admin)

        before = {
            "clients": self._snapshot("research_api_clients", "research_client_id"),
            "requests": self._snapshot("research_access_requests", "request_id"),
            "claims": self._snapshot("research_api_claims", "claim_id"),
        }

        _sql(self.backfill)
        self._restore_final_schema()
        _sql("SET CONSTRAINTS ALL IMMEDIATE")
        _sql(self.invariants)

        # Nothing else changed: no credential re-activated, re-scoped or re-dated.
        self.assertEqual(before["clients"], self._snapshot("research_api_clients", "research_client_id"))
        self.assertEqual(before["requests"], self._snapshot("research_access_requests", "request_id"))
        self.assertEqual(before["claims"], self._snapshot("research_api_claims", "claim_id"))

        def items(request_id):
            return dict(_sql("SELECT scope, decision FROM research_access_request_items WHERE request_id = %s AND target_mode = 'all'", [request_id]))

        self.assertEqual(items(pending), {"mpas:read": "pending", "spatial:read": "pending"})
        self.assertEqual(items(rejected), {"ecosystems:read": "rejected"})
        self.assertEqual(items(partial), {"mpas:read": "approved", "incident-stats:read": "approved", "ordinances:read": "rejected"})
        self.assertFalse(ResearchAccessGrant.objects.filter(request_id__in=[pending, rejected]).exists())
        self.assertEqual(_one("SELECT count(*) FROM research_access_request_item_targets"), 0)

        def grant_of(client_id):
            return ResearchApiClient.objects.get(pk=client_id).grant

        def granted(grant):
            rows = list(grant.items.values_list("scope", "target_mode", "revoked_at"))
            self.assertTrue(all(mode == "all" and revoked_at is None for _, mode, revoked_at in rows))
            self.assertFalse(grant.items.filter(targets__isnull=False).exists())
            return sorted(scope for scope, _, _ in rows)

        # Effective access after 016 = grant 'all' datasets ∩ the credential's own scopes == its old scopes.
        for client_id in (direct, direct_root, direct_successor, expired, revoked, claimed, claimed_root, claimed_successor):
            client = ResearchApiClient.objects.get(pk=client_id)
            self.assertEqual(sorted(set(granted(client.grant)) & set(client.scopes)), sorted(client.scopes), client_id)

        self.assertIsNone(grant_of(direct).request_id)
        self.assertEqual(grant_of(direct_root), grant_of(direct_successor))                 # rotation keeps the grant
        self.assertEqual(granted(grant_of(direct_successor)), ["ordinances:read", "spatial:read"])
        self.assertEqual(grant_of(claimed).request_id, full)
        self.assertEqual(grant_of(claimed_root).request_id, partial)
        self.assertEqual(grant_of(claimed_successor), grant_of(claimed_root))               # claimed then rotated
        self.assertEqual(granted(grant_of(claimed_successor)), ["incident-stats:read", "mpas:read"])  # never the rejected ordinances
        never = ResearchAccessGrant.objects.get(request_id=never_claimed)
        self.assertEqual(granted(never), ["effectiveness:read"])
        self.assertFalse(never.clients.exists())
        self.assertEqual(
            {g.researcher_confirmation for g in ResearchAccessGrant.objects.all()}, {"not_required"}
        )
        self.assertEqual(ResearchAccessGrant.objects.filter(revoked_at__isnull=False).count(), 0)

        # Idempotent: a second run adds nothing.
        counts = [_one(f"SELECT count(*) FROM {t}") for t in ("research_access_request_items", "research_access_grants", "research_access_grant_items")]
        _sql(self.backfill)
        self.assertEqual(
            counts,
            [_one(f"SELECT count(*) FROM {t}") for t in ("research_access_request_items", "research_access_grants", "research_access_grant_items")],
        )

    def test_backfill_aborts_instead_of_dropping_access(self):
        # A claimed credential holding a dataset its request never granted (impossible via the
        # services, but not prevented by 011/012): the migration must refuse, not silently narrow.
        request_id = self._request(["mpas:read", "spatial:read"], status="approved", granted=["mpas:read"])
        client = self._client(["mpas:read", "spatial:read"])
        self._claim(request_id, client)
        with self.assertRaisesMessage(Exception, "016 backfill invariant failed"):
            with transaction.atomic():
                _sql(self.backfill)


@DATABASE_TESTS
class RollbackProcedureTests(TestCase):
    """The rollback SQL documented in 016_..._PROCEDURE.md executes cleanly (inside this rolled-back test)."""

    def test_documented_rollback_removes_every_016_object(self):
        procedure = (MIGRATION_DIR / "016_research_access_targets_PROCEDURE.md").read_text(encoding="utf-8")
        block = re.search(r"```sql\s*\nBEGIN;\n(.*?)\nCOMMIT;\n```", procedure.replace("\r\n", "\n"), re.S)
        self.assertIsNotNone(block, "rollback block not found")
        _sql(block.group(1))
        remaining = _one(
            "SELECT count(*) FROM pg_class WHERE relname IN ('research_access_request_items', "
            "'research_access_request_item_targets', 'research_access_grants', 'research_access_grant_items', "
            "'research_access_grant_item_targets')"
        )
        self.assertEqual(remaining, 0)
        self.assertEqual(
            _one("SELECT count(*) FROM information_schema.columns WHERE table_name IN ('research_api_clients', "
                 "'research_api_access_logs', 'research_access_requests') AND column_name IN ('grant_id', 'grant_item_id', "
                 "'target_filter_id', 'requested_token_lifetime_days', 'status_prefix', 'status_hash')"),
            0,
        )
        self.assertEqual(_one("SELECT count(*) FROM pg_proc WHERE proname LIKE 'research\_%%guard' OR proname LIKE 'research\_%%present'"), 0)
