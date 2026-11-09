from django.test import Client, SimpleTestCase, override_settings

ALLOWED_ORIGIN = "https://portal.example.invalid"


@override_settings(CORS_ALLOWED_ORIGINS=[ALLOWED_ORIGIN], CORS_ALLOW_ALL_ORIGINS=False)
class ResearchCorsPreflightTests(SimpleTestCase):
    """The browser Researcher Portal (Phase 4C) sends `Authorization: Bearer` cross-origin.

    A preflight for that header must be allowed for the app origin on both research data endpoints,
    and must not be allowed for an unknown origin, or portal downloads would silently break.
    """

    ENDPOINTS = (
        "/api/v1/research/mpas/",
        "/api/v1/research/mpas.geojson",
        "/api/v1/research/ordinances/",
        "/api/v1/research/effectiveness-assessments/",
        "/api/v1/research/ecosystems/",
        "/api/v1/research/incident-statistics/",
    )

    def preflight(self, path, origin):
        return Client().options(
            path,
            HTTP_ORIGIN=origin,
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="GET",
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS="authorization",
        )

    def test_allowed_origin_may_send_authorization_header(self):
        for path in self.ENDPOINTS:
            with self.subTest(path=path):
                response = self.preflight(path, ALLOWED_ORIGIN)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response["Access-Control-Allow-Origin"], ALLOWED_ORIGIN)
                allowed = response["Access-Control-Allow-Headers"].lower()
                self.assertIn("authorization", allowed)
                self.assertIn("GET", response["Access-Control-Allow-Methods"])

    def test_unknown_origin_gets_no_cors_approval(self):
        for path in self.ENDPOINTS:
            with self.subTest(path=path):
                response = self.preflight(path, "https://evil.example.invalid")
                self.assertNotIn("Access-Control-Allow-Origin", response)
