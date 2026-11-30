"""Regression tests for the Django REST framework 3.18.3 and UTF-8 security corrections (backend/README.md, "Request, geometry, and result limits").

Inputs are small on purpose: the tests count work and decoded size instead of exhausting anything.
"""
import bz2
import codecs
import encodings.aliases
import json
import zlib
from io import BytesIO
from unittest.mock import patch

from django.core.cache import cache
from django.http.response import HttpResponse
from django.test import RequestFactory, SimpleTestCase, override_settings
from django.urls import resolve
from django.utils.http import parse_header_parameters
from rest_framework.exceptions import NotAcceptable, ParseError
from rest_framework.negotiation import DefaultContentNegotiation
from rest_framework.renderers import JSONRenderer
from rest_framework.request import Request
from rest_framework.settings import api_settings

from apps.api.serializers import OrdinanceCorrectionSerializer
from apps.core.parsers import BoundedJSONParser, PayloadTooLarge
from apps.core.views import health
from apps.domain.services.approvals.errors import ApprovalRequestConflict
from apps.domain.services.approvals.proposals import serializer_payload_validator
from apps.research.renderers import GeoJSONRenderer

factory = RequestFactory()


def parse(body, content_type):
    return Request(factory.generic("POST", "/x", body, content_type=content_type), parsers=[BoundedJSONParser()]).data


class RequestBodyCharsetTests(SimpleTestCase):
    """CVE-2026-114136."""

    def test_a_byte_codec_named_as_charset_is_never_applied_to_the_body(self):
        document = b'{"a":"' + b"x" * 4096 + b'"}'
        for charset, body in (("zlib_codec", zlib.compress(document)), ("zlib", zlib.compress(document)), ("bz2_codec", bz2.compress(document)), ("hex_codec", b"7b7d"), ("base64_codec", b"e30=")):
            with self.subTest(charset), patch("rest_framework.parsers.codecs.getreader", wraps=codecs.getreader) as reader:
                with self.assertRaises(ParseError):
                    parse(body, f"application/json; charset={charset}")
                reader.assert_not_called()

    def test_a_byte_codec_cannot_hide_nesting_from_the_limit(self):
        body = zlib.compress(b'{"a":' + b"[" * 150 + b"]" * 150 + b"}")
        with self.assertRaises(ParseError):
            parse(body, "application/json; charset=zlib_codec")

    def test_ordinary_json_requests_still_parse(self):
        text = '{"name":"Señor ₱"}'
        for body, content_type in ((text.encode(), "application/json"), (text.encode(), "application/json; charset=utf-8"), (text.encode(), 'application/json; charset="UTF-8"')):
            with self.subTest(content_type):
                self.assertEqual(parse(body, content_type), json.loads(body))

    def test_the_nesting_limit_is_unchanged(self):
        self.assertIsNotNone(parse(b"[" * 100 + b"]" * 100, "application/json"))
        with self.assertRaisesMessage(ParseError, "JSON request nesting is too deep."):
            parse(b"[" * 101 + b"]" * 101, "application/json")

    @override_settings(API_MAX_REQUEST_BYTES=32)
    def test_the_bounded_parser_still_enforces_the_size_limit_behind_drf(self):
        self.assertEqual(parse(b'{"a":"' + b"x" * 24 + b'"}', "application/json"), {"a": "x" * 24})
        with self.assertRaises(PayloadTooLarge):
            parse(b'{"a":"' + b"x" * 25 + b'"}', "application/json")


class Utf8OnlyTests(SimpleTestCase):
    """JSON request bodies are decoded as UTF-8 only, whatever the client declares."""

    def test_utf8_declarations_and_aliases_are_accepted(self):
        body = '{"name":"Señor ₱ 海"}'.encode()
        for content_type in ("application/json", "application/json;", "application/json; version=1", *(f"application/json; charset={name}" for name in ("utf-8", "UTF-8", "utf8", "UTF_8", "Utf8", '"utf-8"', "cp65001"))):
            with self.subTest(content_type):
                self.assertEqual(parse(body, content_type), {"name": "Señor ₱ 海"})

    def test_every_other_charset_is_refused_before_anything_is_decoded(self):
        aliases = {name for name in (*encodings.aliases.aliases.values(), "idna", "punycode", "utf_7", "unicode_escape", "raw_unicode_escape", "utf_8_sig", "undefined") if name != "utf_8"}
        self.assertGreater(len(aliases), 90)
        for name in (*sorted(aliases), "no-such-charset", "utf-9", '""', "utf-8x"):
            with self.subTest(name), patch("rest_framework.parsers.codecs.getreader", wraps=codecs.getreader) as reader, patch.object(BoundedJSONParser, "_ensure_bounded_nesting") as nesting:
                with self.assertRaisesMessage(ParseError, "Unsupported charset in request Content-Type header. Use UTF-8."):
                    parse(b"{}", f"application/json; charset={name}")
                reader.assert_not_called()
                nesting.assert_not_called()

    def test_the_resolved_encoding_is_checked_too(self):
        for encoding in ("utf-16", "punycode", "zlib_codec"):
            with self.subTest(encoding), self.assertRaises(ParseError):
                BoundedJSONParser().parse(BytesIO(b"{}"), "application/json", {"encoding": encoding})
        self.assertEqual(BoundedJSONParser().parse(BytesIO(b"{}"), "application/json", {"encoding": "utf8"}), {})

    @override_settings(DEFAULT_CHARSET="latin-1")
    def test_the_body_is_utf8_even_if_the_response_charset_is_not(self):
        self.assertEqual(BoundedJSONParser().parse(BytesIO('"ñ"'.encode()), "application/json"), "ñ")

    def test_an_encoded_charset_parameter_is_refused(self):
        with self.assertRaises(ParseError):
            parse(b"{}", "application/json; charset*=us-ascii''utf-16")

    def test_the_last_of_several_charsets_decides(self):
        with self.assertRaises(ParseError):
            parse(b"{}", "application/json; charset=utf-8; charset=utf-7")

    def test_other_charsets_cannot_hide_nesting_from_the_limit(self):
        deep = '{"a":' + "[" * 150 + "]" * 150 + "}"
        for charset, body in (("utf-7", deep.replace("[", "+AFs-").replace("]", "+AF0-").encode()), ("cp037", deep.encode("cp037")), ("cp500", deep.encode("cp500")),
                              ("unicode_escape", deep.encode()), ("utf-16", deep.encode("utf-16")), ("utf-32", deep.encode("utf-32"))):
            with self.subTest(charset), self.assertRaises(ParseError):
                parse(body, f"application/json; charset={charset}")

    def test_malformed_utf8_is_a_controlled_error(self):
        for body in (b"\xff", b'{"a":"\xff"}', b'{"a":"\xc3"}', b'{"a":"\xc0\xaf"}', b'{"a":"\xed\xa0\x80"}', b'{"a":"\xf4\x90\x80\x80"}', '{"a":1}'.encode("utf-16"), b"\xef\xbb\xbf{}"):
            with self.subTest(body), self.assertRaises(ParseError):
                parse(body, "application/json")

    def test_endpoints_refuse_it_with_400_and_still_answer_ordinary_requests(self):
        login = resolve("/api/v1/auth/login/").func
        for content_type, status, key in (("application/json", 400, "password"), ("application/json; charset=utf-8", 400, "password"), ("application/json; charset=utf-7", 400, "detail"),
                                          ("application/json; charset=no-such-charset", 400, "detail"), ("application/x-www-form-urlencoded", 415, "detail")):
            with self.subTest(content_type):
                cache.clear()
                response = login(factory.generic("POST", "/api/v1/auth/login/", b'{"email":"a@example.invalid"}', content_type=content_type))
                self.assertEqual(response.status_code, status)
                self.assertIn(key, response.data)

    def test_requests_without_a_body_ignore_the_charset(self):
        self.assertEqual(health(factory.get("/api/v1/health/", CONTENT_TYPE="application/json; charset=utf-16")).status_code, 200)


class ContentNegotiationTests(SimpleTestCase):
    """CVE-2026-114138."""

    def setUp(self):
        cache.clear()

    def call(self, accept=None):
        """The health endpoint with an Accept header; returns the response and how many header characters were parsed."""
        parsed = []

        def counting(line, *args, **kwargs):
            parsed.append(len(line))
            return parse_header_parameters(line, *args, **kwargs)

        headers = {} if accept is None else {"HTTP_ACCEPT": accept}
        with patch("rest_framework.utils.mediatypes.parse_header_parameters", side_effect=counting):
            response = health(factory.get("/api/v1/health/", **headers))
        self.assertIsInstance(response, HttpResponse)
        return response, sum(parsed)

    def test_long_media_types_are_not_parsed(self):
        token = 'a/b;x="' + ";" * 1000 + '"'
        response, work = self.call(token)
        self.assertEqual(response.status_code, 406)
        self.assertLess(work, 512)

    def test_work_is_bounded_however_many_media_types_are_listed(self):
        few, work_few = self.call(",".join(f"a/b;x{i}=1" for i in range(64)))
        many, work_many = self.call(",".join(f"a/b;x{i}=1" for i in range(640)))
        self.assertEqual((few.status_code, many.status_code), (406, 406))
        # 64 entries are parsed at most once each, also for the second negotiation of the error response.
        self.assertLessEqual(work_many, work_few + 64)
        self.assertLess(work_few, 2 * 64 * len("a/b;x63=1"))

    def test_an_unusable_entry_does_not_discard_the_usable_one(self):
        self.assertEqual(self.call("a/b;x=" + "y" * 300 + ", application/json")[0].status_code, 200)

    def test_ordinary_accept_headers(self):
        for accept, status in ((None, 200), ("*/*", 200), ("application/json", 200), ("application/*", 200), ("application/json, text/plain, */*", 200),
                               ("text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8", 200), ("application/json; indent=2", 200), ("text/xml", 406), ("", 406)):
            with self.subTest(accept):
                self.assertEqual(self.call(accept)[0].status_code, status)

    def test_research_geojson_negotiation(self):
        renderers = [GeoJSONRenderer(), JSONRenderer()]
        for accept, expected in (("*/*", GeoJSONRenderer), ("application/geo+json", GeoJSONRenderer), ("application/json", JSONRenderer), ("application/*", GeoJSONRenderer),
                                 ("*/*, application/json", JSONRenderer), ("application/geo+json, application/json", GeoJSONRenderer)):
            with self.subTest(accept):
                renderer, _ = DefaultContentNegotiation().select_renderer(Request(factory.get("/x", HTTP_ACCEPT=accept)), renderers)
                self.assertIsInstance(renderer, expected)
        with self.assertRaises(NotAcceptable):
            DefaultContentNegotiation().select_renderer(Request(factory.get("/x", HTTP_ACCEPT="text/csv")), renderers)


class NestedErrorFormatTests(SimpleTestCase):
    """The public error format of nested lists: one entry per submitted item, `{}` for the valid ones."""

    PAYLOAD = {"correction_reason": "r", "source_reference": "s", "rules": [{"rule_id": "00000000-0000-4000-8000-000000000001", "description": "Valid."}, {"rule_id": "not a uuid"}, {}]}

    def assertListFormat(self, errors):
        self.assertIsInstance(errors["rules"], list)
        self.assertEqual(len(errors["rules"]), 3)
        self.assertEqual(errors["rules"][0], {})
        self.assertEqual(set(errors["rules"][1]), {"rule_id"})
        self.assertEqual(set(errors["rules"][2]), {"rule_id"})

    def test_the_compatibility_setting_is_in_effect(self):
        self.assertIs(api_settings.LIST_SERIALIZER_ERRORS_AS_DICT, False)

    def test_serializer_errors_keep_the_list_format(self):
        serializer = OrdinanceCorrectionSerializer(data=self.PAYLOAD)
        self.assertFalse(serializer.is_valid())
        self.assertListFormat(json.loads(json.dumps(serializer.errors)))

    def test_proposal_errors_keep_the_list_format(self):
        with self.assertRaises(ApprovalRequestConflict) as caught:
            serializer_payload_validator(OrdinanceCorrectionSerializer)(self.PAYLOAD)
        issue = caught.exception.result.errors[0]
        self.assertEqual(issue.code, "approval_payload_invalid")
        self.assertListFormat(issue.details["errors"])
