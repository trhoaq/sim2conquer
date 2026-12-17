"""Build a quadtree LOD point cloud bundle for the Web 3D viewer from a LAZ/LAS scan."""

import argparse
import json
import math
from pathlib import Path
from uuid import uuid4

import laspy
import numpy as np


HERE = Path(__file__).resolve().parent
DEFAULT_SOURCE = HERE.parent / "POINTFULL_7cm.laz"
DEFAULT_GRID = HERE.parent / "drone_grid_50cm" / "drone_grid_50cm.npz"
DEFAULT_OUTPUT = HERE / "lod_points"

MAGIC = b"UAVP"
RECORD = np.dtype([("xyz", "<f4", (3,)), ("rgba", "u1", (4,))])
LEAF_EDGE_M = 25.0
LEAF_SPACING_M = 0.07
LEVELS = 5  # levels 0..4, leaf level 4 has 25 m nodes sampled every 7 cm


def read_scan(path, origin):
    xyz_chunks, rgb_chunks = [], []
    with laspy.open(path) as scan:
        total = scan.header.point_count
        for chunk in scan.chunk_iterator(4_000_000):
            xyz_chunks.append(np.column_stack((chunk.x, chunk.y, chunk.z)).astype(np.float32))
            rgb_chunks.append(np.column_stack((chunk.red >> 8, chunk.green >> 8, chunk.blue >> 8)).astype(np.uint8))
    xyz = np.concatenate(xyz_chunks) - origin.astype(np.float32)
    rgb = np.concatenate(rgb_chunks)
    if len(xyz) != total or not np.isfinite(xyz).all():
        raise ValueError("Unexpected point count or non-finite coordinates in scan.")
    return xyz, rgb


def sample_level(xyz, rgb, level):
    """Keep one representative point per voxel of the level's sampling grid."""
    spacing = LEAF_SPACING_M * 2 ** (LEVELS - 1 - level)
    edge = LEAF_EDGE_M * 2 ** (LEVELS - 1 - level)
    ix = np.floor(xyz[:, 0] / edge).astype(np.int64)
    iy = np.floor(xyz[:, 1] / edge).astype(np.int64)
    gx = np.floor(xyz[:, 0] / spacing).astype(np.int64)
    gy = np.floor(xyz[:, 1] / spacing).astype(np.int64)
    gz = np.floor(xyz[:, 2] / spacing).astype(np.int64)
    # Local extents: XY < 1024 m, Z < 256 m -> fits in the bit widths below.
    key = (gx << 28) | (gy << 15) | gz
    _, pick = np.unique(key, return_index=True)
    return pick, ix[pick], iy[pick], spacing, edge


def write_node(path, xyz, rgb):
    count = len(xyz)
    records = np.empty(count, dtype=RECORD)
    records["xyz"] = xyz
    records["rgba"][:, :3] = rgb
    records["rgba"][:, 3] = 0
    with path.open("wb") as stream:
        stream.write(MAGIC + np.uint32(count).tobytes())
        records.tofile(stream)


def build(source, grid, output):
    if output.exists():
        raise FileExistsError(f"LOD bundle already exists: {output}")
    with np.load(grid, allow_pickle=False) as archive:
        origin = archive["origin_m"].astype(np.float64)
        crs = archive["horizontal_crs"].item()
    if crs != "EPSG:5897":
        raise ValueError("Occupancy grid must use EPSG:5897.")
    xyz, rgb = read_scan(source, origin)
    print(f"Loaded {len(xyz):,} points ({source.name})", flush=True)

    output.parent.mkdir(parents=True, exist_ok=True)
    bundle = output.parent / f".lod-{uuid4().hex}.pending"
    bundle.mkdir()
    try:
        levels, nodes, total = [], [], 0
        for level in range(LEVELS):
            pick, ix, iy, spacing, edge = sample_level(xyz, rgb, level)
            rows = math.ceil((float(xyz[:, 1].max()) + 1e-3) / edge)
            node_index = ix * rows + iy
            order = np.argsort(node_index, kind="stable")
            sorted_index = node_index[order]
            cuts = np.r_[0, np.flatnonzero(sorted_index[1:] != sorted_index[:-1]) + 1, len(sorted_index)]
            level_count = 0
            for first, last in zip(cuts, cuts[1:]):
                selection = order[first:last]
                index = pick[selection]
                node_ix, node_iy = int(ix[selection[0]]), int(iy[selection[0]])
                node_xyz, node_rgb = xyz[index], rgb[index]
                file = f"node_{level}_{node_ix}_{node_iy}.bin"
                write_node(bundle / file, node_xyz, node_rgb)
                node_min = node_xyz.min(axis=0).astype(float).tolist()
                node_max = node_xyz.max(axis=0).astype(float).tolist()
                nodes.append({"id": f"{level}_{node_ix}_{node_iy}", "level": level, "ix": node_ix, "iy": node_iy,
                              "spacing_m": spacing, "min_m": node_min, "max_m": node_max,
                              "count": int(len(node_xyz)), "file": file})
                level_count += len(node_xyz)
            levels.append({"level": level, "spacing_m": spacing, "node_size_m": edge, "point_count": level_count})
            total += level_count
            print(f"Level {level}: spacing {spacing:g} m, node {edge:g} m, {level_count:,} points", flush=True)
            del pick, ix, iy, order, sorted_index, cuts

        manifest = {
            "format": "uav-lod-1",
            "crs": crs,
            "origin_m": origin.tolist(),
            "bounds_m": [xyz.min(axis=0).astype(float).tolist(), xyz.max(axis=0).astype(float).tolist()],
            "levels": levels,
            "nodes": nodes,
            "point_count": int(total),
        }
        (bundle / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        bundle.rename(output)
    finally:
        if bundle.is_dir():
            for path in bundle.iterdir():
                path.unlink()
            bundle.rmdir()
    print(f"Exported {len(nodes)} nodes, {total:,} points to {output}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--grid", type=Path, default=DEFAULT_GRID)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    build(args.source, args.grid, args.output.resolve())
