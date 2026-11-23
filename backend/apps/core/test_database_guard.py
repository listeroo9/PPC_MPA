"""Fail-closed guard that keeps the test run away from every non-disposable database.

Why this exists: Django's test runner provisions the ``test_`` database only when some selected test
declares ``databases``. A selection made only of plain ``unittest.TestCase`` classes declares nothing,
so no ``test_`` database was created and those tests silently used the configured real database.

The guard wraps ``psycopg``'s connection entry points for the lifetime of a test run
(``AuthoritativeSchemaDiscoverRunner`` installs and removes it). A connection is allowed only when its
database name starts with ``test_`` or is the ``postgres`` maintenance database that Django itself uses to
create and drop the test database. Everything else, including connections whose target cannot be
determined, is refused BEFORE any network or database access. It covers Django's own connections and any
extra connections a test opens directly, because both go through ``psycopg``.
"""

import psycopg
from psycopg.conninfo import conninfo_to_dict

TEST_DATABASE_PREFIX = "test_"
MAINTENANCE_DATABASES = frozenset({"postgres"})

_ORIGINALS = {}


class UnsafeTestDatabaseError(RuntimeError):
    """Raised instead of connecting to a database that is not a disposable test database."""


def database_name_is_allowed(name):
    if not name:
        return False
    name = str(name)
    return name.startswith(TEST_DATABASE_PREFIX) or name in MAINTENANCE_DATABASES


def _target_database(args, kwargs):
    params = {}
    conninfo = args[0] if args else kwargs.get("conninfo", "")
    if conninfo:
        try:
            params.update(conninfo_to_dict(conninfo))
        except Exception:  # noqa: BLE001 - an unparsable target is treated as unverifiable
            return None
    for key in ("dbname", "database"):
        if kwargs.get(key):
            params["dbname"] = kwargs[key]
    return params.get("dbname")


def _guarded(original):
    def connect(*args, **kwargs):
        name = _target_database(args, kwargs)
        if not database_name_is_allowed(name):
            raise UnsafeTestDatabaseError(
                "Refusing to open a database connection during a test run: the target is not a "
                "disposable test_ database. Database-dependent tests must run with "
                "RUN_DATABASE_TESTS=true so the runner provisions test_<name>."
            )
        return original(*args, **kwargs)

    connect.__wrapped__ = original
    return connect


def install_connection_guard():
    if _ORIGINALS:
        return
    _ORIGINALS["connect"] = psycopg.connect
    _ORIGINALS["Connection.connect"] = psycopg.Connection.__dict__["connect"]
    psycopg.connect = _guarded(_ORIGINALS["connect"])
    original_classmethod = _ORIGINALS["Connection.connect"].__func__

    def guarded_class_connect(cls, *args, **kwargs):
        name = _target_database(args, kwargs)
        if not database_name_is_allowed(name):
            raise UnsafeTestDatabaseError(
                "Refusing to open a database connection during a test run: the target is not a "
                "disposable test_ database."
            )
        return original_classmethod(cls, *args, **kwargs)

    psycopg.Connection.connect = classmethod(guarded_class_connect)


def remove_connection_guard():
    if not _ORIGINALS:
        return
    psycopg.connect = _ORIGINALS.pop("connect")
    psycopg.Connection.connect = _ORIGINALS.pop("Connection.connect")


def connection_guard_installed():
    return bool(_ORIGINALS)
