"""Export planned routes as KML, GeoJSON and QGroundControl .plan files."""

import json
from xml.sax.saxutils import escape

import pyproj

from planner import route_legs


_TO_WGS84 = pyproj.Transformer.from_crs("EPSG:5897", "EPSG:4326", always_xy=True)


def flight_path(project):
    """Full corridor-following flight path in absolute project coordinates."""
    path = []
    for leg in route_legs(project):
        for point in leg:
            if not path or any(abs(a - b) > 1e-6 for a, b in zip(point, path[-1])):
                path.append(point)
    return path


def to_lonlat(x, y):
    lon, lat = _TO_WGS84.transform(float(x), float(y))
    return lon, lat


def _points(project):
    return [(to_lonlat(p[0], p[1]), p[2]) for p in project["route"]["waypoints"]]


def _path_points(project):
    return [(to_lonlat(p[0], p[1]), p[2]) for p in flight_path(project)]


def kml(project):
    name = escape(project["name"])
    parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<kml xmlns="http://www.opengis.net/kml/2.2">',
        "  <Document>",
        f"    <name>{name}</name>",
        "    <Style id=\"route\"><LineStyle><color>ff54b4ff</color><width>3</width></LineStyle></Style>",
        "    <Style id=\"wp\"><IconStyle><color>ff54b4ff</color><scale>1.1</scale></IconStyle></Style>",
    ]
    coords = " ".join(f"{lon:.8f},{lat:.8f},{z:.3f}" for (lon, lat), z in _path_points(project))
    if coords:
        parts += [
            "    <Placemark>",
            "      <name>Tuyến bay</name>",
            "      <styleUrl>#route</styleUrl>",
            "      <LineString>",
            "        <altitudeMode>absolute</altitudeMode>",
            "        <coordinates>" + coords + "</coordinates>",
            "      </LineString>",
            "    </Placemark>",
        ]
    for index, ((lon, lat), z) in enumerate(_points(project), 1):
        parts += [
            "    <Placemark>",
            f"      <name>Waypoint {index}</name>",
            "      <styleUrl>#wp</styleUrl>",
            "      <Point>",
            "        <altitudeMode>absolute</altitudeMode>",
            f"        <coordinates>{lon:.8f},{lat:.8f},{z:.3f}</coordinates>",
            "      </Point>",
            "    </Placemark>",
        ]
    parts += ["  </Document>", "</kml>", ""]
    return "\n".join(parts)


def geojson(project):
    points = _points(project)
    features = []
    path = _path_points(project)
    if path:
        features.append({
            "type": "Feature",
            "properties": {"name": project["name"], "kind": "route"},
            "geometry": {
                "type": "LineString",
                "coordinates": [[lon, lat, z] for (lon, lat), z in path],
            },
        })
    for index, ((lon, lat), z) in enumerate(points, 1):
        features.append({
            "type": "Feature",
            "properties": {"name": f"Waypoint {index}", "order": index, "kind": "waypoint",
                           "X": project["route"]["waypoints"][index - 1][0],
                           "Y": project["route"]["waypoints"][index - 1][1],
                           "Z": project["route"]["waypoints"][index - 1][2]},
            "geometry": {"type": "Point", "coordinates": [lon, lat, z]},
        })
    return json.dumps({"type": "FeatureCollection", "name": project["name"], "features": features},
                      ensure_ascii=False, indent=2) + "\n"


def qgc_plan(project):
    route = project["route"]
    items = []
    for index, ((lon, lat), z) in enumerate(_path_points(project), 1):
        items.append({
            "type": "SimpleItem",
            "autoContinue": True,
            "command": 16,
            "doJumpId": index,
            "frame": 0,
            "params": [0, 0, 0, None, lat, lon, float(z)],
            "Altitude": float(z),
        })
    plan = {
        "fileType": "Plan",
        "version": 1,
        "groundStation": "QGroundControl",
        "geoFence": {"circles": [], "polygons": [], "version": 2},
        "rallyPoints": {"points": [], "version": 2},
        "mission": {
            "version": 2,
            "firmwareType": 12,
            "vehicleType": 2,
            "cruiseSpeed": float(route["speed_mps"]),
            "hoverSpeed": float(route["speed_mps"]),
            "items": items,
        },
    }
    return json.dumps(plan, ensure_ascii=False, indent=2) + "\n"
