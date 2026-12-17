import * as THREE from 'three';

const MAGIC = 0x50564155; // "UAVP" little-endian
const HEADER_BYTES = 8;
const RECORD_BYTES = 16;
const SPLIT_PIXELS = 2.2;
const MIN_PIXELS = 1.5;
const MAX_PIXELS = 56;
const MAX_LOADS = 5;
const CACHE_BYTES = 260 * 1024 * 1024;

const VERTEX = /* glsl */`
  uniform float uHeight;
  uniform float uMode;
  uniform float uProj;
  uniform float uSizeMul;
  uniform float uSpacing;
  uniform float uSplatScale;
  uniform float uMinPixels;
  uniform float uMaxPixels;
  varying vec3 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float pixelsPerMeter = (uMode > 0.5) ? uProj : (uProj / max(-mv.z, 0.01));
    gl_PointSize = clamp(uSpacing * uSplatScale * uSizeMul * pixelsPerMeter, uMinPixels, uMaxPixels);
    vColor = color;
  }
`;

const FRAGMENT = /* glsl */`
  precision highp float;
  varying vec3 vColor;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;
    float a = (exp(-1.9 * r2) - 0.14956862) / 0.85043138;
    gl_FragColor = vec4(vColor * 1.04, a);
  }
`;

export class LodCloud {
  constructor(manifest, scene) {
    this.scene = scene;
    this.manifest = manifest;
    this.loading = 0;
    this.loadedBytes = 0;
    this.uniforms = {
      uHeight: {value: 1000},
      uMode: {value: 0},
      uProj: {value: 1},
      uSizeMul: {value: 1},
      uSplatScale: {value: 2.5},
      uMinPixels: {value: MIN_PIXELS},
      uMaxPixels: {value: MAX_PIXELS},
    };
    const lookup = new Map();
    this.nodes = manifest.nodes.map(data => {
      const box = new THREE.Box3(
        new THREE.Vector3(data.min_m[0], data.min_m[2], -data.max_m[1]),
        new THREE.Vector3(data.max_m[0], data.max_m[2], -data.min_m[1]),
      );
      const node = {...data, box, parent: null, children: [], state: 'unloaded', object: null,
        bytes: HEADER_BYTES + data.count * RECORD_BYTES};
      lookup.set(`${data.level}/${data.ix}/${data.iy}`, node);
      return node;
    });
    this.roots = [];
    for (const node of this.nodes) {
      if (node.level === 0) { this.roots.push(node); continue; }
      const parent = lookup.get(`${node.level - 1}/${Math.floor(node.ix / 2)}/${Math.floor(node.iy / 2)}`);
      node.parent = parent ?? null;
      if (parent) parent.children.push(node);
      else this.roots.push(node);
    }
    this.disposable = true;
  }

  setSizeMultiplier(value) {
    this.uniforms.uSizeMul.value = value;
  }

  material(spacing) {
    return new THREE.ShaderMaterial({
      uniforms: {...this.uniforms, uSpacing: {value: spacing}},
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
    });
  }

  async load(node) {
    node.state = 'loading';
    this.loading++;
    try {
      const response = await fetch(`/lod/${node.file}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength < HEADER_BYTES) throw new Error('Dữ liệu cụm điểm không hợp lệ.');
      const header = new DataView(buffer);
      const count = header.getUint32(4, true);
      if (header.getUint32(0, true) !== MAGIC || count !== node.count ||
          buffer.byteLength !== HEADER_BYTES + count * RECORD_BYTES) {
        throw new Error('Dữ liệu cụm điểm không khớp manifest.');
      }
      const positions = new THREE.InterleavedBuffer(new Float32Array(buffer, HEADER_BYTES, count * 4), 4);
      // Stride is measured in array elements: 16 bytes per record, RGB at byte 12.
      const colors = new THREE.InterleavedBuffer(new Uint8Array(buffer, HEADER_BYTES, count * RECORD_BYTES), RECORD_BYTES);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(positions, 3, 0, false));
      geometry.setAttribute('color', new THREE.InterleavedBufferAttribute(colors, 3, 12, true));
      const object = new THREE.Points(geometry, this.material(node.spacing_m));
      object.rotation.x = -Math.PI / 2;
      object.frustumCulled = false;
      object.visible = false;
      this.scene.add(object);
      node.object = object;
      node.state = 'loaded';
      this.loadedBytes += node.bytes;
    } catch (error) {
      node.state = 'error';
      console.warn('Không tải được cụm điểm.', node.id, error);
    } finally {
      this.loading--;
    }
  }

  dispose(node) {
    if (!node.object) return;
    this.scene.remove(node.object);
    node.object.geometry.dispose();
    node.object.material.dispose();
    node.object = null;
    node.state = 'unloaded';
    this.loadedBytes -= node.bytes;
  }

  spacingPixels(node, camera, projScale) {
    if (camera.isPerspectiveCamera) {
      const distance = Math.max(0.5, node.box.distanceToPoint(camera.position));
      return node.spacing_m * projScale / distance;
    }
    return node.spacing_m * projScale;
  }

  update(camera, frustum, bufferHeight, target, report) {
    const projection = camera.projectionMatrix.elements[5];
    const projScale = projection * bufferHeight * 0.5;
    this.uniforms.uHeight.value = bufferHeight;
    this.uniforms.uMode.value = camera.isPerspectiveCamera ? 0 : 1;
    this.uniforms.uProj.value = projScale;

    const wanted = new Set();
    const renderSet = new Set();
    const walk = (node, fallback) => {
      if (!frustum.intersectsBox(node.box)) return;
      const kids = node.children.filter(child => frustum.intersectsBox(child.box));
      if (kids.length && this.spacingPixels(node, camera, projScale) > SPLIT_PIXELS) {
        const next = node.state === 'loaded' ? node : fallback;
        for (const child of kids) walk(child, next);
      } else {
        wanted.add(node);
        const shown = node.state === 'loaded' ? node : fallback;
        if (shown) renderSet.add(shown);
      }
    };
    for (const root of this.roots) walk(root, null);

    const pending = [...wanted].filter(node => node.state === 'unloaded')
      .sort((a, b) => a.box.distanceToPoint(target) - b.box.distanceToPoint(target));
    for (const node of pending) {
      if (this.loading >= MAX_LOADS) break;
      this.load(node);
    }

    for (const node of this.nodes) {
      if (node.object) node.object.visible = renderSet.has(node);
    }

    if (this.loadedBytes > CACHE_BYTES) {
      const candidates = this.nodes.filter(node => node.state === 'loaded' && !renderSet.has(node))
        .sort((a, b) => b.box.distanceToPoint(target) - a.box.distanceToPoint(target));
      for (const node of candidates) {
        if (this.loadedBytes <= CACHE_BYTES) break;
        this.dispose(node);
      }
    }

    let loaded = 0;
    for (const node of renderSet) if (node.state === 'loaded') loaded++;
    const failed = [...wanted].filter(node => node.state === 'error').length;
    report(loaded, renderSet.size, failed, this.nodes.length);
  }
}
