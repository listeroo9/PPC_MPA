from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True

    dependencies = []

    operations = [
        migrations.CreateModel(
            name="RefreshTokenSession",
            fields=[
                (
                    "jti",
                    models.CharField(max_length=255, primary_key=True, serialize=False),
                ),
                ("user_id", models.UUIDField(db_index=True)),
                ("expires_at", models.DateTimeField()),
                ("revoked_at", models.DateTimeField(blank=True, null=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
            options={
                "db_table": "identity_refresh_token_sessions",
            },
        ),
    ]
