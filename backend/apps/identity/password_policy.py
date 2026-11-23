"""Password policy for NEW passwords (account creation, Admin reset, self-service change).

Rules: 8 to 64 characters, at least one number, at least one special character, and not a commonly used password. There is no
required mix of upper and lower case, no expiry and no rotation.

The policy is a Django password validator (``AUTH_PASSWORD_VALIDATORS``), run together with Django's own
``CommonPasswordValidator``. It is applied ONLY where a password is being set. Login, refresh, ``current_password`` checks and
the hash upgrade that happens during login never call it, so existing accounts keep working with whatever password they have.
The frontend mirror is ``src/app/lib/passwordPolicy.ts``; this module is the authority.
"""

from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError

PASSWORD_MIN_LENGTH = 8
PASSWORD_MAX_LENGTH = 64

MESSAGE_TOO_SHORT = f"Password must be at least {PASSWORD_MIN_LENGTH} characters long."
MESSAGE_TOO_LONG = f"Password must be {PASSWORD_MAX_LENGTH} characters or fewer."
MESSAGE_NO_NUMBER = "Password must include at least one number."
MESSAGE_NO_SPECIAL = "Password must include at least one special character, such as ! @ # $ % or ?."
HELP_TEXT = (
    f"Use {PASSWORD_MIN_LENGTH} to {PASSWORD_MAX_LENGTH} characters with at least one number and one special character."
)


class PasswordPolicyValidator:
    """Length, number and special-character rules. Upper/lower case mixing is deliberately not required."""

    def validate(self, password, user=None):
        problems = []
        if len(password) < PASSWORD_MIN_LENGTH:
            problems.append(ValidationError(MESSAGE_TOO_SHORT, code="password_too_short"))
        if len(password) > PASSWORD_MAX_LENGTH:
            problems.append(ValidationError(MESSAGE_TOO_LONG, code="password_too_long"))
        if not any("0" <= char <= "9" for char in password):
            problems.append(ValidationError(MESSAGE_NO_NUMBER, code="password_no_number"))
        if not any(not char.isalnum() and not char.isspace() for char in password):
            problems.append(ValidationError(MESSAGE_NO_SPECIAL, code="password_no_special"))
        if problems:
            raise ValidationError(problems)

    def get_help_text(self):
        return HELP_TEXT


def password_problems(password):
    """Every reason a NEW password is not acceptable (empty list = acceptable). Uses the configured Django validators."""
    try:
        validate_password(password)
    except ValidationError as error:
        return list(error.messages)
    return []
