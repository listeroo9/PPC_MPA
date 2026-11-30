import codecs
from io import BytesIO

from django.conf import settings
from django.utils.http import parse_header_parameters
from rest_framework.exceptions import APIException, ParseError
from rest_framework.parsers import JSONParser


MAX_JSON_NESTING = 100


class PayloadTooLarge(APIException):
    status_code = 413
    default_detail = "Request body exceeds the allowed size."
    default_code = "payload_too_large"


class BoundedJSONParser(JSONParser):
    @staticmethod
    def _ensure_bounded_nesting(body):
        nesting = 0
        inside_string = False
        escaped = False
        for character in body:
            if inside_string:
                if escaped:
                    escaped = False
                elif character == ord("\\"):
                    escaped = True
                elif character == ord('"'):
                    inside_string = False
                continue
            if character == ord('"'):
                inside_string = True
            elif character in (ord("{"), ord("[")):
                nesting += 1
                if nesting > MAX_JSON_NESTING:
                    raise ParseError("JSON request nesting is too deep.")
            elif character in (ord("}"), ord("]")):
                nesting -= 1

    @staticmethod
    def _require_utf8(media_type, parser_context):
        """JSON exchanged between systems is UTF-8 (RFC 8259). The nesting check reads raw bytes, so another encoding could bypass it."""
        # Django ignores a charset it does not know, so the declared name is checked as well as the resolved encoding.
        try:
            declared = parse_header_parameters(media_type or "")[1].get("charset")
            for name in (declared, parser_context.get("encoding")):
                if name is not None and codecs.lookup(name).name != "utf-8":
                    raise LookupError(name)
        except (LookupError, ValueError) as exc:
            raise ParseError("Unsupported charset in request Content-Type header. Use UTF-8.") from exc

    def parse(self, stream, media_type=None, parser_context=None):
        parser_context = {**(parser_context or {})}
        self._require_utf8(media_type, parser_context)
        parser_context["encoding"] = "utf-8"
        body = bytearray()
        while len(body) <= settings.API_MAX_REQUEST_BYTES:
            chunk = stream.read(
                settings.API_MAX_REQUEST_BYTES + 1 - len(body)
            )
            if not chunk:
                break
            body.extend(chunk)
        if len(body) > settings.API_MAX_REQUEST_BYTES:
            raise PayloadTooLarge
        body_bytes = bytes(body)
        self._ensure_bounded_nesting(body_bytes)
        try:
            return super().parse(BytesIO(body_bytes), media_type, parser_context)
        except RecursionError as exc:
            raise ParseError("JSON request nesting is too deep.") from exc
