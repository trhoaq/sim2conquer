import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { LodCloud } from './lod.js';

const vec = (x, y, z) => new THREE.Vector3(x, y, z);
const local = ([e, n, u]) => vec(e, u, -n);

export class SurveyView {
  constructor(host, info, events) {
    this.host = host;
    this.origin = info.origin_m;
    this.events = events;
    this.span = Math.max(...info.upper_m.slice(0, 2).map((v, i) => v - this.origin[i]));
    this.center = local(info.upper_m.map((v, i) => (v - this.origin[i]) / 2));
    this.mode = 'top';
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x080b16);
    const grid = new THREE.GridHelper(Math.ceil(this.span / 50) * 50, Math.ceil(this.span / 25) * 2, 0x28325a, 0x161c33);
    grid.position.set(this.center.x, -0.15, this.center.z);
    this.scene.add(grid);
    this.layers = new THREE.Group();
    this.scene.add(this.layers);
    this.renderer = new THREE.WebGLRenderer({antialias: true, powerPreference: 'high-performance'});
    this.renderer.autoClear = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.canvas = this.renderer.domElement;
    this.canvas.setAttribute('aria-label', 'Bản đồ point cloud tương tác');
    host.prepend(this.canvas);
    this.ray = new THREE.Raycaster();
    this.pickables = [];
    this.material = new THREE.PointsMaterial({size: 2.5, sizeAttenuation: false, vertexColors: true});
    this.loader = new PLYLoader();
    this.lodCloud = info.lod ? new LodCloud(info.lod, this.scene) : null;
    this.tiles = this.lodCloud ? [] : (info.cloud?.tiles || []).map(tile => ({...tile, box: new THREE.Box3(
      local([tile.min_m[0], tile.max_m[1], tile.min_m[2]]),
      local([tile.max_m[0], tile.min_m[1], tile.max_m[2]]))}));
    this.drone = new THREE.Group();
    this.drone.visible = false;
    this.drone.rotation.order = 'YXZ';
    this.droneScene = new THREE.Scene();
    this.droneScene.add(this.drone);
    this.blockMarker = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 16, 12),
      new THREE.MeshBasicMaterial({color: 0xff4b4b, transparent: true, opacity: 0.42, depthWrite: false}));
    this.blockMarker.visible = false;
    this.drone.add(this.blockMarker);
    this.droneSize = info.drone ?? {width_m: 0.35, height_m: 0.35 * (25.5 / 221.69754)};
    this.volumeMetadata = info.flight_volume;
    this.loadDrone();
    this.setMode('top');
    this.fit();
    new ResizeObserver(() => this.resize()).observe(host);
    this.canvas.addEventListener('pointerdown', e => this.down(e), true);
    this.canvas.addEventListener('pointermove', e => this.move(e), true);
    this.canvas.addEventListener('pointerup', e => this.up(e), true);
    this.canvas.addEventListener('pointercancel', () => {
      const picked = this.pointer?.picked;
      this.pointer = null;
      if (picked) this.events.dragEnd(picked.index);
    });
    this.lastTiles = -Infinity;
    this.renderer.setAnimationLoop(now => this.frame(now));
  }

  world([x, y, z]) {
    return local([x - this.origin[0], y - this.origin[1], z - this.origin[2]]);
  }

  materialColor(color, opacity = 1) {
    return new THREE.MeshBasicMaterial({color, opacity, transparent: opacity < 1, depthTest: false, depthWrite: false});
  }

  loadDrone() {
    const {width_m: width, height_m: height} = this.droneSize;
    const marker = new THREE.Mesh(new THREE.BoxGeometry(width, height, width), this.materialColor(0xffe99b));
    this.drone.add(marker);

    this.loader.load('/models/drone_v2.ply', geometry => {
      geometry.center();
      const size = geometry.boundingBox.getSize(vec(0, 0, 0));
      geometry.scale(width / size.x, height / size.y, width / size.z);
      geometry.computeVertexNormals();
      const model = new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
        color: geometry.hasAttribute('color') ? 0xffffff : 0xcad1ee,
        vertexColors: geometry.hasAttribute('color'),
        shininess: 35,
      }));
      this.drone.add(model);
      this.drone.remove(marker);
      marker.geometry.dispose();
      marker.material.dispose();

      const light = new THREE.DirectionalLight(0xfff5e4, 1.6);
      light.position.set(3, 8, 5);
      this.droneScene.add(light, new THREE.HemisphereLight(0xe1efff, 0x6b7586, 1.4));
    }, undefined, error => console.warn('Không tải được mô hình drone.', error));
  }

  setMode(mode) {
    const target = this.controls?.target.clone() || this.center.clone();
    this.controls?.dispose();
    this.controls = null;
    this.mode = mode;
    this.applyMarkerScale();
    if (mode === 'fpv') {
      this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 4000);
      this.camera.position.copy(target);
      this.resize();
      this.updateFpv();
      return;
    }
    this.camera = mode === 'top' ? new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 4000)
      : new THREE.PerspectiveCamera(47, 1, 0.1, 4000);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.target.copy(target);
    this.controls.enableDamping = true;
    this.controls.enableRotate = mode !== 'top';
    this.controls.mouseButtons.LEFT = mode === 'top' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    this.camera.position.copy(target).add(mode === 'top' ? vec(0, this.span * 2, 0.001) : vec(this.span * 0.72, this.span * 0.85, this.span * 0.78));
    this.resize();
    this.controls.update();
  }

  updateFpv() {
    if (this.mode !== 'fpv') return;
    const euler = new THREE.Euler(this.drone.rotation.x, this.drone.rotation.y, 0, 'YXZ');
    const quat = new THREE.Quaternion().setFromEuler(euler);
    const anchor = this.drone.visible ? this.drone.position : this.center;
    this.camera.position.copy(anchor).add(new THREE.Vector3(-0.55, 0.26, 0).applyQuaternion(quat));
    this.camera.lookAt(anchor.clone().add(new THREE.Vector3(10, -0.1, 0).applyQuaternion(quat)));
  }

  applyMarkerScale() {
    const scale = this.mode === 'fpv' ? 0.3 : 1;
    for (const marker of this.pointMarkers || []) marker.scale.setScalar(scale);
  }

  fit() {
    if (this.mode === 'fpv') { this.updateFpv(); return; }
    this.controls.target.copy(this.center);
    this.camera.zoom = 1;
    this.camera.position.copy(this.center).add(this.mode === 'top' ? vec(0, this.span * 2, 0.001)
      : vec(this.span * 0.72, this.span * 0.85, this.span * 0.78));
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  resize() {
    const width = Math.max(this.host.clientWidth, 1), height = Math.max(this.host.clientHeight, 1);
    this.viewportHeight = height;
    const aspect = width / height;
    if (this.mode === 'top') {
      const half = this.span * 0.55 * Math.max(1, 1 / aspect);
      Object.assign(this.camera, {left: -half * aspect, right: half * aspect, top: half, bottom: -half});
    } else this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  setPointSize(value) { this.material.size = value; this.lodCloud?.setSizeMultiplier(value / 2.5); }

  async setFlightVolumes(enabled) {
    if (enabled && !this.flightVolumes) {
      const { FlightVolumeView } = await import('./volumes.js');
      this.flightVolumes = new FlightVolumeView(this.volumeMetadata, this.events.volumes);
    }
    this.flightVolumes?.setEnabled(enabled);
    this.lastTiles = -Infinity;
  }

  streamTiles() {
    this.camera.updateMatrixWorld();
    const matrix = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(matrix);
    const visible = this.tiles.filter(t => frustum.intersectsBox(t.box));
    const target = this.controls?.target || this.drone.position;
    if (this.lodCloud) {
      this.lodCloud.update(this.camera, frustum, this.renderer.domElement.height, target, this.events.tiles);
      this.flightVolumes?.stream(frustum, target, this.camera, this.viewportHeight);
      return;
    }
    const pending = visible.filter(t => !t.state).sort((a, b) => a.box.distanceToPoint(target) - b.box.distanceToPoint(target));
    const loading = this.tiles.filter(t => t.state === 'loading').length;
    for (const tile of pending.slice(0, Math.max(0, 5 - loading))) {
      tile.state = 'loading';
      this.loader.load(`/points/${tile.file}`, geometry => {
        const object = new THREE.Points(geometry, this.material);
        object.rotation.x = -Math.PI / 2;
        this.scene.add(object);
        tile.state = 'loaded';
      }, undefined, () => { tile.state = 'error'; });
    }
    this.events.tiles(visible.filter(t => t.state === 'loaded').length, visible.length,
      visible.filter(t => t.state === 'error').length, this.tiles.length);
    this.flightVolumes?.stream(frustum, target, this.camera, this.viewportHeight);
  }

  line(points, color, opacity = 1) {
    const material = new THREE.LineBasicMaterial({color, opacity, transparent: opacity < 1, depthTest: false, depthWrite: false});
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material);
    line.renderOrder = 2;
    this.layers.add(line);
  }

  corridor(c, color) {
    const center = c.centerline;
    const radius = c.width_m / 2;
    for (let i = 1; i < center.length; i++) {
      const [ax, ay] = center[i - 1], [bx, by] = center[i];
      const angle = Math.atan2(by - ay, bx - ax);
      const rings = [];
      for (const [x, y, start] of [[bx, by, angle - Math.PI / 2], [ax, ay, angle + Math.PI / 2]]) {
        for (let j = 0; j <= 12; j++) {
          const theta = start + j * Math.PI / 12;
          rings.push([x + radius * Math.cos(theta), y + radius * Math.sin(theta)]);
        }
      }
      const shape = new THREE.Shape(rings.map(([x, y]) => new THREE.Vector2(x - this.origin[0], y - this.origin[1])));
      const height = Math.max(c.ceiling_m - c.floor_m, 0.001);
      const volume = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, {depth: height, bevelEnabled: false}), this.materialColor(color, 0.105));
      volume.rotation.x = -Math.PI / 2;
      volume.position.y = c.floor_m - this.origin[2];
      volume.renderOrder = 1;
      this.layers.add(volume);
      rings.push(rings[0]);
      this.line(rings.map(p => this.world([...p, c.ceiling_m])), color, 0.72);
      if (this.mode !== 'top') {
        this.line(rings.map(p => this.world([...p, c.floor_m])), color, 0.42);
        for (const j of [0, 12, 13, 25]) this.line([this.world([...rings[j], c.floor_m]), this.world([...rings[j], c.ceiling_m])], color, 0.35);
      }
    }
    if (center.length) this.line(center.map(p => this.world([...p, c.ceiling_m])), color, 0.85);
  }

  renderProject(project, draft, active, result) {
    this.layers.traverse(object => { object.geometry?.dispose(); object.material?.dispose(); });
    this.layers.clear();
    this.pickables = [];
    this.pointMarkers = [];
    for (const corridor of project.corridors) {
      if (corridor.visible && corridor.id !== draft?.id) this.corridor(corridor, corridor.id === project.route.corridor_id ? 0x52e3b7 : 0x638bff);
    }
    if (draft) this.corridor(draft, 0x57dfda);
    const waypoints = project.route.waypoints;
    const positions = waypoints.map(p => this.world(p));
    for (let i = 1; i < positions.length; i++) {
      const status = result?.segments[i - 1];
      const color = status?.occupied ? 0xff8177 : status?.outside_corridor ? 0xcba4ff : status?.unknown ? 0xfbc478 : 0xffedaa;
      const path = status?.path?.length >= 2 ? status.path : [waypoints[i - 1], waypoints[i]];
      this.line(path.map(p => this.world(p)), color);
    }
    positions.forEach((position, index) => {
      const marker = new THREE.Mesh(new THREE.SphereGeometry(active === index ? 2.2 : 1.5, 12, 8), this.materialColor(active === index ? 0x67e8dc : 0xffebae));
      marker.position.copy(position);
      marker.renderOrder = 3;
      this.layers.add(marker);
      this.pickables.push({marker, index, z: waypoints[index][2]});
      this.pointMarkers.push(marker);
    });
    this.applyMarkerScale();
  }

  setRay(e) {
    const rect = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((e.clientX - rect.left) * 2 / rect.width - 1,
      1 - (e.clientY - rect.top) * 2 / rect.height), this.camera);
  }

  floorPoint(e, z) {
    this.setRay(e);
    const point = this.ray.ray.intersectPlane(new THREE.Plane(vec(0, 1, 0), this.origin[2] - z), vec(0, 0, 0));
    return point && [point.x + this.origin[0], -point.z + this.origin[1], z].map(v => Math.round(v * 1000) / 1000);
  }

  down(e) {
    if (e.button !== 0) return;
    this.setRay(e);
    this.layers.updateMatrixWorld();
    const hit = this.events.canDrag() && this.ray.intersectObjects(this.pickables.map(p => p.marker), false)[0];
    const picked = hit && this.pickables.find(p => p.marker === hit.object);
    const tool = this.events.mode();
    this.pointer = {x: e.clientX, y: e.clientY, picked, tool};
    if (picked || tool) {
      e.stopImmediatePropagation();
      this.canvas.setPointerCapture(e.pointerId);
      if (picked) this.events.select(picked.index);
    }
  }

  move(e) {
    if (!this.pointer?.picked) return;
    e.stopImmediatePropagation();
    const {index, z} = this.pointer.picked;
    const point = this.floorPoint(e, z);
    if (point) this.events.drag(index, point);
  }

  up(e) {
    if (!this.pointer || e.button !== 0) return;
    const {x, y, picked, tool} = this.pointer;
    this.pointer = null;
    if (!picked && !tool) return;
    e.stopImmediatePropagation();
    if (picked) this.events.dragEnd(picked.index);
    else if (Math.hypot(e.clientX - x, e.clientY - y) < 6) {
      const altitude = this.events.altitude(tool);
      const point = Number.isFinite(altitude) && this.floorPoint(e, altitude);
      if (point) this.events.place(tool, point);
    }
  }

  frame(now) {
    if (this.controls) this.controls.update();
    else this.updateFpv();
    if (now - this.lastTiles > 165) {
      this.streamTiles();
      this.lastTiles = now;
    }
    this.events.tick(now);
    this.renderer.render(this.scene, this.camera);
    this.flightVolumes?.render(this.renderer, this.camera);
    if (this.drone.visible) {
      // Keep the drone visible over the point cloud with depth testing for its own mesh.
      this.renderer.clearDepth();
      this.renderer.render(this.droneScene, this.camera);
    }
  }

  setDrone(a, b, fraction) {
    const start = this.world(a), end = this.world(b);
    this.drone.position.copy(start).lerp(end, fraction);
    const heading = end.sub(start);
    if (heading.x !== 0 || heading.z !== 0) this.drone.rotation.y = Math.atan2(-heading.z, heading.x);
    this.drone.visible = true;
  }

  setDronePose(position, direction) {
    this.drone.position.copy(this.world(position));
    const dir = local(direction);
    const horizontal = Math.hypot(dir.x, dir.z);
    if (horizontal > 1e-6) this.drone.rotation.y = Math.atan2(-dir.z, dir.x);
    this.drone.rotation.x = Math.atan2(dir.y, horizontal);
    this.drone.visible = true;
  }

  setDroneBlocked(blocked) {
    if (this.blockMarker) this.blockMarker.visible = blocked;
  }
}
