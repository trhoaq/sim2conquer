"""Export local binary PLY tiles and XYZ RGB for Unreal from the occupied-cell points."""

import argparse
import json
from pathlib import Path
from uuid import uuid4

import numpy as np


HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "drone_grid_50cm"
SOURCE = np.dtype([("xyz", "<f8", (3,)), ("rgb", "u1", (3,))])
TILE = np.dtype([("xyz", "<f4", (3,)), ("rgb", "u1", (3,))])
TILE_SIZE = 25


def read_points(path):
    with path.open("rb") as stream:
        header = []
        for _ in range(40):
            line = stream.readline().strip().decode("ascii")
            if line == "end_header":
                break
            if not line.startswith("comment "):
                header.append(line)
        else:
            raise ValueError("Incomplete PLY header")
        start = stream.tell()
    expected = ["property double x", "property double y", "property double z", "property uchar red",
                "property uchar green", "property uchar blue"]
    if len(header) != 9 or header[:2] != ["ply", "format binary_little_endian 1.0"] or header[3:] != expected:
        raise ValueError("Expected binary XYZ double and RGB byte point PLY")
    if not header[2].startswith("element vertex "):
        raise ValueError("Missing PLY vertex count")
    count = int(header[2].split()[-1])
    if count < 1 or path.stat().st_size != start + count * SOURCE.itemsize:
        raise ValueError("PLY vertex count and file size do not match")
    return np.memmap(path, mode="r", dtype=SOURCE, offset=start, shape=(count,))


def export(source, grid, output):
    with np.load(grid, allow_pickle=False) as archive:
        origin = archive["origin_m"]
        size = float(archive["voxel_size_m"])
        occupied = int(archive["occupied_cell_count"])
        crs = archive["horizontal_crs"].item()
    points = read_points(source)
    if len(points) != occupied or crs != "EPSG:5897":
        raise ValueError("Point PLY and occupancy grid describe different data")
    local = points["xyz"] - origin
    if not np.isfinite(local).all() or not np.allclose(local / size - 0.5, np.rint(local / size - 0.5), atol=1e-6, rtol=0):
        raise ValueError("Expected points at occupancy cell centres")
    xy = np.floor(local[:, :2] / TILE_SIZE).astype(int)
    order = np.lexsort((xy[:, 1], xy[:, 0]))
    groups = xy[order]
    cuts = np.r_[0, np.flatnonzero(np.any(groups[1:] != groups[:-1], axis=1)) + 1, len(points)]
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists():
        raise FileExistsError(f"Point bundle already exists: {output}")
    # Publish from a sibling that inherits the workspace ACL. On Windows,
    # TemporaryDirectory can create a private ACL that survives a rename.
    bundle = output.parent / f".points-{uuid4().hex}.pending"
    bundle.mkdir()
    try:
        tiles = []
        for first, last in zip(cuts, cuts[1:]):
            selection = order[first:last]
            x, y = map(int, groups[first])
            tile = np.empty(len(selection), dtype=TILE)
            tile["xyz"] = local[selection]
            tile["rgb"] = points["rgb"][selection]
            file = f"points_{x}_{y}.ply"
            header = (f"ply\nformat binary_little_endian 1.0\nelement vertex {len(tile)}\n"
                      "property float x\nproperty float y\nproperty float z\n"
                      "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n")
            with (bundle / file).open("wb") as stream:
                stream.write(header.encode("ascii"))
                tile.tofile(stream)
            tiles.append({"file": file, "count": len(tile), "min_m": tile["xyz"].min(axis=0).tolist(),
                          "max_m": tile["xyz"].max(axis=0).tolist()})
        with (bundle / "survey.xyz").open("w", encoding="ascii", newline="\n") as stream:
            for start in range(0, len(points), 100_000):
                end = start + 100_000
                block = np.column_stack((local[start:end], points["rgb"][start:end]))
                np.savetxt(stream, block, fmt="%.3f %.3f %.3f %d %d %d")
        manifest = {"crs": crs, "origin_m": origin.tolist(), "tile_size_m": TILE_SIZE,
                    "point_count": len(points), "tiles": tiles}
        (bundle / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        bundle.rename(output)
    finally:
        if bundle.is_dir():
            for path in bundle.iterdir():
                path.unlink()
            bundle.rmdir()
    print(f"Exported {len(points):,} RGB points in {len(tiles)} PLY tiles and survey.xyz", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DATA / "drone_obstacles_50cm.ply")
    parser.add_argument("--grid", type=Path, default=DATA / "drone_grid_50cm.npz")
    parser.add_argument("--output", type=Path, default=HERE / "survey_points")
    args = parser.parse_args()
    export(args.source, args.grid, args.output.resolve())
