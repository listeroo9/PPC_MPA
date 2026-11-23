"""Create the FIRST pending Protected Authority assignment (trusted operator only).

    python manage.py bootstrap_protected_authority            # interactive
    python manage.py bootstrap_protected_authority --dry-run  # checks only, writes nothing

Safeguards: it must be run from an interactive terminal on the server; the account is typed at a prompt
(never as an argument, so no identity lands in shell history or process listings); the operator sees a masked
summary and must type an explicit confirmation word; there is no flag that skips any check or confirmation. It
only creates a pending assignment; the nominee then enrolls their own authenticator. See
``apps/identity/authority_bootstrap.py`` for the rules.
"""

import sys

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError

from apps.identity.authority_bootstrap import (
    BOOTSTRAP_PENDING_VALIDITY,
    BootstrapError,
    assess_bootstrap,
    bootstrap_pending_authority,
    find_account,
    migration_017_applied,
)
from apps.identity.services import mask_email_address

CONFIRMATION_WORD = "BOOTSTRAP"


class Command(BaseCommand):
    help = "Create the first pending Protected Authority assignment for an existing Admin (operator only)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Run every check and show the outcome without writing anything.",
        )

    def stdin_is_interactive(self):
        return sys.stdin is not None and sys.stdin.isatty()

    def handle(self, *args, **options):
        if not self.stdin_is_interactive():
            raise CommandError(
                "Run this command from an interactive terminal on the server. It reads the account and a "
                "confirmation from the prompt and cannot be scripted."
            )
        try:
            if not migration_017_applied():
                raise CommandError("Migration 017 (protected authority) has not been applied to this database.")
        except DatabaseError as error:
            raise CommandError("Could not inspect the database. Check the configured DB_* variables.") from error

        email = input("Email of the existing Admin account to nominate: ").strip()
        user = find_account(email)
        if user is None:
            raise CommandError("No single account matches that email.")
        try:
            _status, abandoned = assess_bootstrap(user)
        except BootstrapError as error:
            raise CommandError(str(error)) from error

        self.stdout.write("")
        self.stdout.write(f"  Account : {mask_email_address(user.email)} ({user.role.role_code}, {user.status})")
        if abandoned is not None:
            self.stdout.write(
                "  Note    : an earlier pending bootstrap has expired; it will be REVOKED (kept in history) and replaced."
            )
        self.stdout.write(
            f"  Result  : a PENDING assignment valid for {BOOTSTRAP_PENDING_VALIDITY.days} days. "
            "No authority is active until this person completes enrollment with their own authenticator."
        )
        if options["dry_run"]:
            self.stdout.write(self.style.SUCCESS("Dry run: all checks passed. Nothing was written."))
            return
        answer = input(f"Type {CONFIRMATION_WORD} to create the assignment: ").strip()
        if answer != CONFIRMATION_WORD:
            raise CommandError("Not confirmed. Nothing was written.")
        try:
            result = bootstrap_pending_authority(user_id=user.pk)
        except BootstrapError as error:
            raise CommandError(str(error)) from error
        self.stdout.write(self.style.SUCCESS(f"Pending assignment created: {result.holder_id}"))
        self.stdout.write(f"Valid until {result.expires_at:%Y-%m-%d %H:%M} UTC.")
        self.stdout.write("Next: the nominee signs in and completes enrollment. Authority is not active yet.")
