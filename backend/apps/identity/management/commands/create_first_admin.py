"""Create the FIRST Admin account of a brand-new system (trusted operator only).

    python manage.py create_first_admin

Safeguards: it must be run from an interactive terminal on the server or operator machine; the display name and email
are typed at prompts and the password is typed twice with no echo (none of them is ever a command-line argument, so nothing
lands in shell history or process listings); the operator sees a masked summary and must type an explicit confirmation word;
there is no flag that skips a check. It refuses when any Admin already exists. It never assigns Protected Authority. See
``apps/identity/first_admin.py`` for the rules.
"""

import getpass
import sys

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError

from apps.identity.first_admin import FirstAdminError, assert_no_admin_exists, create_first_admin, validate_inputs
from apps.identity.services import mask_email_address

CONFIRMATION_WORD = "CREATE"


class Command(BaseCommand):
    help = "Create the first Admin account for a new, empty system (operator only; refuses if any Admin exists)."

    def stdin_is_interactive(self):
        return sys.stdin is not None and sys.stdin.isatty()

    def handle(self, *args, **options):
        if not self.stdin_is_interactive():
            raise CommandError(
                "Run this command from an interactive terminal. It reads the account details and the password from "
                "prompts and cannot be scripted."
            )
        try:
            assert_no_admin_exists()
        except FirstAdminError as error:
            raise CommandError(str(error)) from error
        except DatabaseError as error:
            raise CommandError("Could not inspect the database. Check the configured DB_* variables.") from error

        display_name = input("Display name for the first Admin: ").strip()
        email = input("Email address (it will be verified by an emailed code at first sign-in): ").strip()
        password = getpass.getpass("Password (not shown): ")
        confirmation = getpass.getpass("Repeat the password: ")
        if password != confirmation:
            raise CommandError("The passwords do not match. Nothing was written.")
        try:
            display_name, email = validate_inputs(display_name=display_name, email=email, password=password)
        except FirstAdminError as error:
            raise CommandError(str(error)) from error

        self.stdout.write("")
        self.stdout.write(f"  Account : {mask_email_address(email)} (admin, active)")
        self.stdout.write("  Result  : the FIRST Admin. The email is unverified until the emailed code is entered at first sign-in.")
        self.stdout.write("            No Protected Authority is assigned; that is a separate, later step.")
        answer = input(f"Type {CONFIRMATION_WORD} to create the account: ").strip()
        if answer != CONFIRMATION_WORD:
            raise CommandError("Not confirmed. Nothing was written.")
        try:
            user = create_first_admin(display_name=display_name, email=email, password=password)
        except FirstAdminError as error:
            raise CommandError(str(error)) from error
        self.stdout.write(self.style.SUCCESS(f"First Admin created: {user.user_id}"))
        self.stdout.write("Next: sign in (an emailed verification code is required), then run bootstrap_protected_authority.")
