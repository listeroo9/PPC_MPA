from rest_framework.renderers import JSONRenderer


class GeoJSONRenderer(JSONRenderer):
    """RFC 7946 media type. Accepts application/geo+json and */* (curl, QGIS)."""

    media_type = "application/geo+json"
    format = "geojson"
