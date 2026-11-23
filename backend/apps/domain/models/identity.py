from django.db import models

from .enums import UserStatus


class Role(models.Model):
    role_id = models.UUIDField(primary_key=True)
    role_code = models.CharField(max_length=32, unique=True)
    role_name = models.CharField(max_length=100)
    created_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "roles"

    def __str__(self):
        return self.role_name


class User(models.Model):
    user_id = models.UUIDField(primary_key=True)
    role = models.ForeignKey(
        Role,
        db_column="role_id",
        on_delete=models.RESTRICT,
        related_name="users",
    )
    email = models.CharField(max_length=320, unique=True)
    display_name = models.CharField(max_length=200)
    password_hash = models.TextField(null=True, blank=True)
    must_change_password = models.BooleanField(default=False)
    status = models.CharField(max_length=16, choices=UserStatus.choices)
    last_login_at = models.DateTimeField(null=True, blank=True)
    # Permanent removal (migration 018): the row and its id stay for historical attribution; the account is never operational again.
    deleted_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "users"

    @property
    def is_authenticated(self):
        return True

    @property
    def is_anonymous(self):
        return False

    @property
    def role_code(self):
        return self.role.role_code

    @property
    def role_label(self):
        labels = {"admin": "Admin", "staff": "Staff"}
        return labels.get(self.role_code, self.role.role_name)

    def __str__(self):
        return self.display_name
