"""Custom icons under real concurrency: no broken, archived or misleading reference in either order, and no deadlock.

Committed transactions in separate connections on the isolated test_ database. Ordering comes from PostgreSQL's own lock information
(``Worker.blocked_by``), never from delays.
"""

import dataclasses
import threading
import uuid

from django.core.cache import cache
from django.db import connection, transaction
from django.test import SimpleTestCase
from django.utils import timezone

from apps.api.test_activity_icons import DATABASE_TESTS, png
from apps.domain.models import ActivityIcon, ApprovalRequest, OrdinanceRule, Role, User
from apps.domain.services import activity_icons as icons
from apps.domain.services.approvals import approve_request, proposals, submit_approval_request
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.ordinance_commands import correct_ordinance, create_ordinance
from apps.identity.test_login_consistency import WAIT, Worker, backend_pid


def outcome(command):
    try:
        command()
        return "ok"
    except icons.ActivityIconConflict as exc:
        return exc.code
    except DomainValidationError as exc:
        return exc.result.errors[0].code


@DATABASE_TESTS
class IconConcurrencyTests(SimpleTestCase):
    databases = {"default"}

    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        self._cleanup()
        self.addCleanup(self._cleanup)
        self.admin, self.staff = self.user("admin"), self.user("staff")
        self.mpa_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, 'ICC MPA', 'marine sanctuary', 'active')", [self.mpa_id])

    @staticmethod
    def _cleanup():
        with connection.cursor() as c:
            c.execute("SELECT user_id FROM users WHERE email LIKE 'icc-%@example.invalid'")
            ids = [row[0] for row in c.fetchall()]
            c.execute("SELECT ordinance_id FROM ordinances WHERE ordinance_number LIKE 'ICC-%'")
            ords = [row[0] for row in c.fetchall()]
            c.execute("SELECT approval_request_id FROM approval_requests WHERE requester_id = ANY(%s)", [ids])
            requests = [row[0] for row in c.fetchall()]
            c.execute("DELETE FROM notifications WHERE recipient_user_id = ANY(%s) OR request_id = ANY(%s)", [ids, requests])
            c.execute("DELETE FROM audit_logs WHERE actor_user_id = ANY(%s) OR ordinance_id = ANY(%s) OR approval_request_id = ANY(%s)", [ids, ords, requests])
            # A finalized request cannot be hard-deleted; reset it to pending first (as ApprovalConcurrencyTests does).
            c.execute("UPDATE approval_requests SET status = 'pending', reviewer_id = NULL, reviewed_at = NULL, result_ordinance_id = NULL, "
                      "approved_snapshot = NULL WHERE approval_request_id = ANY(%s)", [requests])
            c.execute("DELETE FROM approval_requests WHERE approval_request_id = ANY(%s)", [requests])
            for table in ("ordinance_rules", "ordinance_mpas", "ordinances"):
                c.execute(f"DELETE FROM {table} WHERE ordinance_id = ANY(%s)", [ords])
            c.execute("DELETE FROM activity_icons WHERE created_by = ANY(%s) OR name LIKE 'ICC %%'", [ids])
            c.execute("DELETE FROM mpas WHERE name = 'ICC MPA'")
            c.execute("DELETE FROM users WHERE user_id = ANY(%s)", [ids])

    def user(self, role):
        now = timezone.now()
        return User.objects.create(user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"icc-{uuid.uuid4().hex[:10]}@example.invalid",
                                   display_name="ICC", status="active", created_at=now, updated_at=now)

    def icon(self, seed=1, category="allowed"):
        return icons.create_icon(actor=self.admin, name=f"ICC {uuid.uuid4().hex[:8]}", category=category, image=png(seed))

    def key(self, icon):
        return icons.custom_icon_key(icon.pk)

    def payload(self, *keys):
        return {
            "metadata": {"ordinance_number": f"ICC-{uuid.uuid4().hex[:8]}", "title": "T", "issuing_body": "B"},
            "mpa_associations": [{"mpa_id": self.mpa_id, "relationship_scope": "applicable", "is_primary": False}],
            "rules": [{"rule_type": "permitted", "rule_label": "L", "description": "D", "scope_type": "entire_mpa", "icon_key": key} for key in keys],
        }

    def assign(self, *list_of_icons):
        return create_ordinance(actor=self.admin, **self.payload(*map(self.key, list_of_icons)))

    def submit(self, icon):
        payload = self.payload(self.key(icon))
        payload["mpa_associations"][0]["mpa_id"] = str(self.mpa_id)
        return submit_approval_request(requester=self.staff, request_type="ordinance", action="create", proposed_payload=payload, reason="R")

    def delete(self, icon):
        icons.delete_icon(actor=self.admin, icon_id=icon.pk)

    def archive(self, icon):
        icons.set_icon_active(actor=self.admin, icon_id=icon.pk, is_active=False)

    def recategorize(self, icon):
        icons.update_icon(actor=self.admin, icon_id=icon.pk, category="prohibited")

    def ordered(self, first, second):
        """Run `first` uncommitted, start `second`, require that it waits, then commit `first`. Returns second's outcome."""
        applied, commit = threading.Event(), threading.Event()

        def hold():
            with transaction.atomic():
                first()
                applied.set()
                commit.wait(WAIT)

        one = Worker(hold)
        self.assertTrue(applied.wait(WAIT), one.error)
        two = Worker(lambda: outcome(second))
        waited = two.blocked_by(one.pid)
        commit.set()
        one.finish()
        result = two.finish()
        self.assertTrue(waited, "the second operation must wait for the first")
        return result

    def assert_consistent(self):
        with connection.cursor() as c:
            c.execute("SELECT count(*) FROM ordinance_rules r LEFT JOIN activity_icons i ON i.activity_icon_id = r.custom_icon_id "
                      "WHERE r.icon_key LIKE 'custom:%%' AND (i.activity_icon_id IS NULL OR (i.category = 'allowed') <> (r.rule_type = 'permitted'))")
            self.assertEqual(c.fetchone()[0], 0, "broken or misleading reference")

    # ------------------------------------------------------------------ writers and management, both orders
    def test_reference_first_then_management(self):
        for number, (manage, expected) in enumerate(((self.delete, "icon_in_use"), (self.recategorize, "icon_category_in_use"), (self.archive, "ok"))):
            icon = self.icon(10 + number)
            self.assertEqual(self.ordered(lambda: self.assign(icon), lambda: manage(icon)), expected)
            self.assertEqual(OrdinanceRule.objects.filter(icon_key=self.key(icon)).count(), 1)
        self.assert_consistent()

    def test_management_first_then_reference(self):
        for number, (manage, expected) in enumerate(((self.delete, "rule_icon_invalid"), (self.recategorize, "rule_icon_category_mismatch"), (self.archive, "rule_icon_archived"))):
            icon = self.icon(20 + number)
            self.assertEqual(self.ordered(lambda: manage(icon), lambda: self.assign(icon)), expected)
            self.assertEqual(OrdinanceRule.objects.filter(icon_key=self.key(icon)).count(), 0)
        self.assert_consistent()

    def test_correction_and_deletion_both_orders(self):
        for delete_first in (False, True):
            icon, ordinance = self.icon(30 + delete_first), self.assign()
            rule = OrdinanceRule.objects.create(rule_id=uuid.uuid4(), ordinance_id=ordinance.ordinance_id, rule_type="permitted", rule_label="L", description="D",
                                                verification_status="unreviewed", created_at=timezone.now(), updated_at=timezone.now())
            correct = lambda: correct_ordinance(ordinance_id=ordinance.ordinance_id, actor=self.admin, correction_reason="F", source_reference="S",
                                                rules=[{"rule_id": rule.rule_id, "icon_key": self.key(icon)}])
            delete = lambda: self.delete(icon)
            result = self.ordered(delete, correct) if delete_first else self.ordered(correct, delete)
            self.assertEqual(result, "rule_icon_invalid" if delete_first else "icon_in_use")
        self.assert_consistent()

    # ------------------------------------------------------------------ proposals
    def test_submission_and_management_both_orders(self):
        for number, (manage, submit_first, manage_first) in enumerate((
            (self.delete, "icon_in_use", "rule_icon_invalid"), (self.recategorize, "icon_category_in_use", "rule_icon_category_mismatch"))):
            icon = self.icon(40 + number)
            self.assertEqual(self.ordered(lambda: self.submit(icon), lambda: manage(icon)), submit_first)
            other = self.icon(45 + number)
            self.assertEqual(self.ordered(lambda: manage(other), lambda: self.submit(other)), manage_first)
        self.assertEqual(ApprovalRequest.objects.filter(requester_id=self.staff.pk).count(), 2)

    def test_an_icon_stays_locked_between_the_submission_dry_run_and_the_stored_request(self):
        """The dry run rolls its savepoint back, which would release a lock taken inside it."""
        icon, state = self.icon(50), {}
        operation = proposals.get_proposal_operation("ordinance", "create")

        def preflight(**kwargs):
            operation.preflight(**kwargs)
            state["worker"] = Worker(lambda: outcome(lambda: self.delete(icon)))
            state["waited"] = state["worker"].blocked_by(backend_pid())

        with proposals.overridden_proposal_operation(dataclasses.replace(operation, preflight=preflight)):
            self.submit(icon)
        self.assertEqual((state["waited"], state["worker"].finish()), (True, "icon_in_use"))

    def test_approval_and_management_both_orders(self):
        icon = self.icon(60)
        request = self.submit(icon)
        self.assertEqual(self.ordered(lambda: approve_request(request.pk, self.admin), lambda: self.delete(icon)), "icon_in_use")
        other = self.icon(61)
        second = self.submit(other)
        self.assertEqual(self.ordered(lambda: self.archive(other), lambda: approve_request(second.pk, self.admin)), "rule_icon_archived")
        second.refresh_from_db()
        self.assertEqual(second.status, "pending")
        self.assert_consistent()

    # ------------------------------------------------------------------ management operations
    def race(self, *commands):
        barrier = threading.Barrier(len(commands))

        def run(command):
            barrier.wait(WAIT)
            return outcome(command)

        workers = [Worker(lambda command=command: run(command)) for command in commands]
        return sorted(worker.finish() for worker in workers)

    def create(self, name, seed):
        return lambda: icons.create_icon(actor=self.admin, name=name, category="allowed", image=png(seed))

    def test_concurrent_duplicates_create_one_icon(self):
        self.assertEqual(self.race(*(self.create("ICC Same", 70 + n) for n in range(4))), ["icon_name_duplicate"] * 3 + ["ok"])
        self.assertEqual(self.race(*(self.create(f"ICC Image {n}", 80) for n in range(4))), ["icon_image_duplicate"] * 3 + ["ok"])

    def test_concurrent_creation_never_exceeds_the_limit(self):
        with connection.cursor() as c:
            c.execute("SELECT count(*) FROM activity_icons")
            self.assertEqual(c.fetchone()[0], 0)
            c.execute("INSERT INTO activity_icons (name, category, image, image_sha256, width, height) SELECT 'ICC fill ' || n, 'prohibited', b, encode(sha256(b), 'hex'), 1, 1 "
                      "FROM (SELECT n, '\\x89504e470d0a1a0a'::bytea || sha256(n::text::bytea) || sha256(('x' || n)::bytea) AS b FROM generate_series(1, 198) n) t")
        self.assertEqual(self.race(*(self.create(f"ICC Cap {n}", 90 + n) for n in range(5))), ["icon_limit_reached"] * 3 + ["ok"] * 2)
        self.assertEqual(ActivityIcon.objects.count(), 200)

    def test_concurrent_renames_to_one_name(self):
        first, second = self.icon(100), self.icon(101)
        rename = lambda icon: lambda: icons.update_icon(actor=self.admin, icon_id=icon.pk, name="ICC Target")
        self.assertEqual(self.race(rename(first), rename(second)), ["icon_name_duplicate", "ok"])

    def test_concurrent_deletes(self):
        icon = self.icon(110)

        def delete():
            try:
                self.delete(icon)
            except icons.ActivityIconMissing as exc:
                raise icons.ActivityIconConflict("missing", "missing") from exc

        self.assertEqual(self.race(delete, delete, delete), ["missing", "missing", "ok"])

    def test_two_management_operations_on_one_icon_are_serialized(self):
        icon = self.icon(120)
        self.assertEqual(self.ordered(lambda: self.archive(icon), lambda: icons.update_icon(actor=self.admin, icon_id=icon.pk, name="ICC Renamed")), "ok")
        icon.refresh_from_db()
        self.assertEqual((icon.is_active, icon.name), (False, "ICC Renamed"))

    def test_unsynchronized_mix_never_deadlocks_or_breaks_a_reference(self):
        allowed = {"ok", "icon_in_use", "icon_category_in_use", "rule_icon_invalid", "rule_icon_archived", "rule_icon_category_mismatch"}
        for number in range(5):
            a, b = self.icon(200 + 2 * number), self.icon(201 + 2 * number)
            request = self.submit(a)
            results = self.race(lambda: self.assign(a, b), lambda: self.assign(b, a), lambda: self.submit(b), lambda: self.archive(a), lambda: self.delete(b),
                                lambda: self.recategorize(a), lambda: approve_request(request.pk, self.admin))
            self.assertLessEqual(set(results), allowed)
            self.assert_consistent()
