"""Shared PPC MPA email presentation (plain text + simple HTML) and user-facing time formatting.

Pure functions only: no database, no settings lookups, no network. Delivery stays in the existing code paths
(``send_mail`` in ``apps.identity.services`` and ``apps.research.emails``); this module only builds the message bodies.

Design rules
- Plain text is the primary, complete message; the HTML alternative carries exactly the same facts, so a client that shows
  only text loses nothing.
- No remote images, fonts, scripts or tracking: inline CSS, a system font stack, one centred 560px card that stacks on phones.
- Every dynamic value is HTML-escaped. Secrets (OTP codes, claim links) are rendered only where the caller passes them in.
- No claim of government endorsement and no invented contact details; the footer says only what the message is.
"""

import math
from datetime import datetime
from html import escape
from zoneinfo import ZoneInfo

SYSTEM_NAME = "PPC MPA"
SYSTEM_FULL_NAME = "Puerto Princesa Marine Protected Area Management System"
SUBJECT_PREFIX = f"{SYSTEM_NAME}: "
MANILA = ZoneInfo("Asia/Manila")
FOOTER_LINES = (
    f"Sent automatically by {SYSTEM_NAME} ({SYSTEM_FULL_NAME}). Please do not reply to this message.",
)

_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def subject(text):
    """A descriptive subject that always identifies the system."""
    return f"{SUBJECT_PREFIX}{text}"


def format_duration(seconds):
    """An exact human duration. It NEVER rounds up, so text can never claim more time than exists: partial seconds are dropped,
    and a span that is not a whole number of minutes is spelled out.

    30 -> '30 seconds', 90 -> '1 minute 30 seconds', 180 -> '3 minutes', 600 -> '10 minutes', 5400 -> '1 hour 30 minutes'."""
    whole = int(math.floor(seconds))
    if whole < 1:
        return "less than a second"
    hours, rest = divmod(whole, 3600)
    minutes, secs = divmod(rest, 60)
    parts = []
    for amount, unit in ((hours, "hour"), (minutes, "minute"), (secs, "second")):
        if amount:
            parts.append(f"{amount} {unit}" + ("" if amount == 1 else "s"))
    return " ".join(parts)


def format_manila_time(value):
    """A timestamp for people, in Philippine time with an explicit label: '24 Nov 2026, 2:05 PM Philippine Time (UTC+8)'.

    Storage and calculations stay in UTC; this is display only. Naive values are rejected rather than guessed."""
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise ValueError("A timezone-aware datetime is required.")
    local = value.astimezone(MANILA)
    hour = local.hour % 12 or 12
    meridiem = "AM" if local.hour < 12 else "PM"
    return f"{local.day} {_MONTHS[local.month - 1]} {local.year}, {hour}:{local.minute:02d} {meridiem} Philippine Time (UTC+8)"


def compose_email(
    *,
    heading,
    paragraphs=(),
    code_label=None,
    code=None,
    details=(),
    link_url=None,
    link_label=None,
    link_intro=None,
    notices=(),
    closing=(),
):
    """Returns ``(text_body, html_body)``.

    ``code_label``/``code``: the sentence 'Your login verification code is' and the value; the text form is exactly
    ``"<code_label>: <code>"``. ``details``: ``(label, value)`` pairs. ``link_url``: shown as a button AND as the full URL
    on its own line (so it works in text-only clients). ``notices``: short safety lines. ``closing``: final paragraphs.
    """
    paragraphs = [p for p in paragraphs if p]
    closing = [p for p in closing if p]
    notices = [n for n in notices if n]

    text = [SYSTEM_NAME, heading, ""]
    for paragraph in paragraphs:
        text += [paragraph, ""]
    if code is not None:
        text += [f"{code_label}: {code}", ""]
    for label, value in details:
        text.append(f"{label}: {value}")
    if details:
        text.append("")
    if link_url:
        if link_intro:
            text.append(link_intro)
        text += [link_url, ""]
    if notices:
        text += [f"- {notice}" for notice in notices]
        text.append("")
    for paragraph in closing:
        text += [paragraph, ""]
    text += ["--", *FOOTER_LINES]
    text_body = "\n".join(text) + "\n"

    p_style = "margin:0 0 14px 0;font-size:16px;line-height:1.5;color:#1b2b34;"
    parts = []
    for paragraph in paragraphs:
        parts.append(f'<p style="{p_style}">{escape(paragraph)}</p>')
    if code is not None:
        parts.append(
            f'<p style="{p_style}margin-bottom:6px;">{escape(code_label)}:</p>'
            '<p style="margin:0 0 18px 0;padding:14px 12px;background:#eef4f7;border:1px solid #c9d8e0;border-radius:8px;'
            "text-align:center;font-family:Consolas,'Courier New',monospace;font-size:30px;font-weight:700;"
            f'letter-spacing:6px;color:#0b3a4f;">{escape(str(code))}</p>'
        )
    if details:
        rows = "".join(
            f'<tr><td style="padding:4px 12px 4px 0;vertical-align:top;font-size:14px;color:#51646e;">{escape(label)}</td>'
            f'<td style="padding:4px 0;font-size:15px;color:#1b2b34;">{escape(str(value))}</td></tr>'
            for label, value in details
        )
        parts.append(f'<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px 0;">{rows}</table>')
    if link_url:
        safe_url = escape(link_url, quote=True)
        if link_intro:
            parts.append(f'<p style="{p_style}">{escape(link_intro)}</p>')
        parts.append(
            f'<p style="margin:0 0 12px 0;"><a href="{safe_url}" style="display:inline-block;padding:12px 20px;background:#0b5c7a;'
            f'color:#ffffff;text-decoration:none;border-radius:6px;font-size:16px;font-weight:600;">{escape(link_label or "Open")}</a></p>'
            f'<p style="margin:0 0 16px 0;font-size:13px;line-height:1.4;color:#51646e;word-break:break-all;">'
            f'If the button does not work, copy this address into your browser:<br>{escape(link_url)}</p>'
        )
    if notices:
        items = "".join(f'<li style="margin:0 0 6px 0;">{escape(notice)}</li>' for notice in notices)
        parts.append(
            '<div style="margin:0 0 16px 0;padding:12px 14px;background:#fff7e6;border:1px solid #e8c880;border-radius:8px;">'
            f'<ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.45;color:#4a3a10;">{items}</ul></div>'
        )
    for paragraph in closing:
        parts.append(f'<p style="{p_style}">{escape(paragraph)}</p>')

    footer = "".join(f'<p style="margin:0 0 6px 0;">{escape(line)}</p>' for line in FOOTER_LINES)
    html_body = (
        '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">'
        f"<title>{escape(heading)}</title></head>"
        '<body style="margin:0;padding:0;background:#f2f5f7;">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f5f7;">'
        '<tr><td align="center" style="padding:20px 12px;">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="max-width:560px;background:#ffffff;border:1px solid #d9e2e8;border-radius:10px;'
        "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;\">"
        '<tr><td style="padding:16px 24px;background:#0b3a4f;border-radius:10px 10px 0 0;">'
        f'<span style="font-size:18px;font-weight:700;color:#ffffff;letter-spacing:.5px;">{SYSTEM_NAME}</span>'
        f'<span style="display:block;font-size:12px;color:#bcd3de;">{escape(SYSTEM_FULL_NAME)}</span></td></tr>'
        f'<tr><td style="padding:24px;"><h1 style="margin:0 0 16px 0;font-size:20px;line-height:1.3;color:#0b3a4f;">{escape(heading)}</h1>'
        + "".join(parts)
        + "</td></tr>"
        f'<tr><td style="padding:14px 24px;border-top:1px solid #e3eaee;font-size:12px;line-height:1.4;color:#667881;">{footer}</td></tr>'
        "</table></td></tr></table></body></html>"
    )
    return text_body, html_body
