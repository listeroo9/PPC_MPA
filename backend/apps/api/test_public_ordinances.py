"""Public ordinance projection: eligibility, states, rule filtering, disclosure and cache refresh (isolated test database)."""

import os
import threading
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone
from unittest.mock import patch

from django.core.cache import cache
from django.db import connection, transaction
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.api import public_ordinance_views as views
from apps.core.public_cache import (
    PUBLIC_MPA_CACHE_KEY,
    PUBLIC_MPA_LEGAL_CACHE_KEY,
    get_or_build_public_payload,
    invalidate_public_cache,
)
from apps.domain.models import (
    Mpa,
    MpaSpatialComponent,
    Ordinance,
    OrdinanceDate,
    OrdinanceRule,
    Role,
    User,
)
from apps.domain.services.approvals import approve_request, submit_approval_request
from apps.domain.services.ordinance_commands import (
    amend_ordinance,
    associate_ordinance_with_mpa_from_manual_entry,
    correct_ordinance,
    create_ordinance,
    delete_ordinance,
    force_delete_ordinance,
    reactivate_ordinance,
    repeal_ordinance,
    replace_ordinance,
    retire_ordinance,
)
from apps.research.services import issue_research_client

DATABASE_TESTS = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
INVALIDATE = "apps.domain.services.ordinance_commands.invalidate_public_cache_on_commit"

TOP_KEYS = {"state", "ordinance", "amendment"}
INSTRUMENT_KEYS = {
    "number", "title", "issuing_body", "legal_status", "date_enacted",
    "effectivity_date", "dates", "rules",
}
RULE_KEYS = {
    "id", "type", "label", "description", "icon_key", "scope_type", "component_id",
    "component_name", "penalty_amount", "penalty_currency",
}


class PublicLegalCacheTests(SimpleTestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)

    @override_settings(PUBLIC_MPA_CACHE_SECONDS=600)
    def test_lifetime_never_crosses_local_midnight(self):
        # Asia/Manila is UTC+8: 15:59:00 UTC is 23:59:00 local.
        near = datetime(2026, 11, 29, 15, 59, 0, tzinfo=dt_timezone.utc)
        self.assertEqual(views.legal_cache_timeout(near), 60)
        self.assertEqual(views.legal_cache_timeout(near - timedelta(hours=6)), 600)
        self.assertEqual(views.legal_cache_timeout(near + timedelta(seconds=59, microseconds=999999)), 1)

    def test_invalidating_the_mpa_payload_also_invalidates_the_legal_payload_but_not_the_reverse(self):
        def build(key, value):
            return get_or_build_public_payload(key, lambda: value, timeout=60)

        build(PUBLIC_MPA_CACHE_KEY, "mpa-1")
        build(PUBLIC_MPA_LEGAL_CACHE_KEY, "legal-1")
        invalidate_public_cache(PUBLIC_MPA_LEGAL_CACHE_KEY)
        self.assertEqual(build(PUBLIC_MPA_CACHE_KEY, "mpa-2"), "mpa-1")
        self.assertEqual(build(PUBLIC_MPA_LEGAL_CACHE_KEY, "legal-2"), "legal-2")
        invalidate_public_cache(PUBLIC_MPA_CACHE_KEY)
        self.assertEqual(build(PUBLIC_MPA_CACHE_KEY, "mpa-3"), "mpa-3")
        self.assertEqual(build(PUBLIC_MPA_LEGAL_CACHE_KEY, "legal-3"), "legal-3")

    def test_a_failed_build_releases_the_lock_for_the_next_request(self):
        def fail():
            raise RuntimeError("transient")

        with self.assertRaises(RuntimeError):
            get_or_build_public_payload(PUBLIC_MPA_LEGAL_CACHE_KEY, fail, timeout=60)
        self.assertEqual(get_or_build_public_payload(PUBLIC_MPA_LEGAL_CACHE_KEY, lambda: "ok", timeout=60), "ok")

    def test_concurrent_cold_requests_build_once(self):
        builds, results, started = [], [], threading.Event()

        def build():
            builds.append(1)
            started.set()
            time.sleep(0.3)
            return "legal"

        def read():
            results.append(get_or_build_public_payload(PUBLIC_MPA_LEGAL_CACHE_KEY, build, timeout=60))

        threads = [threading.Thread(target=read) for _ in range(6)]
        threads[0].start()
        self.assertTrue(started.wait(5))
        for thread in threads[1:]:
            thread.start()
        for thread in threads:
            thread.join(10)
        self.assertEqual((len(builds), results), (1, ["legal"] * 6))

    def test_a_build_overtaken_by_a_write_is_never_served_afterwards(self):
        def build_then_write():
            invalidate_public_cache(PUBLIC_MPA_LEGAL_CACHE_KEY)
            return "stale"

        get_or_build_public_payload(PUBLIC_MPA_LEGAL_CACHE_KEY, build_then_write, timeout=60)
        self.assertEqual(get_or_build_public_payload(PUBLIC_MPA_LEGAL_CACHE_KEY, lambda: "fresh", timeout=60), "fresh")


@unittest.skipUnless(
    DATABASE_TESTS,
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
@override_settings(RESEARCH_API_TOKEN_HMAC_KEY="public-ordinance-tests")
class PublicOrdinanceTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.today = timezone.localdate()
        self.client = APIClient()
        self.admin, self.staff = (self._user(code) for code in ("admin", "staff"))
        self.mpa, self.component = self._mpa("Public MPA", 118)
        self.other_mpa, self.other_component = self._mpa("Other MPA", 119)
        self.hidden_mpa, _ = self._mpa("Draft only MPA", 120, boundary="draft")

    # --- fixtures ---------------------------------------------------------------

    def _user(self, code):
        user_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (user_id, role_id, email, display_name, status) "
                "VALUES (%s, %s, %s, 'SENTINEL-USER', 'active')",
                [user_id, Role.objects.get(role_code=code).role_id, f"{user_id}@example.invalid"],
            )
        return User.objects.get(pk=user_id)

    def _component(self, mpa_id, lng, boundary="current", parent=None, width=0.1):
        component_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpa_spatial_components (spatial_component_id, mpa_id, parent_component_id, name, "
                "component_type, display_order, status) VALUES (%s, %s, %s, %s, 'reserve', 0, 'active')",
                [component_id, mpa_id, parent, f"Component {lng}"],
            )
            cursor.execute(
                "INSERT INTO mpa_component_boundary_versions (boundary_version_id, spatial_component_id, geometry, "
                "status, verification_status) VALUES (%s, %s, "
                "ST_Multi(ST_MakeEnvelope(%s, 9, %s, %s, 4326)), %s, %s)",
                [
                    uuid.uuid4(), component_id, lng, lng + width, 9 + width, boundary,
                    "verified" if boundary == "current" else "unreviewed",
                ],
            )
        return component_id

    def _mpa(self, name, lng, boundary="current"):
        mpa_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, %s, 'marine sanctuary', 'active')",
                [mpa_id, name],
            )
        return mpa_id, self._component(mpa_id, lng, boundary)

    def _rule(self, rule_type="prohibited", description="Fishing", **values):
        return {"rule_type": rule_type, "rule_label": "Label", "description": description, "scope_type": "entire_mpa", **values}

    def _payload(self, number, mpas=None, rules=(), **metadata):
        return {
            "metadata": {
                "ordinance_number": number, "title": f"Title {number}", "issuing_body": "City Council",
                "source_reference": "SENTINEL-SOURCE", "summary": "SENTINEL-SUMMARY", **metadata,
            },
            "mpa_associations": [
                {"mpa_id": mpa_id, "relationship_scope": "primary", "is_primary": index == 0}
                for index, mpa_id in enumerate(mpas or [self.mpa])
            ],
            "rules": list(rules),
        }

    def _create(self, number="1", **kwargs):
        return create_ordinance(actor=self.admin, **self._payload(number, **kwargs)).ordinance_id

    def _layer(self, command, target, number="2", effective_date=None, mpas=None, **kwargs):
        payload = self._payload(number, **kwargs)
        payload["mpa_associations"] = [
            {"mpa_id": mpa_id, "relationship_scope": "applicable", "is_primary": False}
            for index, mpa_id in enumerate(mpas or [self.mpa])
        ]
        return command(
            target_ordinance_id=target, actor=self.admin, effective_date=effective_date or self.today,
            relationship_note="SENTINEL-NOTE", **payload,
        ).ordinance_id

    def _raw(self, mpa_id=None):
        return self.client.get(f"/api/v1/public/mpas/{mpa_id or self.mpa}/ordinance/")

    def _get(self, mpa_id=None, *, fresh=True):
        if fresh:
            cache.clear()
        response = self._raw(mpa_id)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def _assert_withheld(self, state, mpa_id=None):
        self.assertEqual(self._get(mpa_id), {"state": state, "ordinance": None, "amendment": None})

    # --- content ----------------------------------------------------------------

    def test_current_ordinance_is_public_with_exactly_the_allowed_fields(self):
        oid = self._create(
            date_enacted=self.today - timedelta(days=30),
            rules=[
                self._rule(rule_label="No fishing", icon_key="no_fishing.png"),
                self._rule("penalty", "First offense", penalty_amount="5000.00", penalty_currency="USD"),
            ],
        )
        Ordinance.objects.filter(pk=oid).update(summary="SENTINEL-SUMMARY")
        OrdinanceRule.objects.filter(ordinance_id=oid).update(provenance={"note": "SENTINEL-PROVENANCE"}, scope="SENTINEL-SCOPE")
        for role, status in (("adoption", "unreviewed"), ("rejected_role", "rejected")):
            OrdinanceDate.objects.create(
                ordinance_date_id=uuid.uuid4(), ordinance_id=oid, date_role=role, date_value=self.today,
                verification_status=status, provenance={"note": "SENTINEL-DATE"},
            )
        body = self._get()
        self.assertEqual(set(body), TOP_KEYS)
        self.assertEqual((body["state"], body["amendment"]), ("current", None))
        self.assertEqual(set(body["ordinance"]), INSTRUMENT_KEYS)
        self.assertEqual(body["ordinance"]["number"], "1")
        self.assertIsNone(body["ordinance"]["effectivity_date"])
        self.assertEqual(body["ordinance"]["dates"], [{"role": "adoption", "date": self.today.isoformat()}])
        for rule in body["ordinance"]["rules"]:
            self.assertEqual(set(rule), RULE_KEYS)
        rules = {rule["type"]: rule for rule in body["ordinance"]["rules"]}
        self.assertEqual(rules["prohibited"]["icon_key"], "no_fishing.png")
        self.assertEqual(rules["prohibited"]["label"], "No fishing")
        self.assertEqual((rules["penalty"]["penalty_amount"], rules["penalty"]["penalty_currency"]), ("5000.00", "USD"))
        raw = self._raw().content.decode()
        self.assertNotIn("SENTINEL", raw)
        self.assertNotIn(str(self.admin.user_id), raw)
        self.assertNotIn("verification", raw)

    def test_only_public_rule_types_and_non_rejected_rules(self):
        types = ("permitted", "prohibited", "conditional", "exception", "penalty", "management", "governance", "other")
        oid = self._create(rules=[self._rule(kind, kind) for kind in types] + [self._rule(description="REJECTED")])
        OrdinanceRule.objects.filter(ordinance_id=oid, description="REJECTED").update(verification_status="rejected")
        rules = self._get()["ordinance"]["rules"]
        self.assertEqual({rule["description"] for rule in rules}, set(types[:5]))

    def test_empty_rule_set_is_current_and_not_none(self):
        self._create()
        body = self._get()
        self.assertEqual((body["state"], body["ordinance"]["rules"]), ("current", []))

    def test_shared_ordinance_shows_entire_mpa_rules_to_both_and_component_rules_only_to_their_own_mpa(self):
        oid = self._create(mpas=[self.mpa, self.other_mpa], rules=[self._rule(description="everywhere")])
        for description, component in (("here", self.component), ("there", self.other_component)):
            OrdinanceRule.objects.create(
                rule_id=uuid.uuid4(), ordinance_id=oid, spatial_component_id=component, rule_type="prohibited",
                description=description, verification_status="unreviewed", created_at=timezone.now(), updated_at=timezone.now(),
            )
        here = self._get()["ordinance"]["rules"]
        self.assertEqual({rule["description"] for rule in here}, {"everywhere", "here"})
        scoped = next(rule for rule in here if rule["scope_type"] == "component")
        self.assertEqual((scoped["component_id"], scoped["component_name"]), (str(self.component), "Component 118"))
        there = self._get(self.other_mpa)["ordinance"]["rules"]
        self.assertEqual({rule["description"] for rule in there}, {"everywhere", "there"})

    def test_rules_of_retired_or_unpublished_components_are_hidden(self):
        retired = self._component(self.mpa, 118.01, parent=self.component, width=0.01)
        draft = self._component(self.mpa, 118.03, boundary="draft", parent=self.component, width=0.01)
        oid = self._create()
        for component in (retired, draft):
            OrdinanceRule.objects.create(
                rule_id=uuid.uuid4(), ordinance_id=oid, spatial_component_id=component, rule_type="prohibited",
                description="hidden", verification_status="unreviewed", created_at=timezone.now(), updated_at=timezone.now(),
            )
        MpaSpatialComponent.objects.filter(pk=retired).update(
            status="retired", retired_at=timezone.now(), retired_by=self.admin, retirement_reason="test"
        )
        self.assertEqual(self._get()["ordinance"]["rules"], [])

    # --- legal states -----------------------------------------------------------

    def test_no_ordinance(self):
        self._assert_withheld("none")

    def test_repealed_and_replaced(self):
        base = self._create()
        self._layer(repeal_ordinance, base)
        self._assert_withheld("repealed")
        other = self._create("10", mpas=[self.other_mpa], rules=[self._rule(description="old")])
        self._layer(replace_ordinance, other, "11", mpas=[self.other_mpa], rules=[self._rule(description="new")])
        body = self._get(self.other_mpa)
        self.assertEqual((body["state"], body["ordinance"]["number"]), ("current", "11"))
        self.assertEqual([rule["description"] for rule in body["ordinance"]["rules"]], ["new"])

    def test_future_replacement_leaves_the_current_ordinance_in_force(self):
        base = self._create(rules=[self._rule(description="old")])
        self._layer(
            replace_ordinance, base, effective_date=self.today + timedelta(days=5), rules=[self._rule(description="new")]
        )
        body = self._get()
        self.assertEqual((body["state"], body["ordinance"]["number"]), ("current", "1"))
        self.assertEqual([rule["description"] for rule in body["ordinance"]["rules"]], ["old"])

    def test_future_effective_ordinance_shows_no_rules(self):
        self._create(effectivity_date=self.today + timedelta(days=1), rules=[self._rule()])
        body = self._get()
        self.assertEqual((body["state"], body["ordinance"]["rules"]), ("not_yet_effective", []))

    def test_effectivity_today_is_in_force(self):
        self._create(effectivity_date=self.today, rules=[self._rule()])
        self.assertEqual(self._get()["state"], "current")

    def test_amended_rules_are_separate_and_never_merged(self):
        base = self._create(rules=[self._rule(description="original")])
        self._layer(amend_ordinance, base, rules=[self._rule(description="amending")])
        body = self._get()
        self.assertEqual(body["state"], "amended")
        self.assertEqual([rule["description"] for rule in body["ordinance"]["rules"]], ["original"])
        self.assertEqual(body["amendment"]["number"], "2")
        self.assertEqual([rule["description"] for rule in body["amendment"]["rules"]], ["amending"])
        self.assertNotIn("SENTINEL", self._raw().content.decode())

    def test_amendment_that_fails_a_gate_makes_the_state_undetermined(self):
        base = self._create()
        amendment = self._layer(amend_ordinance, base)
        retire_ordinance(ordinance_id=amendment, actor=self.admin, reason="SENTINEL")
        self._assert_withheld("undetermined")
        reactivate_ordinance(ordinance_id=amendment, actor=self.admin)
        self.assertEqual(self._get()["state"], "amended")
        Ordinance.objects.filter(pk=amendment).update(effectivity_date=self.today + timedelta(days=3))
        self._assert_withheld("undetermined")

    def test_retired_ordinance_is_not_disclosed(self):
        oid = self._create(rules=[self._rule()])
        retire_ordinance(ordinance_id=oid, actor=self.admin, reason="SENTINEL")
        self._assert_withheld("not_disclosed")

    def test_ambiguous_resolution_and_unexplained_terminal_status_are_undetermined(self):
        base = self._create()
        for number in ("2", "3"):
            self._layer(amend_ordinance, base, number)
        # Two amendments with the same effective date and no instrument date cannot be ordered.
        self._assert_withheld("undetermined")
        row = {
            "ordinance_id": uuid.uuid4(), "lifecycle_status": "active", "legal_status": "repealed", "effectivity_date": None,
        }
        resolution = {
            "state": "current", "current_ordinance_id": row["ordinance_id"], "latest_amendment_context": None,
            "scheduled_relationships": [],
        }
        from apps.domain.services.public_ordinances import _project

        result = _project(resolution, {row["ordinance_id"]: row}, {}, {}, {}, self.today)
        self.assertEqual(result["state"], "undetermined")

    # --- access -----------------------------------------------------------------

    def test_unpublished_archived_and_unknown_mpas_are_indistinguishable(self):
        self._create(mpas=[self.hidden_mpa])
        Mpa.objects.filter(pk=self.other_mpa).update(
            status="archived", archived_at=timezone.now(), archived_by=self.admin, archive_reason="test"
        )
        bodies = set()
        for mpa_id in (self.hidden_mpa, self.other_mpa, uuid.uuid4()):
            cache.clear()
            response = self._raw(mpa_id)
            self.assertEqual(response.status_code, 404)
            bodies.add(response.content)
        self.assertEqual(len(bodies), 1)

    def test_setting_hides_legal_information_at_once(self):
        self._create(rules=[self._rule()])
        self.assertEqual(self._get()["state"], "current")
        with patch.object(
            views, "get_public_system_settings", return_value={"publicMap": {"showOrdinanceInformation": False}}
        ):
            self.assertEqual(
                self._get(fresh=False), {"state": "not_disclosed", "ordinance": None, "amendment": None}
            )

    def test_read_only_and_no_access_to_operational_or_research_endpoints(self):
        oid = self._create()
        path = f"/api/v1/public/mpas/{self.mpa}/ordinance/"
        for method in ("post", "put", "patch", "delete"):
            self.assertEqual(getattr(self.client, method)(path, {}, format="json").status_code, 405)
        for operational in ("/api/v1/ordinances/", f"/api/v1/ordinances/{oid}/", f"/api/v1/ordinances/{oid}/rules/"):
            self.assertEqual(self.client.get(operational).status_code, 401)
        self.assertEqual(self.client.get("/api/v1/research/ordinances/").status_code, 401)
        token = issue_research_client(
            actor=self.admin, name="t", organization="t", contact_email="t@example.invalid", purpose="t",
            scopes=["mpas:read"], expires_at=None,
        ).token
        anonymous = self._raw().json()
        with_token = self.client.get(path, HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual((with_token.status_code, with_token.json()), (200, anonymous))
        denied = self.client.get("/api/v1/research/ordinances/", HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual(denied.status_code, 403)

    def test_public_mpa_payload_has_no_legal_fields(self):
        self._create(rules=[self._rule()])
        cache.clear()
        rows = self.client.get("/api/v1/public/mpas/").json()
        self.assertEqual(
            set(rows[0]),
            {
                "id", "name", "mpa_type", "barangay", "status", "date_established", "public_description",
                "public_history", "area_ha", "declared_area_ha", "geometry", "spatial_components",
            },
        )

    def test_response_is_never_browser_cacheable(self):
        self._create()
        self._get()
        self.assertEqual(self._raw()["Cache-Control"], "private, no-store")
        self.assertEqual(self._raw(uuid.uuid4())["Cache-Control"], "private, no-store")

    # --- cache ------------------------------------------------------------------

    def test_projection_uses_a_fixed_number_of_queries(self):
        self._create(rules=[self._rule()])
        with self.assertNumQueries(6):
            views.project_public_ordinances(
                [{"id": str(mpa_id), "spatial_components": []} for mpa_id in (self.mpa, self.other_mpa)]
            )

    def test_committed_write_is_visible_on_the_next_request(self):
        with self.captureOnCommitCallbacks(execute=True):
            oid = self._create(rules=[self._rule(description="one")])
        self.assertEqual(self._get()["state"], "current")
        with self.captureOnCommitCallbacks(execute=True):
            retire_ordinance(ordinance_id=oid, actor=self.admin, reason="test")
        self.assertEqual(self._get(fresh=False)["state"], "not_disclosed")
        with self.captureOnCommitCallbacks(execute=True):
            reactivate_ordinance(ordinance_id=oid, actor=self.admin)
        self.assertEqual(self._get(fresh=False)["state"], "current")

    def test_every_ordinance_writer_schedules_the_refresh(self):
        def scheduled(label, command):
            with patch(INVALIDATE) as invalidate:
                result = command()
            invalidate.assert_called_once_with(PUBLIC_MPA_LEGAL_CACHE_KEY)
            return result

        base = scheduled("create", lambda: self._create())
        rule = OrdinanceRule.objects.create(
            rule_id=uuid.uuid4(), ordinance_id=base, rule_type="prohibited", description="x",
            verification_status="unreviewed", created_at=timezone.now(), updated_at=timezone.now(),
        )
        scheduled("correct", lambda: correct_ordinance(
            ordinance_id=base, actor=self.admin, correction_reason="fix", source_reference="ref",
            rules=[{"rule_id": rule.rule_id, "description": "y"}],
        ))
        scheduled("amend", lambda: self._layer(amend_ordinance, base, "2"))
        scheduled("retire", lambda: retire_ordinance(ordinance_id=base, actor=self.admin, reason="r"))
        scheduled("reactivate", lambda: reactivate_ordinance(ordinance_id=base, actor=self.admin))
        scheduled("replace", lambda: self._layer(replace_ordinance, base, "3"))
        other = self._create("20", mpas=[self.other_mpa])
        scheduled("repeal", lambda: self._layer(repeal_ordinance, other, "21", mpas=[self.other_mpa]))
        lone = create_ordinance(
            actor=self.admin, metadata={"ordinance_number": "30", "title": "T", "issuing_body": "C"}, mpa_associations=[]
        ).ordinance_id
        scheduled("delete", lambda: delete_ordinance(ordinance_id=lone, actor=self.admin, reason="test"))
        linked = create_ordinance(
            actor=self.admin, metadata={"ordinance_number": "31", "title": "T", "issuing_body": "C"}, mpa_associations=[]
        ).ordinance_id
        scheduled("manual link", lambda: associate_ordinance_with_mpa_from_manual_entry(
            ordinance_id=linked, mpa_id=self.hidden_mpa, actor=self.admin
        ))
        scheduled("force delete", lambda: force_delete_ordinance(ordinance_id=linked, actor=self.admin, reason="test"))

    def test_rolled_back_write_and_pending_proposal_refresh_nothing_but_approval_does(self):
        with self.captureOnCommitCallbacks() as callbacks:
            try:
                with transaction.atomic():
                    self._create("40")
                    raise RuntimeError("rollback")
            except RuntimeError:
                pass
        self.assertEqual(callbacks, [])

        payload = self._payload("41")
        payload["mpa_associations"][0]["mpa_id"] = str(self.mpa)
        with self.captureOnCommitCallbacks(execute=True):
            request = submit_approval_request(
                requester=self.staff, request_type="ordinance", action="create", proposed_payload=payload, reason="test"
            )
        self._assert_withheld("none")
        with self.captureOnCommitCallbacks(execute=True):
            approve_request(request.approval_request_id, self.admin)
        self.assertEqual(self._get(fresh=False)["state"], "current")
