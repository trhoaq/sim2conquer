import * as THREE from 'three';

const REQUEST_LIMIT = 6;
const BOX_FIELDS = 7;

export class FlightVolumeView {
  constructor(meta, report) {
    this.cellSize = meta.cell_m;
    this.report = report;
    this.enabled = false;
    this.pending = [];
    this.loading = 0;
    this.scenes = [new THREE.Scene(), new THREE.Scene()];
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    const normals = this.geometry.getAttribute('normal');
    const shades = [];
    for (let index = 0; index < normals.count; index++) {
      const shade = normals.getY(index) > 0 ? 1 : normals.getX(index) !== 0 ? 0.61 : 0.81;
      shades.push(shade, shade, shade);
    }
    this.geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
    this.depthMaterial = new THREE.MeshBasicMaterial({colorWrite: false, side: THREE.DoubleSide});
    this.materials = [[0x36d27e, 0.14], [0xfa494e, 0.44]].map(([color, opacity]) =>
      new THREE.MeshBasicMaterial({color, opacity, vertexColors: true, transparent: true,
        depthWrite: false, depthFunc: THREE.EqualDepth, side: THREE.DoubleSide, forceSinglePass: true}));

    const candidateKeys = new Set(meta.candidate_tiles.map(coords => coords.join('/')));
    const counts = meta.shape.map(size => Math.ceil(size / meta.tile_cells));
    const clear = [];
    this.tiles = [];
    for (let x = 0; x < counts[0]; x++) {
      for (let y = 0; y < counts[1]; y++) {
        for (let z = 0; z < counts[2]; z++) {
          const key = `${x}/${y}/${z}`;
          const start = [x, y, z].map(index => index * meta.tile_cells);
          const end = start.map((index, axis) => Math.min(index + meta.tile_cells, meta.shape[axis]));
          if (candidateKeys.has(key)) {
            const box = new THREE.Box3(
              new THREE.Vector3(start[0], start[2], -end[1]).multiplyScalar(this.cellSize),
              new THREE.Vector3(end[0], end[2], -start[1]).multiplyScalar(this.cellSize),
            );
            this.tiles.push({key, start, box});
          } else {
            clear.push(0, ...start, ...end);
          }
        }
      }
    }
    this.addBoxes(clear, [0, 0, 0]);
  }

  addBoxes(boxes, start) {
    const byState = [[], []];
    for (let index = 0; index < boxes.length; index += BOX_FIELDS) {
      byState[boxes[index]].push(index);
    }
    const matrix = new THREE.Matrix4();
    return byState.flatMap((indices, state) => {
      if (indices.length === 0) return [];
      const mesh = new THREE.InstancedMesh(this.geometry, this.materials[state], indices.length);
      indices.forEach((index, instance) => {
        const x0 = boxes[index + 1], y0 = boxes[index + 2], z0 = boxes[index + 3];
        const x1 = boxes[index + 4], y1 = boxes[index + 5], z1 = boxes[index + 6];
        const step = this.cellSize;
        matrix.makeScale((x1 - x0) * step, (z1 - z0) * step, (y1 - y0) * step);
        matrix.setPosition(
          (start[0] + (x0 + x1) / 2) * step,
          (start[2] + (z0 + z1) / 2) * step,
          -(start[1] + (y0 + y1) / 2) * step,
        );
        mesh.setMatrixAt(instance, matrix);
      });
      this.scenes[state].add(mesh);
      return [mesh];
    });
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    this.pending = [];
    if (enabled) {
      for (const tile of this.tiles) {
        tile.failedDetail = undefined;
      }
    }
  }

  stream(frustum, target, camera, viewportHeight) {
    if (!this.enabled) return;
    const visible = this.tiles.filter(tile => frustum.intersectsBox(tile.box));
    const pixelsPerCell = this.cellSize * viewportHeight * camera.projectionMatrix.elements[5] / 2;
    for (const tile of visible) {
      const distance = camera.isPerspectiveCamera ? Math.max(1, tile.box.distanceToPoint(camera.position)) : 1;
      tile.requestedDetail = 1;
      while (tile.requestedDetail < 8 && pixelsPerCell * tile.requestedDetail / distance < 1.25) {
        tile.requestedDetail *= 2;
      }
    }
    this.pending = visible.filter(tile => !tile.loading && tile.detail !== tile.requestedDetail &&
      tile.failedDetail !== tile.requestedDetail)
      .sort((a, b) => a.box.distanceToPoint(target) - b.box.distanceToPoint(target));
    const failed = visible.filter(tile => tile.failedDetail === tile.requestedDetail).length;
    const loaded = visible.filter(tile => tile.detail === tile.requestedDetail).length;
    this.report(loaded, visible.length, failed);
    this.pump();
  }

  pump() {
    while (this.enabled && this.loading < REQUEST_LIMIT && this.pending.length) {
      const tile = this.pending.shift();
      tile.loading = true;
      this.loading++;
      this.load(tile, tile.requestedDetail);
    }
  }

  async load(tile, detail) {
    try {
      const response = await fetch(`/api/flight-volumes/${tile.key}/${detail}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const boxes = new Uint8Array(await response.arrayBuffer());
      if (boxes.length === 0 || boxes.length % BOX_FIELDS !== 0) throw new Error('Dữ liệu khối không hợp lệ.');
      const meshes = this.addBoxes(boxes, tile.start);
      for (const mesh of tile.meshes ?? []) {
        mesh.removeFromParent();
        mesh.dispose();
      }
      tile.meshes = meshes;
      tile.detail = detail;
      tile.failedDetail = undefined;
    } catch (error) {
      tile.failedDetail = detail;
      console.warn('Không tải được khối vùng bay.', tile.key, error);
    } finally {
      tile.loading = false;
      this.loading--;
      this.pump();
    }
  }

  render(renderer, camera) {
    if (!this.enabled) return;
    // Blend the nearest surface of each colour once, even through stacked tiles.
    for (const scene of this.scenes) {
      if (!scene.children.length) continue;
      renderer.clearDepth();
      scene.overrideMaterial = this.depthMaterial;
      renderer.render(scene, camera);
      scene.overrideMaterial = null;
      renderer.render(scene, camera);
    }
  }
}
