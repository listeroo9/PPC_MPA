"""First-Admin provisioning for a brand-new database (the management command ``create_first_admin``).

This exists for ONE purpose: the very first Administrator of an empty system. Every other account is created through the
signed-in Admin API (which, for Admins, needs a Protected Authority holder that cannot exist before an Admin does).
It is not a general account-management tool, has no API and no alternate authentication path, and nothing calls it at
startup or from a migration.

Guarantees
- Refuses when ANY Admin account row exists (active, suspended, inactive or permanently removed). There is no override.
- The eligibility check and the insert run in one transaction under a transaction-scoped advisory lock, so concurrent
  attempts serialize and only the first can succeed.
- The password is validated with the existing new-password policy and stored only as the existing Django hash. It is never
  logged, audited or returned.
- The account is ``active`` and not forced to change its password (the owner chose it at the prompt), and its email is left
  UNVERIFIED: ``UserEmailVerification`` is created blank, so the first sign-in sends the normal emailed ownership code. There
  is no development bypass in production (see ``services._is_development_fixture_email``).
- It never creates, nominates or activates Protected Authority; ``bootstrap_protected_authority`` remains a separate step.
- One high-severity audit row with no actor and no email, password or hash.
"""

import uuid

from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import DatabaseError, IntegrityError, connection, transaction
from django.utils import timezone

from apps.domain.models import AuditLog, Role, User

from .account_services import IdentityOperationError, _assert_email_available, _validate_password
from .authority_bootstrap import _operator_context
from .models import UserEmailVerification
from .passwords import hash_password
from .services import normalize_email

# Arbitrary, project-specific bigint for pg_advisory_xact_lock (distinct from the authority lock).
FIRST_ADMIN_LOCK_KEY = 7_303_150_201
DISPLAY_NAME_MAX = 200
EMAIL_MAX = 320


class FirstAdminError(Exception):
    """A refusal. Messages are operator-facing and never contain credentials."""

    def __init__(self, message, reason):
        super().__init__(message)
        self.reason = reason


def assert_no_admin_exists():
    """Read-only. Any Admin row at all (any status, removed or not) means the system is already initialized."""
    if User.objects.filter(role__role_code="admin").exists():
        raise FirstAdminError(
            "An Admin account already exists, so this system is already initialized. "
            "Use the Admin account-management workflow instead; this command is only for the first Admin.",
            "admin_exists",
        )


def validate_inputs(*, display_name, email, password):
    """Returns (display_name, normalized_email). Raises FirstAdminError on any invalid input."""
    name = (display_name or "").strip()
    if not name:
        raise FirstAdminError("Display name cannot be empty.", "invalid_name")
    if len(name) > DISPLAY_NAME_MAX:
        raise FirstAdminError(f"Display name cannot exceed {DISPLAY_NAME_MAX} characters.", "invalid_name")
    address = normalize_email(email or "")
    try:
        if not address or len(address) > EMAIL_MAX:
            raise ValidationError("invalid")
        validate_email(address)
    except ValidationError as error:
        raise FirstAdminError("Enter a valid email address.", "invalid_email") from error
    try:
        _validate_password(password or "")
    except IdentityOperationError as error:
        raise FirstAdminError(str(error), "invalid_password") from error
    return name, address


def create_first_admin(*, display_name, email, password):
    """Create the first Admin. Returns the new ``User``. Atomic; raises FirstAdminError on any refusal."""
    name, address = validate_inputs(display_name=display_name, email=email, password=password)
    password_hash = hash_password(password)  # outside the lock: hashing is deliberately slow
    try:
        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_xact_lock(%s)", [FIRST_ADMIN_LOCK_KEY])
            assert_no_admin_exists()  # decided AFTER the lock, so a concurrent winner is always seen
            try:
                role = Role.objects.get(role_code="admin")
            except Role.DoesNotExist as error:
                raise FirstAdminError(
                    "The 'admin' role is missing: the base SQL schema has not been applied to this database.",
                    "role_missing",
                ) from error
            try:
                _assert_email_available(address)
            except IdentityOperationError as error:
                raise FirstAdminError(str(error), "email_unavailable") from error
            now = timezone.now()
            user = User.objects.create(
                user_id=uuid.uuid4(),
                role=role,
                email=address,
                display_name=name,
                password_hash=password_hash,
                must_change_password=False,
                status="active",
                created_at=now,
                updated_at=now,
            )
            UserEmailVerification.objects.create(user_id=user.user_id)  # unverified: first sign-in emails a code
            AuditLog.objects.create(
                audit_log_id=uuid.uuid4(),
                actor_user_id=None,  # a server-side operator action, not a signed-in user
                action="first_admin_created",
                entity_type="user",
                entity_id=user.user_id,
                status="Success",
                module="Identity",
                target_label="First Admin provisioning",
                details="First admin created.",
                metadata={"role": "admin", **_operator_context()},
                severity="high",
                created_at=now,
            )
    except IntegrityError as error:
        raise FirstAdminError("The account could not be created (it conflicts with an existing record).", "conflict") from error
    except DatabaseError as error:
        raise FirstAdminError("Could not write to the database. Check the configured DB_* variables.", "database") from error
    return user
