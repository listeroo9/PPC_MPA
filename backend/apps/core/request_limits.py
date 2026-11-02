import math
from collections.abc import Mapping

from django.conf import settings


def validate_boundary_geojson(value, *, max_vertices=None):
    if (
        not isinstance(value, Mapping)
        or set(value) != {"type", "coordinates"}
        or value.get("type") not in {"Polygon", "MultiPolygon"}
        or not isinstance(value.get("coordinates"), list)
    ):
        raise ValueError("Geometry must be a GeoJSON Polygon or MultiPolygon.")

    coordinates = value["coordinates"]
    polygons = [coordinates] if value["type"] == "Polygon" else coordinates
    if not polygons:
        raise ValueError("Boundary geometry must contain at least one polygon.")

    limit = (
        settings.MAX_GEOMETRY_VERTICES
        if max_vertices is None
        else max_vertices
    )
    vertex_count = 0
    for polygon in polygons:
        if not isinstance(polygon, list) or not polygon:
            raise ValueError("Each polygon must contain at least one ring.")
        for ring in polygon:
            if not isinstance(ring, list) or len(ring) < 4:
                raise ValueError("Each ring must contain at least four positions.")
            first_position = None
            last_position = None
            for position in ring:
                if (
                    not isinstance(position, list)
                    or len(position) != 2
                    or any(
                        not isinstance(coordinate, (int, float))
                        or isinstance(coordinate, bool)
                        for coordinate in position
                    )
                ):
                    raise ValueError(
                        "Coordinates must be finite longitude/latitude pairs."
                    )
                try:
                    longitude, latitude = (float(value) for value in position)
                except (OverflowError, TypeError, ValueError) as exc:
                    raise ValueError(
                        "Coordinates must be finite longitude/latitude pairs."
                    ) from exc
                if not math.isfinite(longitude) or not math.isfinite(latitude):
                    raise ValueError(
                        "Coordinates must be finite longitude/latitude pairs."
                    )
                if not -180 <= longitude <= 180 or not -90 <= latitude <= 90:
                    raise ValueError(
                        "Coordinates must be within longitude/latitude ranges."
                    )
                if first_position is None:
                    first_position = position
                last_position = position
                vertex_count += 1
                if vertex_count > limit:
                    raise ValueError(
                        "Boundary is too complex. Reduce the number of points and try again."
                    )
            if first_position != last_position:
                raise ValueError("Each GeoJSON ring must be closed.")

    return vertex_count
