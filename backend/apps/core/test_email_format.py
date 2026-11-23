"""Unit tests for the shared email presentation and time formatting (pure functions: no database, no network)."""

import re
from datetime import datetime, timedelta, timezone as dt_timezone
from html.parser import HTMLParser

from django.test import SimpleTestCase

from apps.core.email_format import (
    FOOTER_LINES,
    SUBJECT_PREFIX,
    compose_email,
    format_duration,
    format_manila_time,
    subject,
)

CLAIM = "https://app.example.test/research/claim#ppcc_abcdef012345_" + "A" * 43


class _Collector(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.attrs = []
        self.text = []

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        self.attrs += attrs

    def handle_data(self, data):
        self.text.append(data)


class DurationTests(SimpleTestCase):
    def test_configured_periods_are_described_exactly(self):
        cases = {
            1: "1 second", 30: "30 seconds", 45: "45 seconds", 60: "1 minute", 90: "1 minute 30 seconds", 120: "2 minutes",
            180: "3 minutes", 300: "5 minutes", 600: "10 minutes", 900: "15 minutes", 3600: "1 hour", 5400: "1 hour 30 minutes",
        }
        for seconds, expected in cases.items():
            with self.subTest(seconds=seconds):
                self.assertEqual(format_duration(seconds), expected)

    def test_a_duration_is_never_rounded_up(self):
        self.assertEqual(format_duration(299.9), "4 minutes 59 seconds")
        self.assertEqual(format_duration(61), "1 minute 1 second")
        self.assertEqual(format_duration(89.99), "1 minute 29 seconds")
        self.assertEqual(format_duration(7200), "2 hours")
        self.assertEqual(format_duration(0.9), "less than a second")
        self.assertEqual(format_duration(0), "less than a second")
        for seconds in (1, 7, 29.5, 30, 59, 61, 90, 119, 179.99, 180, 3599, 5430):  # the wording's value never exceeds the input
            self.assertLessEqual(self.parsed_seconds(format_duration(seconds)), seconds, seconds)

    @staticmethod
    def parsed_seconds(text):
        units = {"hour": 3600, "minute": 60, "second": 1}
        return sum(int(n) * units[u.rstrip("s")] for n, u in re.findall(r"(\d+) (hours?|minutes?|seconds?)", text))


class ManilaTimeTests(SimpleTestCase):
    def test_utc_is_shown_in_philippine_time_with_a_label(self):
        self.assertEqual(
            format_manila_time(datetime(2026, 11, 24, 6, 5, tzinfo=dt_timezone.utc)),
            "24 Nov 2026, 2:05 PM Philippine Time (UTC+8)",
        )

    def test_date_rolls_over_and_noon_midnight_are_correct(self):
        self.assertEqual(format_manila_time(datetime(2026, 12, 31, 20, 0, tzinfo=dt_timezone.utc)), "1 Jan 2027, 4:00 AM Philippine Time (UTC+8)")
        self.assertEqual(format_manila_time(datetime(2026, 6, 1, 4, 0, tzinfo=dt_timezone.utc)), "1 Jun 2026, 12:00 PM Philippine Time (UTC+8)")
        self.assertEqual(format_manila_time(datetime(2026, 6, 1, 16, 7, tzinfo=dt_timezone.utc)), "2 Jun 2026, 12:07 AM Philippine Time (UTC+8)")

    def test_an_offset_aware_value_in_another_zone_is_converted(self):
        plus_two = dt_timezone(timedelta(hours=2))
        self.assertEqual(format_manila_time(datetime(2026, 3, 5, 10, 30, tzinfo=plus_two)), "5 Mar 2026, 4:30 PM Philippine Time (UTC+8)")

    def test_naive_values_are_rejected_not_guessed(self):
        with self.assertRaises(ValueError):
            format_manila_time(datetime(2026, 1, 1, 0, 0))


class ComposeEmailTests(SimpleTestCase):
    def full(self, **overrides):
        values = dict(
            heading="Your sign-in verification code",
            paragraphs=["Use this code to finish signing in."],
            code_label="Your login verification code is",
            code="123456",
            details=[("Requester", "Dr. <b>Maria</b> & Co"), ("Submitted", "24 Nov 2026, 2:05 PM Philippine Time (UTC+8)")],
            link_intro="Open it here:",
            link_url=CLAIM,
            link_label="Claim your access",
            notices=["This code expires in 5 minutes.", "Do not share this code with anyone."],
            closing=["If you did not request this, ignore this email."],
        )
        values.update(overrides)
        return compose_email(**values)

    def test_subject_always_identifies_the_system(self):
        self.assertEqual(subject("Verify your email address"), "PPC MPA: Verify your email address")
        self.assertTrue(subject("x").startswith(SUBJECT_PREFIX))

    def test_plain_text_is_complete_and_keeps_the_code_sentence_and_link_on_their_own_lines(self):
        text, _html = self.full()
        self.assertTrue(text.startswith("PPC MPA\nYour sign-in verification code\n"))
        self.assertIn("Your login verification code is: 123456\n", text)
        self.assertIn("\n" + CLAIM + "\n", text)
        self.assertIn("- This code expires in 5 minutes.\n", text)
        self.assertIn("Requester: Dr. <b>Maria</b> & Co", text)  # text is not HTML: no escaping, no markup
        for line in FOOTER_LINES:
            self.assertIn(line, text)
        self.assertNotIn("<", text.replace("<b>Maria</b>", ""))

    def test_html_carries_the_same_facts_and_escapes_every_dynamic_value(self):
        text, html = self.full()
        collector = _Collector()
        collector.feed(html)
        visible = " ".join(collector.text)
        for fact in ("123456", "Use this code to finish signing in.", "This code expires in 5 minutes.", "Do not share this code with anyone.",
                     "If you did not request this, ignore this email.", "Submitted", "24 Nov 2026, 2:05 PM Philippine Time (UTC+8)", CLAIM):
            self.assertIn(fact, visible, fact)
        self.assertIn("Dr. <b>Maria</b> & Co", visible)  # shown literally: it was escaped, never interpreted as markup
        self.assertNotIn("<b>", html)
        self.assertIn("&lt;b&gt;Maria&lt;/b&gt; &amp; Co", html)
        self.assertIn(f'href="{CLAIM}"', html)  # the fragment-bearing link is intact; no query string was added
        self.assertNotIn("?", CLAIM)
        self.assertIn('lang="en"', html)
        self.assertIn('name="viewport"', html)

    def test_html_uses_no_remote_assets_scripts_or_tracking(self):
        _text, html = self.full()
        collector = _Collector()
        collector.feed(html)
        for forbidden in ("img", "script", "link", "iframe", "style", "object", "form", "video", "audio"):
            self.assertNotIn(forbidden, collector.tags, forbidden)
        self.assertEqual([v for k, v in collector.attrs if k in {"src", "srcset", "background"}], [])
        self.assertNotIn("@import", html)
        self.assertNotRegex(html, r"url\(")
        self.assertEqual([v for k, v in collector.attrs if k == "href"], [CLAIM])  # the only URL is the one the caller passed
        self.assertNotIn("http://", html)  # no plain-http resources

    def test_optional_parts_can_be_omitted(self):
        text, html = compose_email(heading="Update", paragraphs=["Hello,"], closing=["Goodbye."])
        self.assertNotIn("123456", text)
        self.assertNotIn("href=", html)
        self.assertNotIn("- ", text.split("--")[0])
        self.assertTrue(re.search(r"\n--\nSent automatically by PPC MPA", text))


class GmailStyleSmtpSettingsTests(SimpleTestCase):
    """The existing production SMTP validation already accepts Gmail-shaped settings (placeholders only; no network)."""

    BASE = {
        "EMAIL_BACKEND": "django.core.mail.backends.smtp.EmailBackend",
        "EMAIL_HOST": "smtp.gmail.com",
        "EMAIL_HOST_USER": "sender@example.invalid",
        "EMAIL_HOST_PASSWORD": "placeholder-app-password",
        "DEFAULT_FROM_EMAIL": "PPC MPA <sender@example.invalid>",
        "EMAIL_TIMEOUT": "10",
    }

    def build(self, **overrides):
        from apps.core.runtime_config import build_email_settings

        return build_email_settings({**self.BASE, **overrides}, debug=False)

    def test_starttls_on_587_is_accepted(self):
        settings_ = self.build(EMAIL_PORT="587", EMAIL_USE_TLS="true")
        self.assertEqual((settings_["EMAIL_HOST"], settings_["EMAIL_PORT"], settings_["EMAIL_USE_TLS"], settings_["EMAIL_USE_SSL"]),
                         ("smtp.gmail.com", 587, True, False))
        self.assertEqual(settings_["EMAIL_TIMEOUT"], 10)
        self.assertEqual(settings_["DEFAULT_FROM_EMAIL"], "PPC MPA <sender@example.invalid>")

    def test_implicit_tls_on_465_is_accepted(self):
        settings_ = self.build(EMAIL_PORT="465", EMAIL_USE_SSL="true")
        self.assertEqual((settings_["EMAIL_PORT"], settings_["EMAIL_USE_TLS"], settings_["EMAIL_USE_SSL"]), (465, False, True))

    def test_validation_is_not_weakened(self):
        for overrides in (
            {"EMAIL_PORT": "587"},  # no encryption selected
            {"EMAIL_PORT": "587", "EMAIL_USE_TLS": "true", "EMAIL_USE_SSL": "true"},  # both modes
            {"EMAIL_PORT": "587", "EMAIL_USE_TLS": "true", "EMAIL_HOST_PASSWORD": ""},  # missing credential
            {"EMAIL_PORT": "587", "EMAIL_USE_TLS": "true", "EMAIL_TIMEOUT": "900"},  # unbounded timeout
            {"EMAIL_PORT": "587", "EMAIL_USE_TLS": "true", "DEFAULT_FROM_EMAIL": "not-an-address"},
            {"EMAIL_PORT": "587", "EMAIL_USE_TLS": "true", "EMAIL_BACKEND": "django.core.mail.backends.console.EmailBackend"},
        ):
            with self.subTest(overrides=overrides), self.assertRaises(RuntimeError):
                self.build(**overrides)
