"""Phase 3E-1B: database-level verification of migration 017 (protected authority foundation).

Concurrency here uses SEPARATE real PostgreSQL connections to the disposable ``test_`` database (never
sequential stand-ins). Fixtures are committed on those connections and removed afterwards; ``TRUNCATE``
is used for the append-only authority tables because their row triggers (correctly) refuse DELETE.

Run (isolated test database only):

    $env:RUN_DATABASE_TESTS="true"
    python manage.py test apps.domain.test_authority_schema --noinput
"""

import os
import threading
import unittest
import uuid
from datetime import timedelta

import psycopg
from django.db import connection
from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from apps.domain.models import AuthorityRequest, ProtectedAuthorityHolder, Role, User
from apps.identity.account_services import _domain_user_references

ENABLED = os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"}
SKIP_REASON = "Set RUN_DATABASE_TESTS=true with the isolated test database."
BLOCK_SECONDS = 1.5


def _connect():
    settings_dict = connection.settings_dict
    name = str(settings_dict["NAME"])
    assert name.startswith("test_"), "Refusing to run authority concurrency tests outside a test_ database."
    conn = psycopg.connect(
        dbname=name,
        user=settings_dict["USER"],
        password=settings_dict["PASSWORD"],
        host=settings_dict["HOST"] or "127.0.0.1",
        port=settings_dict["PORT"] or 5432,
        autocommit=False,
    )
    with conn.cursor() as cursor:
        cursor.execute("SET lock_timeout = '15s'")
    conn.commit()
    return conn


@unittest.skipUnless(ENABLED, SKIP_REASON)
class AuthorityConcurrencyTests(SimpleTestCase):
    # `databases` makes the runner create the disposable test_ database; plain unittest.TestCase classes
    # do NOT, and would silently run against the configured real database.
    databases = {"default"}

    def setUp(self):
        self.admin = _connect()
        self.open_connections = [self.admin]
        self.user_ids = []
        self._truncate()

    def tearDown(self):
        for conn in self.open_connections:
            try:
                conn.rollback()
            except Exception:  # noqa: BLE001 - best-effort cleanup of test connections
                pass
        try:
            self.admin.rollback()
            self._truncate()
            with self.admin.cursor() as cursor:
                if self.user_ids:
                    cursor.execute("DELETE FROM users WHERE user_id = ANY(%s)", (self.user_ids,))
            self.admin.commit()
        finally:
            for conn in self.open_connections:
                conn.close()

    def _connection(self):
        conn = _connect()
        self.open_connections.append(conn)
        return conn

    def _truncate(self):
        with self.admin.cursor() as cursor:
            cursor.execute("TRUNCATE protected_authority_holders, authority_requests")
        self.admin.commit()

    def _user(self, role="admin", status="active"):
        with self.admin.cursor() as cursor:
            cursor.execute(
                "INSERT INTO users (role_id, email, display_name, status) "
                "SELECT role_id, %s, 'Authority Test', %s::user_status FROM roles WHERE role_code = %s "
                "RETURNING user_id",
                (f"authority-{uuid.uuid4().hex}@example.invalid", status, role),
            )
            user_id = cursor.fetchone()[0]
        self.admin.commit()
        self.user_ids.append(user_id)
        return user_id

    def _active_holder(self, user_id, how="transfer", granted_by=None):
        with self.admin.cursor() as cursor:
            cursor.execute(
                "INSERT INTO protected_authority_holders (user_id, granted_how, granted_by) "
                "VALUES (%s, %s, %s) RETURNING holder_id",
                (user_id, how, granted_by),
            )
            holder_id = cursor.fetchone()[0]
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'active', activated_at = now(), "
                "totp_enrolled_at = now(), totp_secret_enc = %s WHERE holder_id = %s",
                (b"\x01", holder_id),
            )
        self.admin.commit()
        return holder_id

    def _two_holders(self):
        a = self._user()
        b = self._user()
        holder_a = self._active_holder(a, how="bootstrap")
        holder_b = self._active_holder(b, how="transfer", granted_by=a)
        return holder_a, holder_b

    def _active_count(self):
        with self.admin.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM protected_authority_holders WHERE status = 'active'")
            count = cursor.fetchone()[0]
        self.admin.commit()
        return count

    @staticmethod
    def _revoke(conn, holder_id):
        with conn.cursor() as cursor:
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'revoked', revoked_at = now(), "
                "revoke_reason = 'concurrency test' WHERE holder_id = %s",
                (holder_id,),
            )

    @staticmethod
    def _in_thread(function):
        outcome = {}

        def runner():
            try:
                function()
                outcome["result"] = "ok"
            except Exception as error:  # noqa: BLE001 - the test inspects the exception type
                outcome["result"] = error

        thread = threading.Thread(target=runner, daemon=True)
        thread.start()
        return thread, outcome

    # ------------------------------------------------------------------ last holder
    def test_simultaneous_revokes_of_separate_holders_leave_exactly_one_active(self):
        for _round in range(6):
            holder_a, holder_b = self._two_holders()
            tx1, tx2 = self._connection(), self._connection()
            self._revoke(tx1, holder_b)  # each transaction sees the OTHER holder still active
            self._revoke(tx2, holder_a)
            barrier = threading.Barrier(2)

            def committer(conn):
                def commit():
                    barrier.wait(timeout=10)
                    conn.commit()
                return commit

            thread1, out1 = self._in_thread(committer(tx1))
            thread2, out2 = self._in_thread(committer(tx2))
            thread1.join(timeout=20)
            thread2.join(timeout=20)
            self.assertFalse(thread1.is_alive() or thread2.is_alive(), "commit hung")
            outcomes = [out1["result"], out2["result"]]
            successes = [item for item in outcomes if item == "ok"]
            failures = [item for item in outcomes if item != "ok"]
            self.assertEqual(len(successes), 1, outcomes)
            self.assertIsInstance(failures[0], psycopg.errors.RestrictViolation, outcomes)
            for conn in (tx1, tx2):
                conn.rollback()
            self.assertEqual(self._active_count(), 1)
            self._truncate()

    def test_without_the_advisory_lock_the_same_race_leaves_zero_holders(self):
        """Control: proves the race is real and that the lock is what prevents it."""
        with self.admin.cursor() as cursor:
            cursor.execute("SELECT pg_get_functiondef('authority_last_holder_check()'::regprocedure)")
            original = cursor.fetchone()[0]
        self.admin.commit()
        lock_free = original.replace("PERFORM authority_serialize();", "-- lock removed for the control")
        self.assertNotEqual(original, lock_free)
        try:
            with self.admin.cursor() as cursor:
                cursor.execute(lock_free)
            self.admin.commit()
            holder_a, holder_b = self._two_holders()
            tx1, tx2 = self._connection(), self._connection()
            self._revoke(tx1, holder_b)
            self._revoke(tx2, holder_a)
            for conn in (tx1, tx2):
                with conn.cursor() as cursor:
                    cursor.execute("SET CONSTRAINTS ALL IMMEDIATE")  # each check passes in its own snapshot
            tx1.commit()
            tx2.commit()
            self.assertEqual(self._active_count(), 0, "control: write skew should have emptied the holders")
        finally:
            with self.admin.cursor() as cursor:
                cursor.execute(original)
            self.admin.commit()
            self._truncate()

    def test_second_transaction_waits_for_the_first_then_is_refused(self):
        holder_a, holder_b = self._two_holders()
        tx1, tx2 = self._connection(), self._connection()
        self._revoke(tx1, holder_b)
        self._revoke(tx2, holder_a)
        with tx1.cursor() as cursor:
            cursor.execute("SET CONSTRAINTS ALL IMMEDIATE")  # tx1 passes its check and now holds the lock

        def second_check():
            with tx2.cursor() as cursor:
                cursor.execute("SET CONSTRAINTS ALL IMMEDIATE")

        thread, outcome = self._in_thread(second_check)
        thread.join(timeout=BLOCK_SECONDS)
        self.assertTrue(thread.is_alive(), "the second check must wait for the first transaction")
        tx1.commit()
        thread.join(timeout=20)
        self.assertFalse(thread.is_alive())
        self.assertIsInstance(outcome["result"], psycopg.errors.RestrictViolation)
        tx2.rollback()
        self.assertEqual(self._active_count(), 1)

    def test_add_before_remove_transfer_commits_in_one_transaction(self):
        a = self._user()
        b = self._user()
        holder_a = self._active_holder(a, how="bootstrap")
        tx = self._connection()
        with tx.cursor() as cursor:
            cursor.execute(
                "INSERT INTO protected_authority_holders (user_id, granted_how, granted_by) "
                "VALUES (%s, 'transfer', %s) RETURNING holder_id",
                (b, a),
            )
            holder_b = cursor.fetchone()[0]
        self._revoke(tx, holder_a)  # revoke first: successor still pending, so commit must be refused
        with self.assertRaises(psycopg.errors.RestrictViolation):
            tx.commit()
        tx.rollback()
        self.assertEqual(self._active_count(), 1)

        tx = self._connection()
        with tx.cursor() as cursor:
            cursor.execute(
                "INSERT INTO protected_authority_holders (user_id, granted_how, granted_by) "
                "VALUES (%s, 'transfer', %s) RETURNING holder_id",
                (b, a),
            )
            holder_b = cursor.fetchone()[0]
            cursor.execute(
                "UPDATE protected_authority_holders SET status = 'active', activated_at = now(), "
                "totp_enrolled_at = now(), totp_secret_enc = %s WHERE holder_id = %s",
                (b"\x02", holder_b),
            )
        self._revoke(tx, holder_a)
        tx.commit()
        self.assertEqual(self._active_count(), 1)

    # ------------------------------------------------------------------ holder vs user races
    def test_holder_assignment_waits_for_an_in_flight_suspension_then_is_refused(self):
        user = self._user()
        tx1, tx2 = self._connection(), self._connection()
        with tx1.cursor() as cursor:
            cursor.execute("UPDATE users SET status = 'suspended' WHERE user_id = %s", (user,))

        def assign():
            with tx2.cursor() as cursor:
                cursor.execute(
                    "INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (%s, 'bootstrap')",
                    (user,),
                )

        thread, outcome = self._in_thread(assign)
        thread.join(timeout=BLOCK_SECONDS)
        self.assertTrue(thread.is_alive(), "the assignment must wait for the suspension transaction")
        tx1.commit()
        thread.join(timeout=20)
        self.assertIsInstance(outcome["result"], psycopg.errors.CheckViolation)
        tx2.rollback()

    def test_suspension_waits_for_an_in_flight_assignment_then_is_refused(self):
        user = self._user()
        tx1, tx2 = self._connection(), self._connection()
        with tx1.cursor() as cursor:
            cursor.execute(
                "INSERT INTO protected_authority_holders (user_id, granted_how) VALUES (%s, 'bootstrap')",
                (user,),
            )

        def suspend():
            with tx2.cursor() as cursor:
                cursor.execute("UPDATE users SET status = 'suspended' WHERE user_id = %s", (user,))

        thread, outcome = self._in_thread(suspend)
        thread.join(timeout=BLOCK_SECONDS)
        self.assertTrue(thread.is_alive(), "the suspension must wait for the assignment transaction")
        tx1.commit()
        thread.join(timeout=20)
        self.assertIsInstance(outcome["result"], psycopg.errors.RestrictViolation)
        tx2.rollback()
        with self.admin.cursor() as cursor:
            cursor.execute("SELECT status FROM users WHERE user_id = %s", (user,))
            self.assertEqual(cursor.fetchone()[0], "active")
        self.admin.commit()


@unittest.skipUnless(ENABLED, SKIP_REASON)
class AuthorityModelMappingTests(TestCase):
    def test_models_round_trip_and_account_deletion_sees_authority_history(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        now = timezone.now()
        admin = User.objects.create(
            user_id=uuid.uuid4(),
            role=Role.objects.get(role_code="admin"),
            email=f"authority-model-{uuid.uuid4().hex}@example.invalid",
            display_name="Authority Model",
            status="active",
            created_at=now,
            updated_at=now,
        )
        holder = ProtectedAuthorityHolder.objects.create(
            holder_id=uuid.uuid4(),
            user=admin,
            status="pending_enrollment",
            granted_how="bootstrap",
            granted_at=now,
            created_at=now,
            updated_at=now,
        )
        self.assertEqual(ProtectedAuthorityHolder.objects.get(pk=holder.pk).user_id, admin.user_id)
        request = AuthorityRequest.objects.create(
            request_id=uuid.uuid4(),
            kind="recovery",
            subject_user=admin,
            state="proposed",
            expires_at=now + timedelta(days=3),
            created_at=now,
            updated_at=now,
        )
        self.assertEqual(AuthorityRequest.objects.get(pk=request.pk).kind, "recovery")
        # Existing permanent-deletion safeguard treats authority history as domain history.
        references = _domain_user_references(admin.user_id)
        self.assertIn("protected_authority_holders.user", references)
        self.assertIn("authority_requests.subject_user", references)
