from django.db import models


class ActivityIcon(models.Model):
    """A custom activity icon (migration 019). Rules reference it through ``icon_key = 'custom:<id>'``."""

    activity_icon_id = models.UUIDField(primary_key=True)
    name = models.CharField(max_length=80)
    category = models.CharField(
        max_length=16, choices=(("allowed", "Allowed"), ("prohibited", "Prohibited"))
    )
    image = models.BinaryField()
    image_sha256 = models.CharField(max_length=64)
    width = models.SmallIntegerField()
    height = models.SmallIntegerField()
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(
        "domain.User",
        db_column="created_by",
        on_delete=models.SET_NULL,
        related_name="activity_icons_created",
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField()
    updated_at = models.DateTimeField()

    class Meta:
        managed = False
        db_table = "activity_icons"

    def __str__(self):
        return self.name
