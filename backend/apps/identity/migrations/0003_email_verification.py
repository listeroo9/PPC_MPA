from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("identity", "0002_login_mfa_challenge"),
    ]

    operations = [
        migrations.AddField(
            model_name="loginmfachallenge",
            name="target_email",
            field=models.EmailField(blank=True, max_length=320, null=True),
        ),
        migrations.CreateModel(
            name="UserEmailVerification",
            fields=[
                ("user_id", models.UUIDField(primary_key=True, serialize=False)),
                ("email_verified", models.BooleanField(default=False)),
                ("verified_email", models.EmailField(blank=True, max_length=320, null=True)),
                ("email_verified_at", models.DateTimeField(blank=True, null=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
            ],
            options={
                "db_table": "identity_user_email_verifications",
                "constraints": [
                    models.CheckConstraint(
                        condition=(
                            models.Q(
                                email_verified=False,
                                verified_email__isnull=True,
                                email_verified_at__isnull=True,
                            )
                            | models.Q(
                                email_verified=True,
                                verified_email__isnull=False,
                                email_verified_at__isnull=False,
                            )
                        ),
                        name="identity_email_verification_state_consistent",
                    ),
                ],
            },
        ),
    ]
