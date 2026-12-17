"""Local Web 3D app and project API shared with Unreal Engine."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
from urllib.parse import unquote, urlsplit
from uuid import uuid4

from flight_volume import DRONE_HEIGHT_M, DRONE_RADIUS_M, DRONE_WIDTH_M, FlightVolume
from exports import geojson, kml, qgc_plan
from planner import Grid, csv_text, new_project, normalize


HERE = Path(__file__).resolve().parent
GRID_FILE = HERE.parent / "drone_grid_50cm" / "drone_grid_50cm.npz"
DRONE_MODEL = GRID_FILE.with_name("drone_v2.ply")
LOD_DIR = HERE / "lod_points"
PROJECT_PATH = re.compile(r"/api/projects/([a-zA-Z0-9_-]{1,64})")
VOLUME_PATH = re.compile(r"/api/flight-volumes/(\d{1,9})/(\d{1,9})/(\d{1,9})(?:/(1|2|4|8))?")
LOD_FILE = re.compile(r"node_\d+_-?\d+_-?\d+\.bin")


class PlannerService(ThreadingHTTPServer):
    def __init__(self, port, grid, projects, points, lod=None):
        self.grid, self.projects, self.points = grid, projects, points
        self.lod_dir = lod
        self.lod = None
        if lod is not None:
            manifest = lod / "manifest.json"
            if manifest.is_file():
                lod_data = json.loads(manifest.read_text(encoding="utf-8"))
                if lod_data["origin_m"] != grid.origin.tolist() or lod_data["crs"] != grid.frame["horizontal_crs"]:
                    raise ValueError("Point cloud LOD và lưới không cùng gốc hoặc hệ tọa độ.")
                self.lod = lod_data
        manifest = points / "manifest.json"
        self.cloud = json.loads(manifest.read_text(encoding="utf-8")) if manifest.is_file() else None
        if self.cloud and (self.cloud["origin_m"] != grid.origin.tolist() or
                           self.cloud["crs"] != grid.frame["horizontal_crs"] or
                           self.cloud["point_count"] != grid.counts["occupied"]):
            raise ValueError("Point cloud và lưới không cùng gốc, hệ tọa độ hoặc số ô có điểm đo.")
        self.flight_volume = FlightVolume(grid)
        self.flight_volume_metadata = self.flight_volume.metadata()
        super().__init__(("127.0.0.1", port), Request)

    def project_path(self, key):
        # Resolve before reading an existing shared project.
        path = self.projects / f"{key}.json"
        if key == "example":
            path = HERE / "example.json"
        if path.is_symlink():
            raise ValueError("Liên kết tệp dự án không được hỗ trợ.")
        return path

    def save(self, key, data):
        target = self.project_path(key)
        pending = self.projects / f".{uuid4().hex}.pending"
        try:
            pending.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.replace(pending, target)
        finally:
            pending.unlink(missing_ok=True)


class Request(BaseHTTPRequestHandler):
    def reply(self, data, status=200, content_type="application/json; charset=utf-8"):
        content = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(content)

    def local(self):
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            hosts.update(("127.0.0.1", "localhost"))
        origin = self.headers.get("Origin")
        if self.headers.get("Host") not in hosts or (origin is not None and origin not in {f"http://{h}" for h in hosts}):
            self.reply({"error": "Dịch vụ chỉ nhận yêu cầu cục bộ."}, 403)
            return False
        return True

    def static(self, root, relative, cache=False):
        root = root.resolve()
        file = (root / relative).resolve()
        if not file.is_relative_to(root) or not file.is_file():
            raise FileNotFoundError
        content_type = {".js": "text/javascript", ".ply": "application/octet-stream"}.get(file.suffix)
        with file.open("rb") as stream:
            self.send_response(200)
            self.send_header("Content-Type", content_type or mimetypes.guess_type(file.name)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(file.stat().st_size))
            self.send_header("Cache-Control", "public, max-age=3600" if cache else "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            shutil.copyfileobj(stream, self.wfile)

    def do_GET(self):
        if not self.local():
            return
        path = unquote(urlsplit(self.path).path)
        project = PROJECT_PATH.fullmatch(path)
        grid = self.server.grid
        try:
            if path == "/api/info":
                self.reply({"origin_m": grid.origin.tolist(), "upper_m": grid.upper.tolist(),
                            "voxel_m": grid.size, "counts": grid.counts, "cloud": self.server.cloud,
                            "lod": self.server.lod,
                            "drone": {"width_m": DRONE_WIDTH_M, "height_m": DRONE_HEIGHT_M, "radius_m": DRONE_RADIUS_M},
                            "flight_volume": self.server.flight_volume_metadata,
                            "project": new_project(grid.frame)})
            elif volume := VOLUME_PATH.fullmatch(path):
                x, y, z, detail = volume.groups()
                key = (int(x), int(y), int(z))
                self.reply(self.server.flight_volume.tile(key, int(detail or 1)), content_type="application/octet-stream")
            elif path == "/api/projects":
                items = []
                for file in [HERE / "example.json", *self.server.projects.glob("*.json")]:
                    if PROJECT_PATH.fullmatch(f"/api/projects/{file.stem}") and not file.is_symlink():
                        try:
                            value = normalize(json.loads(file.read_text(encoding="utf-8")), grid.frame)
                            items.append({"id": file.stem, "name": value["name"]})
                        except (ValueError, OSError):
                            continue
                self.reply(sorted(items, key=lambda item: item["name"].casefold()))
            elif project:
                file = self.server.project_path(project[1])
                self.reply({"id": project[1], "project": normalize(json.loads(file.read_text(encoding="utf-8")), grid.frame)})
            elif path == "/lod/manifest.json" and self.server.lod is not None:
                self.static(self.server.lod_dir, "manifest.json", cache=True)
            elif path.startswith("/lod/") and self.server.lod is not None and LOD_FILE.fullmatch(path[5:]):
                self.static(self.server.lod_dir, path[5:], cache=True)
            elif path.startswith("/points/") and re.fullmatch(r"points_-?\d+_-?\d+\.ply", path[8:]):
                self.static(self.server.points, path[8:], cache=True)
            elif path == "/models/drone_v2.ply":
                self.static(DRONE_MODEL.parent, DRONE_MODEL.name)
            elif path.startswith("/three/"):
                self.static(HERE / "node_modules" / "three", path[7:], cache=True)
            elif path in ("/", "/app.js", "/view.js", "/volumes.js", "/lod.js", "/profile.js", "/style.css"):
                self.static(HERE / "web", path[1:] or "index.html")
            else:
                raise FileNotFoundError
        except FileNotFoundError:
            self.reply({"error": "Không tìm thấy tệp hoặc dự án."}, 404)
        except (BrokenPipeError, ConnectionResetError):
            return
        except (ValueError, OSError) as exc:
            self.reply({"error": str(exc)}, 500)

    def do_POST(self):
        if not self.local():
            return
        path = urlsplit(self.path).path
        project = PROJECT_PATH.fullmatch(path)
        if path not in ("/api/normalize", "/api/check", "/api/profile", "/api/waypoints.csv",
                        "/api/export.kml", "/api/export.geojson", "/api/export.plan", "/api/projects") and not project:
            self.reply({"error": "Không tìm thấy API."}, 404)
            return
        if self.headers.get_content_type() != "application/json":
            self.reply({"error": "Yêu cầu cần có dữ liệu JSON."}, 415)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4 * 1024 * 1024:
                self.reply({"error": "Dữ liệu rỗng hoặc vượt giới hạn 4 MB."}, 413)
                return
            grid = self.server.grid
            value = normalize(json.loads(self.rfile.read(length)), grid.frame)
            if path == "/api/normalize":
                self.reply(value)
            elif path == "/api/check":
                self.reply(grid.check(value))
            elif path == "/api/profile":
                self.reply(grid.profile(value))
            elif path == "/api/waypoints.csv":
                self.reply(csv_text(value["route"]).encode("utf-8"), content_type="text/csv; charset=utf-8")
            elif path == "/api/export.kml":
                self.reply(kml(value).encode("utf-8"), content_type="application/vnd.google-earth.kml+xml; charset=utf-8")
            elif path == "/api/export.geojson":
                self.reply(geojson(value).encode("utf-8"), content_type="application/geo+json; charset=utf-8")
            elif path == "/api/export.plan":
                self.reply(qgc_plan(value).encode("utf-8"), content_type="application/json; charset=utf-8")
            else:
                key = project[1] if project else uuid4().hex
                if key == "example":
                    self.reply({"error": "Hãy lưu dự án mẫu thành bản mới."}, 409)
                    return
                self.server.save(key, value)
                self.reply({"id": key, "project": value}, 200 if project else 201)
        except (ValueError, OverflowError) as exc:
            self.reply({"error": str(exc)}, 400)
        except (BrokenPipeError, ConnectionResetError):
            return
        except OSError as exc:
            self.reply({"error": str(exc)}, 500)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--grid", type=Path, default=GRID_FILE)
    parser.add_argument("--points", type=Path, default=HERE / "survey_points")
    parser.add_argument("--projects", type=Path, default=HERE / "projects")
    parser.add_argument("--lod", type=Path, default=LOD_DIR)
    args = parser.parse_args()
    try:
        args.projects.mkdir(parents=True, exist_ok=True)
        with PlannerService(args.port, Grid(args.grid), args.projects.resolve(), args.points, args.lod.resolve()) as server:
            print(f"UAV UTC Planner: http://127.0.0.1:{server.server_port}", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    except (ValueError, OSError) as exc:
        parser.exit(1, f"Cannot start planner: {exc}\n")


if __name__ == "__main__":
    main()
