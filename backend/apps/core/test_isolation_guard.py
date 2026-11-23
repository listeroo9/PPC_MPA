"""Tests for the test-database isolation guard (apps/core/test_database_guard.py).

Nothing here may reach a real database: every connection attempt uses an unroutable TEST-NET host and a
short timeout, so even a missing guard could not connect to ``ppc_mpa``.
"""

import os
import unittest
from unittest.mock import patch

import psycopg
from django.test import SimpleTestCase

from .test_database_guard import (
    UnsafeTestDatabaseError,
    connection_guard_installed,
    database_name_is_allowed,
    install_connection_guard,
    remove_connection_guard,
)
from .test_runner import AuthoritativeSchemaDiscoverRunner

UNROUTABLE = {"host": "192.0.2.1", "connect_timeout": 1}


class ConnectionGuardTests(SimpleTestCase):
    def test_allowed_and_refused_names(self):
        for name in ("test_ppc_mpa", "test_anything", "postgres"):
            self.assertTrue(database_name_is_allowed(name), name)
        for name in ("ppc_mpa", "ppc_mpa_test", "template1", "", None):
            self.assertFalse(database_name_is_allowed(name), name)

    def test_guard_is_active_during_a_runner_test_run(self):
        self.assertTrue(connection_guard_installed(), "the runner must install the guard")

    def test_non_test_databases_are_refused_before_any_connection_attempt(self):
        self.assertTrue(connection_guard_installed())
        attempts = (
            lambda: psycopg.connect(dbname="ppc_mpa", **UNROUTABLE),
            lambda: psycopg.connect("dbname=ppc_mpa host=192.0.2.1 connect_timeout=1"),
            lambda: psycopg.connect(**UNROUTABLE),  # target unknown -> refused (fail closed)
            lambda: psycopg.Connection.connect(dbname="ppc_mpa", **UNROUTABLE),
        )
        for attempt in attempts:
            with self.assertRaises(UnsafeTestDatabaseError):
                attempt()

    def test_test_databases_pass_through_to_the_real_connect(self):
        self.assertTrue(connection_guard_installed())
        # The wrapper must forward allowed targets; the unroutable host then fails normally.
        with self.assertRaises(psycopg.OperationalError):
            psycopg.connect(dbname="test_ppc_mpa", **UNROUTABLE)

    def test_install_and_remove_are_idempotent_and_restore_the_originals(self):
        remove_connection_guard()
        try:
            self.assertFalse(connection_guard_installed())
            original = psycopg.connect
            install_connection_guard()
            install_connection_guard()
            self.assertIsNot(psycopg.connect, original)
            remove_connection_guard()
            self.assertIs(psycopg.connect, original)
        finally:
            install_connection_guard()  # leave the run protected
        self.assertTrue(connection_guard_installed())


class RunnerProvisioningTests(SimpleTestCase):
    def test_default_database_is_always_provisioned_when_database_tests_are_enabled(self):
        suite = unittest.TestSuite()  # declares no databases, like a plain unittest.TestCase selection
        runner = AuthoritativeSchemaDiscoverRunner()
        with patch.dict(os.environ, {"RUN_DATABASE_TESTS": "true"}):
            self.assertIn("default", runner.get_databases(suite))
        with patch.dict(os.environ, {"RUN_DATABASE_TESTS": ""}):
            self.assertNotIn("default", runner.get_databases(suite))
