"""Tile-wise swept drone footprint over the survey occupancy grid."""

from functools import lru_cache
from itertools import product
import math

import numpy as np


DRONE_WIDTH_M = 0.35
DRONE_HEIGHT_M = DRONE_WIDTH_M * (25.5 / 221.69754)  # Y/X bounds of drone_v2.ply
DRONE_RADIUS_M = 0.35
TILE_CELLS = 64


def merge_boxes(boxes, axis):
    """Join adjacent boxes with matching bounds on the other two axes."""
    low, high = axis + 1, axis + 4
    keys = [i for i in range(7) if i not in (low, high)]
    boxes = boxes[np.lexsort(tuple(boxes[:, column] for column in [low, *keys]))]
    joins = np.all(boxes[:-1, keys] == boxes[1:, keys], axis=1) & (boxes[:-1, high] == boxes[1:, low])
    starts = np.r_[0, np.flatnonzero(~joins) + 1]
    merged = boxes[starts].copy()
    merged[:, high] = boxes[np.r_[starts[1:] - 1, len(boxes) - 1], high]
    return merged


def volume_boxes(blocked):
    """Pack [blocked, x0, y0, z0, x1, y1, z1] for contiguous volumes of either class."""
    nx, ny, nz = blocked.shape
    changes = np.ones((nx, ny, nz + 1), dtype=bool)
    changes[:, :, 1:-1] = blocked[:, :, 1:] != blocked[:, :, :-1]
    edges = np.flatnonzero(changes)
    within_row = edges[:-1] % (nz + 1) != nz
    x, y, z = np.unravel_index(edges[:-1][within_row], changes.shape)
    end_z = edges[1:][within_row] % (nz + 1)
    boxes = np.column_stack((blocked[x, y, z], x, y, z, x + 1, y + 1, end_z))
    return merge_boxes(merge_boxes(boxes, 1), 0).astype(np.uint8)


class FlightVolume:
    def __init__(self, grid):
        self.grid = grid
        self.subdivisions = math.ceil(grid.size / 0.25)
        self.cell_m = grid.size / self.subdivisions
        self.shape = grid.shape * self.subdivisions
        self.tile_shape = (self.shape + TILE_CELLS - 1) // TILE_CELLS

        # Intersect each possible centre cell with an occupied cell plus the
        # drone cylinder. The smallest gap between closed cells can be zero.
        half_height = DRONE_HEIGHT_M / 2
        tolerance = 1e-9
        horizontal = math.floor((DRONE_RADIUS_M + tolerance) / self.cell_m) + 1
        vertical = math.floor((half_height + tolerance) / self.cell_m) + 1
        self.offsets = [
            (x, y, z)
            for x, y in product(range(-horizontal, horizontal + 1), repeat=2)
            if math.hypot(max(0, abs(x) - 1), max(0, abs(y) - 1)) * self.cell_m <= DRONE_RADIUS_M + tolerance
            for z in range(-vertical, vertical + 1)
        ]
        self.halo = np.array([horizontal, horizontal, vertical])
        self.candidates = frozenset(tile for tile in np.ndindex(*self.tile_shape) if self.near_obstacles(tile))

    def metadata(self):
        return {
            "cell_m": self.cell_m,
            "shape": self.shape.tolist(),
            "tile_cells": TILE_CELLS,
            "candidate_tiles": sorted(self.candidates),
        }

    def bounds(self, tile):
        start = np.array(tile) * TILE_CELLS
        return start, np.minimum(start + TILE_CELLS, self.shape)

    def near_obstacles(self, tile):
        start, end = self.bounds(tile)
        lo = np.maximum(start - self.halo, 0) // self.subdivisions
        hi = (np.minimum(end + self.halo, self.shape) + self.subdivisions - 1) // self.subdivisions
        region = self.grid.cells[tuple(slice(a, b) for a, b in zip(lo, hi))]
        return np.any(region == self.grid.codes["occupied"])

    @lru_cache(maxsize=256)
    def tile(self, key, detail=1):
        if any(index < 0 or index >= limit for index, limit in zip(key, self.tile_shape)):
            raise FileNotFoundError
        start, end = self.bounds(key)
        extent = end - start
        if key not in self.candidates:
            return bytes((0, 0, 0, 0, *extent))

        padded_lo = start - self.halo
        padded_hi = end + self.halo
        lo = np.maximum(padded_lo, 0)
        hi = np.minimum(padded_hi, self.shape)
        axes = [np.arange(a, b) // self.subdivisions for a, b in zip(lo, hi)]
        occupied = self.grid.cells[np.ix_(*axes)] == self.grid.codes["occupied"]
        occupied = np.pad(occupied, list(zip(lo - padded_lo, padded_hi - hi)))

        blocked = np.zeros(tuple(extent), dtype=bool)
        for offset in self.offsets:
            first = self.halo + offset
            blocked |= occupied[tuple(slice(a, a + length) for a, length in zip(first, extent))]
        if detail == 1:
            return volume_boxes(blocked).tobytes()

        # At overview scales, keep a group red if any of its fine cells is red.
        counts = (extent + detail - 1) // detail
        padded = np.pad(blocked, [(0, pad) for pad in counts * detail - extent])
        coarse = padded.reshape(counts[0], detail, counts[1], detail, counts[2], detail).any(axis=(1, 3, 5))
        boxes = volume_boxes(coarse)
        boxes[:, 1:] = np.minimum(boxes[:, 1:] * detail, np.tile(extent, 2))
        return boxes.tobytes()
