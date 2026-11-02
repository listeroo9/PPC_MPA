import uuid

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("identity", "0001_initial"),
    ]

    operations = [
        migrations.CreateModel(
            name="LoginMfaChallenge",
            fields=[
                (
                    "challenge_id",
                    models.UUIDField(
                        default=uuid.uuid4,
                        editable=False,
                        primary_key=True,
                        serialize=False,
                    ),
                ),
                ("user_id", models.UUIDField(db_index=True)),
                ("purpose", models.CharField(default="login_mfa", max_length=64)),
                ("otp_hash", models.CharField(max_length=255)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("expires_at", models.DateTimeField()),
                ("last_sent_at", models.DateTimeField(auto_now_add=True)),
                ("consumed_at", models.DateTimeField(blank=True, null=True)),
                ("invalidated_at", models.DateTimeField(blank=True, null=True)),
                ("attempt_count", models.PositiveSmallIntegerField(default=0)),
                ("max_attempts", models.PositiveSmallIntegerField(default=5)),
            ],
            options={
                "db_table": "identity_login_mfa_challenges",
                "indexes": [
                    models.Index(
                        fields=["user_id", "purpose", "consumed_at", "invalidated_at"],
                        name="identity_login_mfa_user_purpose_idx",
                    ),
                    models.Index(fields=["expires_at"], name="identity_login_mfa_expires_idx"),
                ],
            },
        ),
    ]
