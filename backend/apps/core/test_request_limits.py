import json
from io import BytesIO
from unittest.mock import Mock, call, patch

from django.test import RequestFactory, SimpleTestCase, override_settings
from rest_framework.exceptions import NotFound, ParseError, ValidationError
from rest_framework.request import Request

from apps.core.middleware import RequestSizeLimitMiddleware
from apps.core.parsers import BoundedJSONParser, PayloadTooLarge
from apps.core.pagination import OperationalPageNumberPagination
from apps.core.request_limits import validate_boundary_geojson


def _ring(offset=0):
    return [
        [offset, 0],
        [offset + 1, 0],
        [offset + 1, 1],
        [offset, 1],
        [offset, 0],
    ]


class RequestSizeLimitTests(SimpleTestCase):
    @override_settings(API_MAX_REQUEST_BYTES=8)
    def test_parser_accepts_body_below_limit_without_content_length(self):
        parsed = BoundedJSONParser().parse(BytesIO(b'{"x":1}'))
        self.assertEqual(parsed, {"x": 1})

    @override_settings(API_MAX_REQUEST_BYTES=7)
    def test_parser_accepts_body_at_limit(self):
        parsed = BoundedJSONParser().parse(BytesIO(b'{"x":1}'))
        self.assertEqual(parsed, {"x": 1})

    @override_settings(API_MAX_REQUEST_BYTES=6)
    def test_parser_rejects_body_above_limit_without_reading_unbounded_input(self):
        stream = Mock()
        stream.read.side_effect = [b'{"x', b'":1}', b""]

        with self.assertRaises(PayloadTooLarge):
            BoundedJSONParser().parse(stream)

        self.assertEqual(
            [call.args[0] for call in stream.read.call_args_list],
            [7, 4],
        )

    @override_settings(API_MAX_REQUEST_BYTES=4096)
    def test_parser_returns_controlled_error_for_malformed_or_deep_json(self):
        parser = BoundedJSONParser()
        with self.assertRaises(ParseError):
            parser.parse(BytesIO(b'{"x":'))

        deeply_nested = b"[" * 1500 + b"0" + b"]" * 1500
        with self.assertRaises(ParseError):
            parser.parse(BytesIO(deeply_nested))

    @override_settings(API_MAX_REQUEST_BYTES=4)
    def test_content_length_rejects_before_view_processing(self):
        request = RequestFactory().post(
            "/api/v1/boundaries/example/",
            data=b'{"x":1}',
            content_type="application/json",
        )
        get_response = Mock()
        response = RequestSizeLimitMiddleware(get_response)(request)

        self.assertEqual(response.status_code, 413)
        self.assertEqual(
            json.loads(response.content),
            {"detail": "Request body exceeds the allowed size."},
        )
        get_response.assert_not_called()

    @override_settings(API_MAX_REQUEST_BYTES=4)
    def test_oversized_api_request_does_not_reach_boundary_service(self):
        from rest_framework.test import APIClient

        with patch(
            "apps.api.views.create_boundary_draft"
        ) as create_boundary_draft:
            response = APIClient().post(
                "/api/v1/components/00000000-0000-0000-0000-000000000001/boundaries/",
                data={"geometry": {"type": "MultiPolygon", "coordinates": []}},
                format="json",
            )

        self.assertEqual(response.status_code, 413)
        create_boundary_draft.assert_not_called()

    def test_pagination_page_size_is_bounded_and_invalid_values_are_controlled(self):
        paginator = OperationalPageNumberPagination()
        self.assertEqual(
            paginator.get_page_size(type("Request", (), {"query_params": {}})()),
            25,
        )
        for value, expected in (("1", 1), ("100", 100), ("101", 100), ("1000000", 100)):
            with self.subTest(value=value):
                request = type(
                    "Request",
                    (),
                    {"query_params": {"page_size": value}},
                )()
                self.assertEqual(paginator.get_page_size(request), expected)

        for value in ("0", "-1", "invalid", "9" * 5000):
            with self.subTest(value=value):
                request = type(
                    "Request",
                    (),
                    {"query_params": {"page_size": value}},
                )()
                with self.assertRaises(ValidationError) as raised:
                    paginator.get_page_size(request)
                self.assertEqual(raised.exception.status_code, 400)

    def test_pagination_page_two_and_invalid_page_numbers_are_controlled(self):
        paginator = OperationalPageNumberPagination()
        request = Request(
            RequestFactory().get("/api/v1/incidents/?page=2&page_size=100")
        )
        page = paginator.paginate_queryset(list(range(150)), request)
        response = paginator.get_paginated_response(page)

        self.assertEqual(len(page), 50)
        self.assertEqual(page[0], 100)
        self.assertEqual(response.data["count"], 150)
        self.assertIsNotNone(response.data["previous"])
        self.assertIsNone(response.data["next"])

        for value in ("0", "-1", "not-a-number", "9" * 5000):
            with self.subTest(page=value):
                invalid_request = Request(
                    RequestFactory().get(
                        f"/api/v1/incidents/?page={value}&page_size=25"
                    )
                )
                with self.assertRaises(NotFound):
                    paginator.paginate_queryset(list(range(150)), invalid_request)


class BoundaryGeometryComplexityTests(SimpleTestCase):
    def test_polygon_vertex_count_includes_closed_ring_positions(self):
        geometry = {"type": "Polygon", "coordinates": [_ring()]}
        self.assertEqual(validate_boundary_geojson(geometry, max_vertices=5), 5)

    def test_holes_and_all_multipolygon_components_count_toward_limit(self):
        geometry = {
            "type": "MultiPolygon",
            "coordinates": [
                [_ring(), _ring(2)],
                [_ring(4)],
            ],
        }
        self.assertEqual(validate_boundary_geojson(geometry, max_vertices=15), 15)
        with self.assertRaisesRegex(ValueError, "too complex"):
            validate_boundary_geojson(geometry, max_vertices=14)

    def test_unclosed_ring_and_unsupported_geometry_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "closed"):
            validate_boundary_geojson(
                {"type": "Polygon", "coordinates": [_ring()[:-1]]}
            )
        with self.assertRaisesRegex(ValueError, "Polygon or MultiPolygon"):
            validate_boundary_geojson(
                {"type": "GeometryCollection", "geometries": []}
            )

    @override_settings(MAX_GEOMETRY_VERTICES=4)
    def test_service_rejects_complexity_before_geos_construction(self):
        from apps.domain.services.boundary_versions import _geometry_from_geojson

        with patch(
            "apps.domain.services.boundary_versions.GEOSGeometry"
        ) as geos_geometry:
            with self.assertRaisesRegex(ValueError, "too complex"):
                _geometry_from_geojson(
                    {"type": "Polygon", "coordinates": [_ring()]}
                )

        geos_geometry.assert_not_called()
