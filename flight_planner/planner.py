"""Project format and shared route validation in projected metres."""

import csv
import io
import math

import numpy as np


EPS = 1e-8


def number(value):
    if type(value) not in (int, float) or not -1e8 <= value <= 1e8:
        raise ValueError("Tọa độ và thông số phải là số hữu hạn trong phạm vi ±100.000.000.")
    return float(value)


def points(values, dimensions):
    if not isinstance(values, list) or any(not isinstance(p, list) or len(p) != dimensions for p in values):
        raise ValueError(f"Mỗi điểm cần đúng {dimensions} tọa độ.")
    return [[number(v) for v in p] for p in values]


def label(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 120:
        raise ValueError("Tên hoặc mã cần từ 1 đến 120 ký tự.")
    return value.strip()


def new_project(frame):
    return {"version": 1, "name": "Tuyến mới", "coordinates": frame, "corridors": [],
            "route": {"corridor_id": None, "waypoints": [], "speed_mps": 5, "clearance_m": 0.5}}


def normalize(data, frame):
    if not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1:
        raise ValueError("Phiên bản dự án không được hỗ trợ.")
    if data.get("coordinates") != frame:
        raise ValueError("Hệ tọa độ hoặc mốc Z không khớp bản quét.")
    if not isinstance(data.get("corridors"), list) or not isinstance(data.get("route"), dict):
        raise ValueError("Dữ liệu hành lang hoặc tuyến không hợp lệ.")
    corridors = []
    ids = set()
    for item in data["corridors"]:
        if not isinstance(item, dict):
            raise ValueError("Dữ liệu hành lang không hợp lệ.")
        key = label(item.get("id"))
        width, floor, ceiling = (number(item.get(k)) for k in ("width_m", "floor_m", "ceiling_m"))
        centerline = points(item.get("centerline"), 2)
        if key in ids or width <= 0 or floor >= ceiling or len({tuple(p) for p in centerline}) < 2:
            raise ValueError("Hành lang cần mã riêng, chiều rộng dương, đáy thấp hơn đỉnh và hai điểm tâm khác nhau.")
        if type(item.get("visible")) is not bool:
            raise ValueError("Trạng thái hiển thị hành lang không hợp lệ.")
        ids.add(key)
        corridors.append({"id": key, "name": label(item.get("name")), "width_m": width, "floor_m": floor,
                          "ceiling_m": ceiling, "centerline": centerline, "visible": item["visible"]})
    route = data["route"]
    selected = route.get("corridor_id")
    if selected is not None and (not isinstance(selected, str) or selected not in ids):
        raise ValueError("Hành lang được chọn không tồn tại.")
    speed, clearance = (number(route.get(k)) for k in ("speed_mps", "clearance_m"))
    if speed <= 0 or clearance < 0:
        raise ValueError("Tốc độ phải dương và khoảng hở phải từ 0 trở lên.")
    return {"version": 1, "name": label(data.get("name")), "coordinates": frame, "corridors": corridors,
            "route": {"corridor_id": selected, "waypoints": points(route.get("waypoints"), 3),
                      "speed_mps": speed, "clearance_m": clearance}}


def csv_text(route):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    writer.writerow(("order", "X", "Y", "Z"))
    writer.writerows((i, *p) for i, p in enumerate(route["waypoints"], 1))
    return buffer.getvalue()


def slab(interval, position, delta, low, high):
    if interval is None:
        return None
    if abs(delta) <= EPS:
        return interval if low - EPS <= position <= high + EPS else None
    a, b = sorted(((low - position) / delta, (high - position) / delta))
    a, b = max(a, interval[0]), min(b, interval[1])
    return (a, b) if a <= b + EPS else None


def in_corridor(a, b, corridor):
    if min(a[2], b[2]) < corridor["floor_m"] - EPS or max(a[2], b[2]) > corridor["ceiling_m"] + EPS:
        return False
    start, delta = a[:2], b[:2] - a[:2]
    length = math.hypot(*delta)
    radius = corridor["width_m"] / 2
    center = np.asarray(corridor["centerline"])
    intervals = []
    # A buffered polyline is the union of its vertex disks and edge strips.
    for p in center:
        offset = start - p
        if length <= EPS:
            if math.hypot(*offset) <= radius + EPS:
                return True
            continue
        tangent = delta / length
        normal = np.array([-tangent[1], tangent[0]])
        distance = abs(offset @ normal)
        if distance <= radius + EPS:
            middle = -(offset @ tangent) / length
            extent = math.sqrt(max(0, radius**2 - distance**2)) / length
            intervals.append((middle - extent, middle + extent))
    for p, q in zip(center, center[1:]):
        edge = q - p
        size = math.hypot(*edge)
        if size <= EPS:
            continue
        tangent = edge / size
        normal = np.array([-tangent[1], tangent[0]])
        along = slab((0, 1), (start - p) @ tangent, delta @ tangent, 0, size)
        interval = slab(along, (start - p) @ normal, delta @ normal, -radius, radius)
        if interval is not None:
            intervals.append(interval)
    covered = 0.0
    for first, last in sorted(intervals):
        if first > covered + EPS:
            break
        covered = max(covered, last)
        if covered >= 1 - EPS:
            return True
    return False


def touches_boxes(start, delta, lower, radius):
    """Minimize Euclidean distance from a closed segment to unit cells."""
    upper = lower + 1
    breaks = np.zeros((len(lower), 8))
    breaks[:, 1] = 1
    for axis in range(3):
        if abs(delta[axis]) > EPS:
            breaks[:, 2 + 2 * axis] = (lower[:, axis] - start[axis]) / delta[axis]
            breaks[:, 3 + 2 * axis] = (upper[:, axis] - start[axis]) / delta[axis]
    np.clip(breaks, 0, 1, out=breaks)
    breaks.sort(axis=1)
    # Between box-face crossings, squared distance is a single quadratic.
    for a, b in zip(breaks.T, breaks.T[1:]):
        middle = start + ((a + b) / 2)[:, None] * delta
        active = (middle < lower) | (middle > upper)
        target = np.where(middle < lower, lower, upper)
        weight = active @ (delta * delta)
        linear = np.sum(active * (target - start) * delta, axis=1)
        optimum = np.divide(linear, weight, out=a.copy(), where=weight > 0)
        position = start + np.clip(optimum, a, b)[:, None] * delta
        offset = np.maximum(0, np.maximum(lower - position, position - upper))
        if np.any(np.sum(offset * offset, axis=1) <= (radius + EPS)**2):
            return True
    return False


class Grid:
    def __init__(self, path):
        with np.load(path, allow_pickle=False) as data:
            self.cells, self.origin = data["occupancy"], data["origin_m"]
            self.size = float(data["voxel_size_m"])
            self.codes = {key: data[f"{key}_code"].item() for key in ("unknown", "free", "occupied")}
            crs = data["horizontal_crs"].item()
            vertical = data["vertical_reference"].item()
            axis = data["axis_order"].item()
        if (crs != "EPSG:5897" or axis != "XYZ" or self.cells.ndim != 3 or not self.cells.size
                or self.origin.shape != (3,) or self.size <= 0 or not np.isfinite(self.origin).all()):
            raise ValueError("Lưới cần dùng XYZ, EPSG:5897 và đơn vị mét.")
        self.frame = {"horizontal_crs": crs, "vertical_reference": vertical, "unit": "m"}
        self.shape = np.array(self.cells.shape)
        self.upper = self.origin + self.shape * self.size
        self.counts = {key: int(np.count_nonzero(self.cells == value)) for key, value in self.codes.items()}

    def hits(self, a, b, state, clearance=0):
        start, end = (a - self.origin) / self.size, (b - self.origin) / self.size
        radius = clearance / self.size
        delta = end - start
        axis = int(np.argmax(abs(delta)))
        first = max(0, math.ceil(min(start[axis], end[axis]) - radius - EPS) - 1)
        last = min(self.shape[axis] - 1, math.floor(max(start[axis], end[axis]) + radius + EPS))
        for i in range(first, last + 1):
            interval = slab((0, 1), start[axis], delta[axis], i - radius, i + 1 + radius)
            if interval is None:
                continue
            p, q = (start + t * delta for t in interval)
            lo = [max(0, math.ceil(v - radius - EPS) - 1) for v in np.minimum(p, q)]
            hi = [min(n - 1, math.floor(v + radius + EPS)) for v, n in zip(np.maximum(p, q), self.shape)]
            lo[axis] = hi[axis] = i
            if any(x > y for x, y in zip(lo, hi)):
                continue
            block = self.cells[tuple(slice(x, y + 1) for x, y in zip(lo, hi))]
            cells = np.argwhere(block == self.codes[state])
            for offset in range(0, len(cells), 8192):
                if touches_boxes(start, delta, cells[offset:offset + 8192] + lo, radius):
                    return True
        return False

    def check(self, project):
        route = project["route"]
        corridor = next((c for c in project["corridors"] if c["id"] == route["corridor_id"]), None)
        if corridor is None or len(route["waypoints"]) < 2:
            raise ValueError("Chọn hành lang và thêm ít nhất hai waypoint để kiểm tra.")
        waypoints = np.asarray(route["waypoints"])
        segments = []
        for i, (a, b) in enumerate(zip(waypoints, waypoints[1:]), 1):
            outside = bool(np.any(np.minimum(a, b) < self.origin) or np.any(np.maximum(a, b) >= self.upper))
            segments.append({"from": i, "to": i + 1, "length_m": math.dist(a, b),
                             "outside_corridor": not in_corridor(a, b, corridor),
                             "occupied": self.hits(a, b, "occupied", route["clearance_m"]),
                             "unknown": outside or self.hits(a, b, "unknown")})
        length = sum(segment["length_m"] for segment in segments)
        return {"length_m": length, "duration_s": length / route["speed_mps"], "segments": segments}

    def profile(self, project, step=0.25):
        """Sample the route into a collision/distance profile for playback and charts."""
        route = project["route"]
        corridor = next((c for c in project["corridors"] if c["id"] == route["corridor_id"]), None)
        if corridor is None or len(route["waypoints"]) < 2:
            raise ValueError("Chọn hành lang và thêm ít nhất hai waypoint để kiểm tra.")
        waypoints = np.asarray(route["waypoints"])
        clearance = route["clearance_m"]
        samples = []
        distance = 0.0
        for a, b in zip(waypoints, waypoints[1:]):
            length = math.dist(a, b)
            if length <= EPS:
                continue
            steps = max(1, int(math.ceil(length / step)))
            for i in range(steps):
                p = a + (b - a) * (i / steps)
                q = a + (b - a) * ((i + 1) / steps)
                distance += math.dist(p, q)
                outside = bool(np.any(np.minimum(p, q) < self.origin) or np.any(np.maximum(p, q) >= self.upper))
                samples.append({
                    "d": distance, "x": float(p[0]), "y": float(p[1]), "z": float(p[2]),
                    "blocked": self.hits(p, q, "occupied", clearance),
                    "unknown": outside or self.hits(p, q, "unknown"),
                    "outside_corridor": not in_corridor(p, q, corridor),
                })
        return {"length_m": distance, "samples": samples}
