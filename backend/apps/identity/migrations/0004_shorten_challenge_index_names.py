from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("identity", "0003_email_verification"),
    ]

    operations = [
        migrations.RenameIndex(
            model_name="loginmfachallenge",
            old_name="identity_login_mfa_user_purpose_idx",
            new_name="identity_mfa_user_purpose_idx",
        ),
        migrations.RenameIndex(
            model_name="loginmfachallenge",
            old_name="identity_login_mfa_expires_idx",
            new_name="identity_mfa_expires_idx",
        ),
    ]
