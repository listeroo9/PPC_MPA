"""Custom activity icons: image validation, API, authorization, references, proposals and the public image.

Isolated test_ database only; every image is generated here.
"""

import base64
import hashlib
import os
import struct
import unittest
import uuid
import zlib
from io import BytesIO
from unittest.mock import patch

from django.conf import settings
from django.core.cache import cache
from django.db import connection, transaction
from django.test import SimpleTestCase, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from PIL import Image
from PIL.PngImagePlugin import PngInfo
from rest_framework.test import APIClient

from apps.api.activity_icon_views import PUBLIC_IMAGE_MAX_AGE
from apps.domain.models import ActivityIcon, ApprovalRequest, AuditLog, Mpa, Ordinance, OrdinanceRule, Role, User
from apps.domain.services import activity_icons as icons
from apps.domain.services.approvals import approve_request, reject_request, submit_approval_request
from apps.domain.services.approvals.errors import ApprovalWorkflowError
from apps.domain.services.approvals.proposals import model_row_snapshot
from apps.domain.services.errors import DomainValidationError
from apps.domain.services.icon_images import MAX_ICON_BYTES, InvalidIconImage, normalize_icon_image
from apps.domain.services.ordinance_commands import (
    amend_ordinance,
    correct_ordinance,
    create_ordinance,
    create_ordinance_rule,
    repeal_ordinance,
    replace_ordinance,
    update_ordinance_rule,
)
from apps.identity.services import issue_login_tokens

DATABASE_TESTS = unittest.skipUnless(
    os.getenv("RUN_DATABASE_TESTS", "").lower() in {"1", "true", "yes"},
    "Set RUN_DATABASE_TESTS=true with an isolated, fully migrated PostgreSQL/PostGIS schema.",
)
SIGNATURE = b"\x89PNG\r\n\x1a\n"


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def header(width, height, interlace=0):
    return chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, interlace))


def save(image, fmt="PNG", **options):
    output = BytesIO()
    image.save(output, fmt, **options)
    return output.getvalue()


def png(seed=1, size=(32, 16)):
    """A small distinct picture with real transparency."""
    image = Image.new("RGBA", size, (0, 0, 0, 0))
    for x in range(size[0] // 2):
        image.putpixel((x, x % size[1]), ((seed * 37) % 256, (seed * 91) % 256, seed % 256, 200))
    return save(image)


def pixels(data):
    with Image.open(BytesIO(data)) as image:
        return image.size, image.convert("RGBA").tobytes()


class IconImageTests(SimpleTestCase):
    def refused(self, raw, label):
        with self.assertRaises(InvalidIconImage, msg=label):
            normalize_icon_image(raw)

    def test_pixels_transparency_and_aspect_ratio_are_preserved(self):
        for size in ((32, 16), (16, 32), (1, 1), (256, 256), (256, 3)):
            raw = png(3, size) if size != (1, 1) else save(Image.new("RGBA", (1, 1), (1, 2, 3, 4)))
            result = normalize_icon_image(raw)
            self.assertEqual((result.width, result.height), size)
            self.assertEqual(pixels(result.data), pixels(raw))
            self.assertEqual(result.sha256, hashlib.sha256(result.data).hexdigest())

    def test_other_png_colour_forms_are_accepted_and_stored_as_rgba(self):
        rgb = Image.new("RGB", (8, 8), (10, 200, 30))
        for label, image in (("rgb", rgb), ("grey", rgb.convert("L")), ("grey alpha", rgb.convert("LA")), ("one bit", Image.new("1", (8, 8), 1)), ("palette", rgb.quantize(4))):
            with Image.open(BytesIO(normalize_icon_image(save(image)).data)) as stored:
                self.assertEqual((stored.format, stored.mode, stored.size), ("PNG", "RGBA", (8, 8)), label)

    def test_normalizing_again_changes_nothing(self):
        first = normalize_icon_image(png(5))
        self.assertEqual(normalize_icon_image(first.data), first)

    def test_metadata_and_hidden_bytes_never_survive(self):
        info = PngInfo()
        info.add_text("Author", "SENTINEL-author")
        info.add_itxt("XML:com.adobe.xmp", "SENTINEL-xmp")
        exif = Image.Exif()
        exif[0x010E] = "SENTINEL-exif"
        base = png(7)
        tricks = {
            "text and exif": save(Image.open(BytesIO(base)), pnginfo=info, exif=exif, icc_profile=b"SENTINEL-icc" * 20),
            "unknown chunk": base[:33] + chunk(b"stEg", b"SENTINEL") + base[33:],
            "html after the image": base + b"<script>SENTINEL</script>",
            "zip after the image": base + b"PK\x03\x04SENTINEL",
        }
        for label, raw in tricks.items():
            data = normalize_icon_image(raw).data
            self.assertNotIn(b"SENTINEL", data, label)
            self.assertEqual(pixels(data), pixels(base), label)
            position, kinds = 8, []
            while position < len(data):
                length, kind = struct.unpack(">I4s", data[position:position + 8])
                kinds.append(kind)
                position += 12 + length
            self.assertEqual((kinds[0], kinds[-1], set(kinds)), (b"IHDR", b"IEND", {b"IHDR", b"IDAT", b"IEND"}), label)

    def test_unsupported_and_malformed_content_is_refused(self):
        base, image = png(9, (64, 64)), Image.new("RGB", (16, 16), (1, 2, 3))
        for label, raw in {
            "empty": b"", "text": b"not an image", "svg": b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>", "html": b"<html>",
            "jpeg": save(image, "JPEG"), "webp": save(image, "WEBP"), "gif": save(image, "GIF"), "bmp": save(image, "BMP"), "tiff": save(image, "TIFF"),
            "ico": save(image, "ICO"), "pdf": save(image, "PDF"), "signature only": SIGNATURE, "header only": SIGNATURE + header(8, 8),
            "truncated": base[: len(base) // 2], "corrupted": base[:45] + bytes([base[45] ^ 255]) + base[46:],
            "too few pixels": SIGNATURE + header(64, 64) + chunk(b"IDAT", zlib.compress(b"\0" * 10)) + chunk(b"IEND", b""),
            "16 bit": save(Image.new("I;16", (8, 8))), "fully transparent": save(Image.new("RGBA", (8, 8), (0, 0, 0, 0))),
            "animated": save(image, save_all=True, append_images=[image.rotate(90), Image.new("RGB", (16, 16))]),
        }.items():
            self.refused(raw, label)

    def test_size_and_dimension_boundaries(self):
        self.assertEqual(normalize_icon_image(png(1, (256, 256))).width, 256)
        for size in ((257, 1), (1, 257), (5000, 5000)):
            self.refused(save(Image.new("RGBA", size, (1, 1, 1, 255))), str(size))
        self.refused(SIGNATURE + header(0, 8) + chunk(b"IDAT", zlib.compress(b"")) + chunk(b"IEND", b""), "zero width")
        base = png(2)
        exact = base + b"\0" * (MAX_ICON_BYTES - len(base))
        self.assertEqual(pixels(normalize_icon_image(exact).data), pixels(base))
        self.refused(exact + b"\0", "one byte over")

    def test_the_least_compressible_icon_still_fits(self):
        raw = save(Image.frombytes("RGBA", (256, 256), os.urandom(256 * 256 * 4)))
        self.assertLessEqual(len(normalize_icon_image(raw).data), MAX_ICON_BYTES)

    def test_decompression_bombs_are_refused_or_never_inflated(self):
        bomb = zlib.compress(b"\0" * 60_000_000, 9)
        self.refused(SIGNATURE + header(50_000, 50_000) + chunk(b"IDAT", bomb) + chunk(b"IEND", b""), "huge header")
        base = png(4)
        for kind, prefix in ((b"zTXt", b"k\0\0"), (b"iTXt", b"k\0\1\0\0\0"), (b"iCCP", b"p\0\0")):
            raw = base[:33] + chunk(kind, prefix + bomb) + base[33:]
            try:
                self.assertEqual(pixels(normalize_icon_image(raw).data), pixels(base), kind)  # the profile is skipped, not inflated
            except InvalidIconImage:
                pass
        many = base[:33] + b"".join(chunk(b"zTXt", b"k%d\0\0" % i + zlib.compress(b"\0" * 60_000)) for i in range(40)) + base[33:]
        self.refused(many, "many text chunks")

    def test_no_decoder_other_than_png_is_ever_opened(self):
        real, formats = Image.open, []

        def spy(*args, **kwargs):
            formats.append(kwargs.get("formats"))
            return real(*args, **kwargs)

        with patch("apps.domain.services.icon_images.Image.open", spy):
            normalize_icon_image(png())
            self.refused(save(Image.new("RGB", (4, 4)), "JPEG"), "jpeg")
        self.assertEqual(formats, [("PNG",), ("PNG",)])


@DATABASE_TESTS
@override_settings(REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": {k: "100000/min" for k in settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]}})
class IconTestCase(TestCase):
    def setUp(self):
        self.assertTrue(str(connection.settings_dict["NAME"]).startswith("test_"))
        cache.clear()
        self.addCleanup(cache.clear)
        self.admin, self.staff = self.make_user("admin"), self.make_user("staff")
        self.mpa_id = uuid.uuid4()
        with connection.cursor() as cursor:
            cursor.execute("INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, 'Icon MPA', 'marine sanctuary', 'active')", [self.mpa_id])

    def make_user(self, role, **values):
        now = timezone.now()
        return User.objects.create(user_id=uuid.uuid4(), role=Role.objects.get(role_code=role), email=f"icon-{uuid.uuid4().hex[:10]}@example.invalid",
                                   display_name=f"Icon {role}", status="active", created_at=now, updated_at=now, **values)

    def call(self, method, name, data=None, user=None, client=None, **kwargs):
        client = client or APIClient()
        if user is not None:
            client.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return getattr(client, method)(reverse(name, kwargs=kwargs or None), data, format="json")

    def icon(self, name="Snorkeling", category="allowed", seed=1):
        return icons.create_icon(actor=self.admin, name=name, category=category, image=png(seed))

    def body(self, name="Diving", category="allowed", raw=None):
        return {"name": name, "category": category, "image_base64": base64.b64encode(png(50) if raw is None else raw).decode()}

    def rule(self, key=None, rule_type="permitted", **values):
        return {"rule_type": rule_type, "rule_label": "Activity", "description": "Text.", "scope_type": "entire_mpa", "icon_key": key, **values}

    def payload(self, *rules, number=None, primary=False):
        return {
            "metadata": {"ordinance_number": number or f"I-{uuid.uuid4().hex[:8]}", "title": "Icon ordinance", "issuing_body": "Council"},
            "mpa_associations": [{"mpa_id": self.mpa_id, "relationship_scope": "primary" if primary else "applicable", "is_primary": primary}],
            "rules": list(rules),
        }

    def ordinance(self, *rules, **values):
        return create_ordinance(actor=self.admin, **self.payload(*rules, **values)).ordinance_id

    def only_rule(self, ordinance_id):
        return OrdinanceRule.objects.get(ordinance_id=ordinance_id)

    def key(self, icon):
        return icons.custom_icon_key(icon.pk)

    def set_active(self, icon, active):
        return icons.set_icon_active(actor=self.admin, icon_id=icon.pk, is_active=active)

    def assertIssue(self, code, command, *args, **kwargs):
        with self.assertRaises((DomainValidationError, ApprovalWorkflowError)) as caught:
            with transaction.atomic():
                command(*args, **kwargs)
        self.assertIn(code, [issue.code for issue in caught.exception.result.errors])

    def assertConflict(self, code, command, *args, **kwargs):
        with self.assertRaises(icons.ActivityIconConflict) as caught:
            with transaction.atomic():
                command(*args, **kwargs)
        self.assertEqual(caught.exception.code, code)
        return caught.exception


class IconApiTests(IconTestCase):
    def test_admin_creates_and_the_stored_icon_is_normalized(self):
        raw = png(50) + b"<script>SENTINEL</script>"
        response = self.call("post", "activity-icon-list", self.body("  Scuba   Diving ", raw=raw), self.admin)
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(set(response.json()), {"id", "icon_key", "name", "category", "is_active", "width", "height", "created_at", "updated_at"})
        icon = ActivityIcon.objects.get(pk=response.json()["id"])
        self.assertEqual((icon.name, icon.category, icon.is_active, icon.created_by_id), ("Scuba Diving", "allowed", True, self.admin.pk))
        self.assertEqual(response.json()["icon_key"], f"custom:{icon.pk}")
        self.assertNotIn(b"SENTINEL", bytes(icon.image))
        self.assertEqual(pixels(bytes(icon.image)), pixels(png(50)))
        self.assertEqual(response["Cache-Control"], "private, no-store")

    def test_audit_records_every_change_without_image_bytes(self):
        created = self.call("post", "activity-icon-list", self.body(), self.admin).json()
        target = {"icon_id": created["id"]}
        self.call("patch", "activity-icon-detail", {"name": "Free Diving"}, self.admin, **target)
        self.call("patch", "activity-icon-detail", {"name": "Free Diving"}, self.admin, **target)  # no change, no audit
        for name in ("activity-icon-archive", "activity-icon-archive", "activity-icon-restore"):
            self.call("post", name, {}, self.admin, **target)
        self.assertEqual(self.call("delete", "activity-icon-detail", None, self.admin, **target).status_code, 204)
        rows = list(AuditLog.objects.filter(entity_type="activity_icon", entity_id=created["id"]).order_by("created_at"))
        self.assertEqual([row.action for row in rows], [f"activity_icon_{x}" for x in ("created", "updated", "archived", "restored", "deleted")])
        self.assertTrue(all(row.actor_user_id == self.admin.pk for row in rows))
        self.assertEqual(rows[1].metadata["changes"], {"name": {"from": "Diving", "to": "Free Diving"}})
        self.assertLess(max(len(str(row.metadata)) for row in rows), 500)

    def test_refused_changes_leave_no_audit_and_no_icon(self):
        before = AuditLog.objects.count()
        for body in (
            self.body(raw=b"not a png"), self.body(raw=png(1, (257, 4))), self.body(raw=b""), self.body(name="   "), self.body(name="x" * 81), self.body(name="a‮b"),
            self.body(category="conditional"), {**self.body(), "image_base64": "data:image/png;base64,AAAA"}, {**self.body(), "image_base64": "!!!"},
            {**self.body(), "file_name": "x.png"}, {**self.body(), "content_type": "image/png"}, {"name": "No image", "category": "allowed"}, {},
        ):
            self.assertEqual(self.call("post", "activity-icon-list", body, self.admin).status_code, 400, str(body)[:80])
        self.assertEqual((ActivityIcon.objects.count(), AuditLog.objects.count()), (0, before))

    def test_upload_limits_and_the_global_body_limit(self):
        base = png(3)
        exact = base + b"\0" * (MAX_ICON_BYTES - len(base))
        self.assertEqual(self.call("post", "activity-icon-list", self.body(raw=exact), self.admin).status_code, 201)
        self.assertEqual(self.call("post", "activity-icon-list", self.body("B", raw=exact + b"\0"), self.admin).status_code, 400)
        self.assertEqual(settings.API_MAX_REQUEST_BYTES, 2 * 1024 * 1024)
        self.assertEqual(self.call("post", "activity-icon-list", {**self.body(), "image_base64": "A" * settings.API_MAX_REQUEST_BYTES}, self.admin).status_code, 413)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(self.admin)['access']}")
        multipart = client.post(reverse("activity-icon-list"), {"name": "x", "category": "allowed"}, format="multipart")
        self.assertEqual(multipart.status_code, 415)

    def test_duplicates_are_refused_within_a_category_only(self):
        self.icon("Snorkeling", "allowed", 1)
        for body, code in ((self.body("sNORKELING", raw=png(2)), "icon_name_duplicate"), (self.body("Other", raw=png(1)), "icon_image_duplicate"),
                           (self.body("Other", raw=png(1) + b"tail"), "icon_image_duplicate")):
            response = self.call("post", "activity-icon-list", body, self.admin)
            self.assertEqual((response.status_code, response.json()["code"]), (409, code))
        self.assertEqual(self.call("post", "activity-icon-list", self.body("Snorkeling", "prohibited", png(1)), self.admin).status_code, 201)
        archived = self.icon("Kayaking", "allowed", 9)
        self.set_active(archived, False)
        self.assertConflict("icon_name_duplicate", self.icon, "kayaking", "allowed", 10)

    def test_capacity(self):
        with patch.object(icons, "MAX_CUSTOM_ICONS", 2):
            self.icon("A", seed=1)
            self.set_active(self.icon("B", seed=2), False)  # archived icons count
            response = self.call("post", "activity-icon-list", self.body("C"), self.admin)
        self.assertEqual((response.status_code, response.json()["code"]), (409, "icon_limit_reached"))

    def test_the_database_enforces_the_limit_even_without_the_service(self):
        with connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO activity_icons (name, category, image, image_sha256, width, height) "
                "SELECT 'fill ' || n, 'allowed', b, encode(sha256(b), 'hex'), 1, 1 FROM (SELECT n, '\\x89504e470d0a1a0a'::bytea || sha256(n::text::bytea) "
                "|| sha256(('x' || n)::bytea) AS b FROM generate_series(1, 200) n) t"
            )
        self.assertConflict("icon_limit_reached", self.icon)
        with patch.object(icons, "MAX_CUSTOM_ICONS", 500):
            self.assertConflict("icon_conflict", self.icon)
        self.assertEqual(ActivityIcon.objects.count(), 200)

    def test_anonymous_staff_and_restricted_sessions(self):
        icon = self.icon()
        restricted = self.make_user("admin", must_change_password=True)
        target = {"icon_id": icon.pk}
        calls = [("post", "activity-icon-list", self.body(), {}), ("get", "activity-icon-detail", None, target), ("patch", "activity-icon-detail", {"name": "X"}, target),
                 ("delete", "activity-icon-detail", None, target), ("post", "activity-icon-archive", {}, target), ("post", "activity-icon-restore", {}, target)]
        for method, name, data, kwargs in calls:
            self.assertEqual(self.call(method, name, data, **kwargs).status_code, 401, f"anonymous {name}")
            self.assertEqual(self.call(method, name, data, self.staff, **kwargs).status_code, 403, f"staff {name}")
            self.assertEqual(self.call(method, name, data, restricted, **kwargs).status_code, 401, f"restricted {name}")
        self.assertEqual(self.call("get", "activity-icon-list").status_code, 401)
        self.assertEqual(self.call("get", "activity-icon-list", None, restricted).status_code, 401)
        icon.refresh_from_db()
        self.assertEqual((icon.name, icon.is_active, ActivityIcon.objects.count()), ("Snorkeling", True, 1))

    def test_a_research_token_gains_nothing(self):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION="Bearer ppcr_abc_def")
        self.assertEqual(client.get(reverse("activity-icon-list")).status_code, 401)

    def test_staff_list_active_icons_and_admin_lists_all(self):
        active, archived = self.icon("Active"), self.icon("Archived", seed=2)
        self.set_active(archived, False)
        staff = self.call("get", "activity-icon-list", None, self.staff).json()["results"]
        admin = self.call("get", "activity-icon-list", None, self.admin).json()["results"]
        self.assertEqual([item["id"] for item in staff], [str(active.pk)])
        self.assertEqual({item["id"] for item in admin}, {str(active.pk), str(archived.pk)})
        self.assertNotIn("created_by", staff[0])
        with self.assertNumQueries(1):
            list(ActivityIcon.objects.defer("image"))

    def test_rename_and_category_change(self):
        icon = self.icon("Snorkeling")
        self.icon("Taken", seed=2)
        target = {"icon_id": icon.pk}
        self.assertEqual(self.call("patch", "activity-icon-detail", {"name": "SNORKELING"}, self.admin, **target).json()["name"], "SNORKELING")
        self.assertEqual(self.call("patch", "activity-icon-detail", {"name": "taken"}, self.admin, **target).json()["code"], "icon_name_duplicate")
        for bad in ({}, {"image_base64": "AAAA"}, {"is_active": False}, {"category": "other"}, {"name": ""}):
            self.assertEqual(self.call("patch", "activity-icon-detail", bad, self.admin, **target).status_code, 400, bad)
        self.assertEqual(self.call("patch", "activity-icon-detail", {"category": "prohibited"}, self.admin, **target).json()["category"], "prohibited")
        twin = self.icon("Twin", "allowed", 1)
        self.assertConflict("icon_image_duplicate", icons.update_icon, actor=self.admin, icon_id=twin.pk, category="prohibited")

    def test_unknown_identifiers(self):
        missing = {"icon_id": uuid.uuid4()}
        for method, name, data in (("get", "activity-icon-detail", None), ("patch", "activity-icon-detail", {"name": "x"}), ("delete", "activity-icon-detail", None),
                                   ("post", "activity-icon-archive", {}), ("post", "activity-icon-restore", {})):
            self.assertEqual(self.call(method, name, data, self.admin, **missing).status_code, 404, name)

    def test_the_image_cannot_change_through_the_model_either(self):
        icon = self.icon()
        for change in ({"image": png(99)}, {"image_sha256": "0" * 64}, {"width": 9}, {"created_by": self.staff}):
            with self.assertRaises(Exception, msg=str(change)), transaction.atomic():
                ActivityIcon.objects.filter(pk=icon.pk).update(**change)

    def test_write_throttle_and_fail_closed(self):
        rates = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "activity_icon_write": "2/min"}
        with override_settings(REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": rates}):
            cache.clear()
            codes = [self.call("post", "activity-icon-list", self.body(str(n), raw=png(60 + n)), self.admin).status_code for n in range(3)]
            self.assertEqual(codes, [201, 201, 429])
            self.assertEqual(self.call("get", "activity-icon-list", None, self.admin).status_code, 200, "reading is not limited by the write scope")
        from redis.exceptions import ConnectionError as RedisConnectionError

        with patch("rest_framework.throttling.SimpleRateThrottle.cache") as broken:
            broken.get.side_effect = RedisConnectionError("down")
            self.assertEqual(self.call("post", "activity-icon-list", self.body("z"), self.admin).status_code, 503)
            public = self.call("get", "public-activity-icon-image", icon_id=uuid.uuid4())
            self.assertEqual((public.status_code, public["Cache-Control"]), (503, "private, no-store"))


class PublicIconImageTests(IconTestCase):
    def get(self, icon_id, method="get", **headers):
        return getattr(APIClient(), method)(reverse("public-activity-icon-image", kwargs={"icon_id": icon_id}), **headers)

    def test_only_the_image_bytes_and_safe_headers(self):
        icon = self.icon("Secret internal name")
        response = self.get(icon.pk, HTTP_ACCEPT="image/avif,image/webp,image/png")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, bytes(ActivityIcon.objects.get(pk=icon.pk).image))
        self.assertEqual(response["Content-Type"], "image/png")
        self.assertEqual(response["Cache-Control"], f"public, max-age={PUBLIC_IMAGE_MAX_AGE}")
        self.assertEqual(PUBLIC_IMAGE_MAX_AGE, 86400)
        self.assertEqual(response["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response["Content-Security-Policy"], "default-src 'none'; sandbox")
        self.assertEqual(response["Content-Disposition"], 'inline; filename="activity-icon.png"')
        headers = str(dict(response.items()))
        for secret in ("Secret", str(icon.pk), icon.image_sha256, str(self.admin.pk)):
            self.assertNotIn(secret, headers)
        self.assertNotIn("Set-Cookie", response)
        head = self.get(icon.pk, "head")
        self.assertEqual((head.status_code, head["Content-Type"], head["Cache-Control"]), (200, "image/png", response["Cache-Control"]))

    def test_archived_icons_still_display_and_deleted_ones_do_not(self):
        icon = self.icon()
        self.set_active(icon, False)
        self.assertEqual(self.get(icon.pk).status_code, 200)
        icons.delete_icon(actor=self.admin, icon_id=icon.pk)
        gone = self.get(icon.pk)
        self.assertEqual((gone.status_code, gone["Cache-Control"], gone.json()), (404, "private, no-store", {"detail": "Not found."}))

    def test_no_listing_and_no_writes(self):
        icon = self.icon()
        for path in ("/api/v1/public/activity-icons/", f"/api/v1/public/activity-icons/{icon.pk}/", "/api/v1/public/activity-icons/x/image/"):
            self.assertEqual(APIClient().get(path).status_code, 404, path)
        for method in ("post", "put", "patch", "delete"):
            response = self.get(icon.pk, method)
            self.assertEqual((response.status_code, response["Cache-Control"]), (405, "private, no-store"))

    def test_public_ordinance_disclosure_is_unchanged(self):
        from apps.api.test_public_ordinances import views as public_views

        icon = self.icon()
        self.ordinance(self.rule(self.key(icon)))
        self.assertEqual(self.call("get", "public-mpa-ordinance", mpa_id=self.mpa_id).status_code, 404, "an unpublished MPA stays undisclosed")
        self.assertEqual(
            set(public_views.PublicOrdinanceRuleSerializer().fields),
            {"id", "type", "label", "description", "icon_key", "scope_type", "component_id", "component_name", "penalty_amount", "penalty_currency"},
        )

    def test_public_throttle(self):
        icon = self.icon()
        rates = {**settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"], "public_activity_icon": "2/min"}
        with override_settings(REST_FRAMEWORK={**settings.REST_FRAMEWORK, "DEFAULT_THROTTLE_RATES": rates}):
            cache.clear()
            responses = [self.get(icon.pk) for _ in range(3)]
        self.assertEqual([r.status_code for r in responses], [200, 200, 429])
        self.assertEqual(responses[2]["Cache-Control"], "private, no-store")


class IconReferenceTests(IconTestCase):
    def setUp(self):
        super().setUp()
        self.allowed, self.prohibited, self.archived = self.icon("Allowed"), self.icon("Prohibited", "prohibited", 2), self.icon("Archived", seed=3)
        self.set_active(self.archived, False)
        self.missing = f"custom:{uuid.uuid4()}"

    BAD = (("missing", "permitted", "rule_icon_invalid"), ("malformed", "permitted", "rule_icon_invalid"), ("archived", "permitted", "rule_icon_archived"),
           ("prohibited", "permitted", "rule_icon_category_mismatch"), ("allowed", "prohibited", "rule_icon_category_mismatch"),
           ("allowed", "conditional", "rule_icon_category_mismatch"), ("prohibited", "exception", "rule_icon_category_mismatch"),
           ("allowed", "penalty", "rule_icon_category_mismatch"), ("upper", "permitted", "rule_icon_invalid"))

    def named(self, name):
        return {"missing": self.missing, "malformed": "custom:abc", "upper": self.key(self.allowed).upper()}.get(name) or self.key(getattr(self, name))

    def test_create_ordinance_and_create_rule(self):
        target = self.ordinance(self.rule(self.key(self.allowed)), self.rule(self.key(self.prohibited), "prohibited"), self.rule(None, "conditional"))
        self.assertEqual(OrdinanceRule.objects.filter(ordinance_id=target, icon_key__startswith="custom:").count(), 2)
        for name, rule_type, code in self.BAD:
            with self.subTest(name=name, rule_type=rule_type):
                self.assertIssue(code, self.ordinance, self.rule(self.named(name), rule_type))
                with patch("apps.domain.services.ordinance_commands._reject_legacy_ordinance_mutation"):
                    self.assertIssue(code, create_ordinance_rule, ordinance_id=target, actor=self.admin, **self.rule(self.named(name), rule_type))
        self.assertEqual(Ordinance.objects.count(), 1)
        with patch("apps.domain.services.ordinance_commands._reject_legacy_ordinance_mutation"):
            self.assertIsNotNone(create_ordinance_rule(ordinance_id=target, actor=self.admin, **self.rule(f" {self.key(self.allowed)} ")))

    def test_bundled_and_legacy_keys_are_never_restricted(self):
        for key in ("no_fishing.png", "bundled:no_fishing.png", "some legacy text", "", None):
            for rule_type in ("permitted", "prohibited", "conditional"):
                target = self.ordinance(self.rule(key, rule_type))
                self.assertEqual(self.only_rule(target).icon_key, key or None)

    def test_legal_layers_treat_copied_icons_as_new_assignments(self):
        base = self.ordinance(self.rule(self.key(self.allowed)))
        self.set_active(self.allowed, False)
        for command in (amend_ordinance, replace_ordinance, repeal_ordinance):
            values = dict(target_ordinance_id=base, actor=self.admin, effective_date=timezone.localdate(), relationship_note="x")
            self.assertIssue("rule_icon_archived", command, **values, **self.payload(self.rule(self.key(self.allowed))))
        self.set_active(self.allowed, True)
        created = amend_ordinance(target_ordinance_id=base, actor=self.admin, effective_date=timezone.localdate(), relationship_note="x",
                                  **self.payload(self.rule(self.key(self.allowed))))
        self.assertEqual(self.only_rule(created.ordinance_id).icon_key, self.key(self.allowed))

    def correct(self, ordinance_id, **change):
        return correct_ordinance(ordinance_id=ordinance_id, actor=self.admin, correction_reason="Fix", source_reference="Ref",
                                 rules=[{"rule_id": self.only_rule(ordinance_id).rule_id, **change}])

    def update(self, ordinance_id, **change):
        with patch("apps.domain.services.ordinance_commands._reject_legacy_ordinance_mutation"):
            return update_ordinance_rule(ordinance_id=ordinance_id, rule_id=self.only_rule(ordinance_id).rule_id, actor=self.admin, **change)

    def test_corrections_and_rule_updates(self):
        for writer in (self.correct, self.update):
            target = self.ordinance(self.rule("no_fishing.png"))
            for name in ("missing", "malformed", "archived", "prohibited"):
                with self.subTest(writer=writer.__name__, name=name):
                    code = next(c for n, t, c in self.BAD if n == name and t == "permitted")
                    self.assertIssue(code, writer, target, icon_key=self.named(name))
            writer(target, icon_key=self.key(self.allowed))
            self.assertEqual(self.only_rule(target).icon_key, self.key(self.allowed))
            writer(target, icon_key=None)
            self.assertIn(self.only_rule(target).icon_key, (None, ""))

    def test_an_unchanged_archived_icon_never_blocks_an_unrelated_edit(self):
        for writer in (self.correct, self.update):
            target = self.ordinance(self.rule(self.key(self.allowed)))
            self.set_active(self.allowed, False)
            writer(target, description="Edited text.")
            writer(target, description="Edited again.", icon_key=self.key(self.allowed))
            self.assertEqual((self.only_rule(target).description, self.only_rule(target).icon_key), ("Edited again.", self.key(self.allowed)))
            writer(target, icon_key=None)
            self.assertIssue("rule_icon_archived", writer, target, icon_key=self.key(self.allowed))
            self.set_active(self.allowed, True)

    def test_a_rule_type_change_must_keep_the_category_consistent(self):
        target = self.ordinance(self.rule(self.key(self.allowed)))
        for rule_type in ("prohibited", "conditional", "exception"):
            self.assertIssue("rule_icon_category_mismatch", self.update, target, rule_type=rule_type)
        self.update(target, rule_type="prohibited", icon_key=self.key(self.prohibited))
        self.set_active(self.prohibited, False)
        self.assertIssue("rule_icon_category_mismatch", self.update, target, rule_type="permitted")
        self.update(target, rule_type="conditional", icon_key=None)
        bundled = self.ordinance(self.rule("no_fishing.png", "prohibited"))
        self.update(bundled, rule_type="permitted")

    def test_records_with_archived_or_unknown_keys_stay_readable(self):
        target = self.ordinance(self.rule(self.key(self.allowed)), self.rule("gone.png", "prohibited"))
        self.set_active(self.allowed, False)
        response = self.call("get", "operational-ordinance-rules", None, self.staff, ordinance_id=target)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        rows = body["results"] if isinstance(body, dict) else body
        self.assertEqual({row["icon_key"] for row in rows}, {self.key(self.allowed), "gone.png"})

    def test_referenced_icons_cannot_be_deleted_or_recategorized_but_can_be_renamed_and_archived(self):
        target = self.ordinance(self.rule(self.key(self.allowed)))
        error = self.assertConflict("icon_in_use", icons.delete_icon, actor=self.admin, icon_id=self.allowed.pk)
        self.assertEqual(error.details, {"rules": 1, "pending_proposals": 0})
        self.assertConflict("icon_category_in_use", icons.update_icon, actor=self.admin, icon_id=self.allowed.pk, category="prohibited")
        icons.update_icon(actor=self.admin, icon_id=self.allowed.pk, name="Renamed")
        self.set_active(self.allowed, False)
        self.assertEqual(self.only_rule(target).icon_key, self.key(self.allowed))
        with self.assertRaises(Exception), transaction.atomic():
            ActivityIcon.objects.filter(pk=self.allowed.pk).delete()  # the database refuses without the service too
        detail = self.call("get", "activity-icon-detail", None, self.admin, icon_id=self.allowed.pk).json()
        self.assertEqual(detail["usage"], {"rules": 1, "pending_proposals": 0})
        self.correct(target, icon_key=None)
        icons.delete_icon(actor=self.admin, icon_id=self.allowed.pk)

    def test_an_ordinance_snapshot_does_not_contain_the_generated_column(self):
        """Pending proposals compare stored snapshots: a new column in them would make every earlier proposal look stale."""
        target = self.ordinance(self.rule(self.key(self.allowed)))
        self.assertNotIn("custom_icon_id", model_row_snapshot(self.only_rule(target)))


class IconProposalTests(IconTestCase):
    def setUp(self):
        super().setUp()
        self.item = self.icon()
        self.key_ = self.key(self.item)

    def json(self, *rules, **values):
        payload = self.payload(*rules, **values)
        payload["mpa_associations"][0]["mpa_id"] = str(self.mpa_id)
        return payload

    def submit(self, *rules, action="create", target=None, payload=None):
        return submit_approval_request(requester=self.staff, request_type="ordinance", action=action, target_ordinance_id=target, reason="Proposal.",
                                       proposed_payload=payload or self.json(*rules))

    def test_submission_is_validated_like_any_writer(self):
        self.set_active(self.item, False)
        self.assertIssue("rule_icon_archived", self.submit, self.rule(self.key_))
        self.set_active(self.item, True)
        self.assertIssue("rule_icon_category_mismatch", self.submit, self.rule(self.key_, "prohibited"))
        self.assertIssue("rule_icon_invalid", self.submit, self.rule(f"custom:{uuid.uuid4()}"))
        self.assertEqual(ApprovalRequest.objects.count(), 0)

    def test_pending_references_protect_the_icon_until_the_decision(self):
        request = self.submit(self.rule(self.key_))
        self.assertEqual(icons.icon_usage(self.item.pk), {"rules": 0, "pending_proposals": 1})
        self.assertConflict("icon_in_use", icons.delete_icon, actor=self.admin, icon_id=self.item.pk)
        self.assertConflict("icon_category_in_use", icons.update_icon, actor=self.admin, icon_id=self.item.pk, category="prohibited")
        reject_request(request.pk, self.admin, "No.")
        icons.delete_icon(actor=self.admin, icon_id=self.item.pk)
        request.refresh_from_db()
        self.assertIn(self.key_, str(request.proposed_payload), "history keeps the rejected proposal as submitted")

    def test_approval_applies_a_valid_icon(self):
        approved = approve_request(self.submit(self.rule(self.key_)).pk, self.admin)
        self.assertEqual(self.only_rule(approved.result_ordinance_id).icon_key, self.key_)
        self.assertEqual(icons.icon_usage(self.item.pk), {"rules": 1, "pending_proposals": 0})

    def test_approval_revalidates_and_changes_nothing_when_refused(self):
        request = self.submit(self.rule(self.key_))
        self.set_active(self.item, False)
        self.assertIssue("rule_icon_archived", approve_request, request.pk, self.admin)
        request.refresh_from_db()
        self.assertEqual((request.status, Ordinance.objects.count()), ("pending", 0))
        self.set_active(self.item, True)
        approve_request(request.pk, self.admin)

    def test_correction_proposal(self):
        target = self.ordinance(self.rule("no_fishing.png"))
        change = {"correction_reason": "Fix", "source_reference": "Ref", "rules": [{"rule_id": str(self.only_rule(target).rule_id), "icon_key": self.key_}]}
        request = self.submit(action="update", target=target, payload=change)
        self.assertConflict("icon_in_use", icons.delete_icon, actor=self.admin, icon_id=self.item.pk)
        self.set_active(self.item, False)
        self.assertIssue("rule_icon_archived", approve_request, request.pk, self.admin)
        self.set_active(self.item, True)
        approve_request(request.pk, self.admin)
        self.assertEqual(self.only_rule(target).icon_key, self.key_)

    def test_amend_replace_and_repeal_proposals(self):
        for action in ("amend", "replace", "repeal"):
            with self.subTest(action=action):
                self.mpa_id = uuid.uuid4()  # one MPA per action, so the legal outcome is never ambiguous
                with connection.cursor() as cursor:
                    cursor.execute("INSERT INTO mpas (mpa_id, name, mpa_type, status) VALUES (%s, %s, 'marine sanctuary', 'active')", [self.mpa_id, f"Icon {action}"])
                target = self.ordinance(self.rule(self.key_), primary=True)
                payload = {**self.json(self.rule(self.key_)), "metadata": {**self.json()["metadata"], "source_reference": "Ordinance, Section 1"}, "effective_date": timezone.localdate().isoformat(), "relationship_note": "Ordinance, Section 1"}
                with transaction.atomic():
                    try:
                        request = self.submit(action=action, target=target, payload=payload)
                    except (DomainValidationError, ApprovalWorkflowError) as exc:
                        self.fail([(issue.code, issue.message, issue.details) for issue in exc.result.errors])
                self.set_active(self.item, False)
                self.assertIssue("rule_icon_archived", approve_request, request.pk, self.admin)
                reject_request(request.pk, self.admin, "Archived icon.")
                self.assertIssue("rule_icon_archived", self.submit, action=action, target=target, payload=payload)
                self.set_active(self.item, True)
                result = approve_request(self.submit(action=action, target=target, payload=payload).pk, self.admin)
                self.assertEqual(self.only_rule(result.result_ordinance_id).icon_key, self.key_)

    def test_new_mpa_proposal_and_admin_manual_entry(self):
        from apps.domain.services.approvals.test_mpa_create_operation import entry_payload

        def payload(key, number):
            values = entry_payload(name=f"Icon Reef {number}", short_name=f"IR {number}")
            values["ordinance"]["ordinance_number"] = number
            values["rules"][0]["icon_key"] = key
            return values

        submit = lambda values: submit_approval_request(requester=self.staff, request_type="mpa", action="create", proposed_payload=values, reason="New MPA.")
        self.assertIssue("rule_icon_invalid", submit, payload(f"custom:{uuid.uuid4()}", "901"))
        request = submit(payload(self.key_, "902"))
        self.assertConflict("icon_in_use", icons.delete_icon, actor=self.admin, icon_id=self.item.pk)
        self.set_active(self.item, False)
        self.assertIssue("rule_icon_archived", approve_request, request.pk, self.admin)
        response = self.call("post", "manual-mpa-entry-create", payload(self.key_, "903"), self.admin)
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("rule_icon_archived", response.content.decode())
        self.set_active(self.item, True)
        approve_request(request.pk, self.admin)
        self.assertEqual(Mpa.objects.filter(name="Icon Reef 902").count(), 1)
        self.assertEqual(OrdinanceRule.objects.filter(icon_key=self.key_).count(), 1)
