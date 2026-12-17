import { SurveyView } from './view.js';
import { ProfileChart } from './profile.js';

const $ = id => document.getElementById(id);
const format = (value, digits = 2) => value.toLocaleString('vi-VN', {maximumFractionDigits: digits});
let info, project, view, draft, result, simulation, profileChart;
let savedId = null, tool = null, panel = 'corridors', selected = -1, revision = 0;

function showProfile(profile) {
  const corridor = project.corridors.find(c => c.id === project.route.corridor_id);
  $('profile-panel').hidden = false;
  profileChart?.set(profile, corridor || null);
}

function feedback(text = '', error = false) {
  $('feedback').textContent = text;
  $('feedback').classList.toggle('error', error);
}

async function api(path, data, csv = false) {
  const response = await fetch(path, data === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error((await response.json()).error || `HTTP ${response.status}`);
  return csv ? response.text() : response.json();
}

function action(id, callback) {
  $(id).addEventListener('click', async () => {
    try { await callback(); } catch (error) { feedback(error.message, true); }
  });
}

function node(tag, text = '', classname = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = classname;
  return element;
}

function button(text, callback, label = text) {
  const element = node('button', text);
  element.type = 'button';
  element.setAttribute('aria-label', label);
  element.addEventListener('click', callback);
  return element;
}

function numeric(label, value, callback) {
  const element = node('label', label, 'field');
  const input = node('input');
  input.type = 'number';
  input.step = 'any';
  input.value = value;
  input.addEventListener('change', () => {
    if (Number.isFinite(input.valueAsNumber)) callback(input.valueAsNumber);
    else input.value = value;
  });
  element.append(input);
  return element;
}

function option(value, label) {
  const element = node('option', label);
  element.value = value;
  return element;
}

function setTool(value) {
  tool = value;
  $('draw').setAttribute('aria-pressed', String(value === 'corridor'));
  $('add-waypoint').setAttribute('aria-pressed', String(value === 'waypoint'));
  $('map-help').textContent = value === 'corridor' ? 'Bấm bản đồ để thêm điểm đường tâm'
    : value === 'waypoint' ? 'Bấm bản đồ để đặt một waypoint tại Z đã nhập'
    : (view?.mode === 'perspective' ? 'Kéo để xoay · Kéo chuột phải để di chuyển · Cuộn để thu phóng'
      : 'Kéo để di chuyển · Cuộn để thu phóng');
  if (view) view.canvas.style.cursor = value ? 'crosshair' : 'grab';
}

function switchPanel(value) {
  panel = value;
  setTool(null);
  $('corridor-panel').hidden = value !== 'corridors';
  $('waypoint-panel').hidden = value !== 'waypoints';
  $('show-corridors').setAttribute('aria-pressed', String(value === 'corridors'));
  $('show-waypoints').setAttribute('aria-pressed', String(value === 'waypoints'));
}

function updateScene() { view?.renderProject(project, draft, selected, result); }

function changed(rerender = true) {
  revision++;
  result = null;
  stop();
  profileChart?.clear();
  $('profile-panel').hidden = true;
  renderResults();
  if (rerender) renderLists();
  updateScene();
}

function openDraft(corridor) {
  draft = corridor ? structuredClone(corridor) : {id: crypto.randomUUID(), name: `Hành lang ${project.corridors.length + 1}`,
    width_m: 8, floor_m: 20, ceiling_m: 40, centerline: [], visible: true};
  $('corridor-name').value = draft.name;
  $('width').value = draft.width_m;
  $('floor').value = draft.floor_m;
  $('ceiling').value = draft.ceiling_m;
  $('corridor-form').hidden = false;
  $('remove-corridor').hidden = !corridor;
  renderCenterline();
  updateScene();
  setTool(corridor ? null : 'corridor');
}

function closeDraft() {
  draft = null;
  $('corridor-form').hidden = true;
  setTool(null);
  updateScene();
}

function renderCenterline() {
  $('centerline').replaceChildren(...draft.centerline.map((point, i) => {
    const row = node('div', '', 'row');
    const input = node('div', '', 'fields two');
    point.forEach((value, axis) => input.append(numeric(['X', 'Y'][axis], value, v => { point[axis] = v; updateScene(); })));
    row.append(input, button('×', () => { draft.centerline.splice(i, 1); renderCenterline(); updateScene(); }, `Xóa điểm tâm ${i + 1}`));
    return row;
  }));
}

function renderLists() {
  const route = project.route;
  $('corridors').replaceChildren(...project.corridors.map(corridor => {
    const row = node('div', '', 'row');
    row.append(node('span', corridor.name), button(corridor.visible ? 'Ẩn' : 'Hiện', () => {
      corridor.visible = !corridor.visible;
      if (draft?.id === corridor.id) draft.visible = corridor.visible;
      renderLists(); updateScene();
    }, `${corridor.visible ? 'Ẩn' : 'Hiện'} ${corridor.name}`), button('Sửa', () => openDraft(corridor), `Sửa ${corridor.name}`));
    return row;
  }));
  $('route-corridor').replaceChildren(option('', 'Chọn hành lang'), ...project.corridors.map(c => option(c.id, c.name)));
  $('route-corridor').value = route.corridor_id || '';
  $('waypoints').replaceChildren(...route.waypoints.map((point, i) => {
    const row = node('li', '', `waypoint-row${i === selected ? ' active' : ''}`);
    const head = node('div', '', 'row-head');
    const controls = node('div', '', 'button-row');
    const up = button('↑', () => reorder(i, -1), `Đưa waypoint ${i + 1} lên`);
    const down = button('↓', () => reorder(i, 1), `Đưa waypoint ${i + 1} xuống`);
    up.disabled = i === 0;
    down.disabled = i === route.waypoints.length - 1;
    controls.append(up, down, button('×', () => { route.waypoints.splice(i, 1); selected = -1; changed(); }, `Xóa waypoint ${i + 1}`));
    head.append(button(`Waypoint ${i + 1}`, () => { selected = i; renderLists(); updateScene(); }), controls);
    const values = node('div', '', 'fields three');
    point.forEach((value, axis) => values.append(numeric(['X (m)', 'Y (m)', 'Z (m)'][axis], value, v => { point[axis] = v; changed(); })));
    row.append(head, values);
    return row;
  }));
}

function reorder(i, offset) {
  const list = project.route.waypoints;
  const j = i + offset;
  [list[i], list[j]] = [list[j], list[i]];
  selected = j;
  changed();
}

function renderResults() {
  const rows = $('result-rows');
  $('route-length').textContent = result ? `${format(result.length_m)} m · ${format(result.duration_s)} s` : '';
  if (!result) {
    rows.textContent = project.route.waypoints.length >= 2 && project.route.corridor_id
      ? 'Bấm Kiểm tra tuyến để cập nhật kết quả.' : 'Chọn hành lang và thêm ít nhất hai waypoint để kiểm tra.';
    return;
  }
  const table = node('table');
  const head = table.createTHead().insertRow();
  for (const label of ['Đoạn', 'Vượt hành lang', 'Chạm ô có điểm đo', 'Chưa quan sát']) {
    const column = node('th', label);
    column.scope = 'col';
    head.append(column);
  }
  const body = table.createTBody();
  for (const line of result.segments) {
    const row = body.insertRow();
    row.append(node('td', `${line.from} → ${line.to}`, 'line-id'));
    for (const flag of [line.outside_corridor, line.occupied, line.unknown]) row.append(node('td', flag ? 'Có' : '—', flag ? 'flag' : ''));
  }
  rows.replaceChildren(table);
}

function loadProject(value, id = null) {
  project = value;
  savedId = id === 'example' ? null : id;
  selected = -1;
  $('name').value = project.name;
  $('speed').value = project.route.speed_mps;
  $('clearance').value = project.route.clearance_m;
  closeDraft();
  changed();
  switchPanel(project.route.waypoints.length ? 'waypoints' : 'corridors');
}

async function refreshProjects() {
  const list = await api('/api/projects');
  $('projects').replaceChildren(option('', 'Dự án đã lưu'), ...list.map(item => option(item.id, item.name)));
  if (savedId) $('projects').value = savedId;
}

function snapshot() {
  if (draft) throw new Error('Áp dụng hoặc hủy phần chỉnh hành lang trước.');
  return structuredClone(project);
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const anchor = node('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function speedMps() {
  return (project.route.speed_mps || 0) * (Number($('speed-x')?.value) || 1);
}

function sampleAt(profile, distance) {
  const samples = profile.samples;
  if (!samples.length) return null;
  if (distance <= samples[0].d) return samples[0];
  if (distance >= profile.length_m) return samples[samples.length - 1];
  let lo = 0, hi = samples.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].d <= distance) lo = mid; else hi = mid;
  }
  return samples[lo];
}

async function play() {
  if (!view) throw new Error('Cần WebGL để mô phỏng.');
  const profile = await api('/api/profile', snapshot());
  if (!profile.samples || profile.samples.length < 2) throw new Error('Cần hai waypoint khác nhau để mô phỏng.');
  showProfile(profile);
  simulation = {profile, travel: 0, playing: true, lastTime: performance.now()};
  $('scrub').max = String(profile.length_m);
  $('scrub').value = '0';
  $('scrub').disabled = false;
  $('pause').disabled = false;
  $('pause-label').textContent = 'Tạm dừng';
  $('sim-warn').hidden = true;
  setTool(null);
  renderSim();
}

function stop() {
  simulation = null;
  if (view) { view.drone.visible = false; view.setDroneBlocked(false); }
  $('simulation').textContent = '0,0 m';
  $('sim-alt').textContent = 'Z —';
  $('sim-warn').hidden = true;
  $('scrub').disabled = true;
  $('pause').disabled = true;
  profileChart?.sync(null);
}

function tick(now) {
  if (!simulation) return;
  if (simulation.playing) {
    const dt = Math.min(0.1, (now - simulation.lastTime) / 1000);
    simulation.lastTime = now;
    simulation.travel = Math.min(simulation.profile.length_m, simulation.travel + speedMps() * dt);
  }
  renderSim();
}

function renderSim() {
  const {profile, travel} = simulation;
  const sample = sampleAt(profile, travel);
  if (!sample) return;
  const next = sampleAt(profile, Math.min(profile.length_m, travel + 0.4)) || sample;
  const dir = [next.x - sample.x, next.y - sample.y, next.z - sample.z];
  const len = Math.hypot(...dir);
  const direction = len > 1e-6 ? dir.map(v => v / len) : [1, 0, 0];
  view.setDronePose([sample.x, sample.y, sample.z], direction);
  view.setDroneBlocked(sample.blocked);
  $('simulation').textContent = `${format(travel, 1)} / ${format(profile.length_m, 1)} m`;
  $('sim-alt').textContent = `Z ${format(sample.z, 2)} m`;
  $('scrub').value = String(travel);
  if (sample.blocked) {
    $('sim-warn').hidden = false;
    if (simulation.playing) { simulation.playing = false; $('pause-label').textContent = 'Tiếp tục'; }
  } else {
    $('sim-warn').hidden = true;
  }
  if (travel >= profile.length_m) {
    simulation.playing = false;
    $('pause-label').textContent = 'Tạm dừng';
  }
  profileChart?.sync(travel);
}

async function start() {
  info = await api('/api/info');
  try {
    view = new SurveyView($('map'), info, {
      mode: () => tool, canDrag: () => panel === 'waypoints' && !tool,
      altitude: mode => mode === 'corridor' ? draft.ceiling_m : $('altitude').valueAsNumber,
      place(mode, point) {
        if (mode === 'corridor') { draft.centerline.push(point.slice(0, 2)); renderCenterline(); updateScene(); }
        else { project.route.waypoints.push(point); selected = project.route.waypoints.length - 1; changed(); }
      },
      select(i) { selected = i; renderLists(); updateScene(); },
      drag(i, point) { project.route.waypoints[i] = point; changed(false); },
      dragEnd() { renderLists(); }, tick,
      tiles(loaded, visible, failed, total) {
        $('point-status').textContent = total === 0 ? 'Chưa có cụm điểm' : failed ? `${failed} cụm điểm lỗi` : `${loaded}/${visible} cụm điểm trong tầm nhìn`;
      },
      volumes(loaded, visible, failed) {
        const status = $('flight-volume-status');
        const pending = visible - loaded - failed;
        const message = [
          pending ? `Đang tải ${loaded}/${visible} cụm vùng bay` : '',
          failed ? `${failed} cụm tải lỗi. Tắt và bật lại để thử lại.` : '',
        ].filter(Boolean).join(' · ');
        if (status.textContent !== message) status.textContent = message;
      },
    });
  } catch (error) {
    $('point-status').textContent = `Không thể mở bản đồ: ${error.message}`;
    console.error(error);
  }
  $('grid-note').textContent = `Lưới ${format(info.voxel_m)} m · ${format(info.counts.occupied, 0)} ô có điểm đo · ${format(info.counts.free, 0)} ô xác nhận trống. Z theo bản quét. Kết quả dùng để thiết kế và mô phỏng.`;
  loadProject(structuredClone(info.project));
  await refreshProjects();
  profileChart = new ProfileChart($('profile-chart'), {
    onSeek(distance) {
      if (!simulation) return;
      simulation.travel = Math.min(simulation.profile.length_m, distance);
      simulation.playing = false;
      $('pause-label').textContent = 'Tiếp tục';
      renderSim();
    },
  });
  bind();
  $('flight-volumes').disabled = !view?.volumeMetadata;
}

function bind() {
  action('show-corridors', () => switchPanel('corridors'));
  action('show-waypoints', () => switchPanel('waypoints'));
  action('new', () => { loadProject(structuredClone(info.project)); $('projects').value = ''; feedback('Đã mở dự án mới.'); });
  action('open', async () => {
    const key = $('projects').value;
    if (!key) throw new Error('Chọn dự án cần mở.');
    const value = await api(`/api/projects/${encodeURIComponent(key)}`);
    loadProject(value.project, value.id);
    feedback(`Đã mở ${value.project.name}.`);
  });
  action('save', async () => {
    const active = project;
    const value = await api(savedId ? `/api/projects/${savedId}` : '/api/projects', snapshot());
    if (project === active) savedId = value.id;
    await refreshProjects();
    feedback('Đã lưu dự án cho Web và UE5.');
  });
  action('import', () => $('file').click());
  $('file').addEventListener('change', async () => {
    try {
      const [file] = $('file').files;
      if (!file) return;
      const value = await api('/api/normalize', JSON.parse(await file.text()));
      loadProject(value);
      $('projects').value = '';
      feedback(`Đã nhập ${value.name}.`);
    } catch (error) { feedback(error.message, true); }
    finally { $('file').value = ''; }
  });
  $('name').addEventListener('input', () => { project.name = $('name').value; });
  $('route-corridor').addEventListener('change', () => { project.route.corridor_id = $('route-corridor').value || null; changed(); });
  for (const [field, property] of [['speed', 'speed_mps'], ['clearance', 'clearance_m']]) {
    $(field).addEventListener('change', () => {
      const v = $(field).valueAsNumber;
      if (!Number.isFinite(v) || v < 0 || (field === 'speed' && v === 0)) {
        $(field).value = project.route[property];
        feedback('Kiểm tra lại tốc độ và khoảng hở.', true);
      } else { project.route[property] = v; changed(); }
    });
  }
  action('new-corridor', () => openDraft());
  action('draw', () => setTool(tool === 'corridor' ? null : 'corridor'));
  action('undo', () => { draft.centerline.pop(); renderCenterline(); updateScene(); });
  action('cancel-corridor', closeDraft);
  action('remove-corridor', () => {
    project.corridors = project.corridors.filter(c => c.id !== draft.id);
    if (project.route.corridor_id === draft.id) project.route.corridor_id = null;
    closeDraft(); changed();
  });
  for (const [field, property] of [['width', 'width_m'], ['floor', 'floor_m'], ['ceiling', 'ceiling_m']]) {
    $(field).addEventListener('change', () => {
      const v = $(field).valueAsNumber;
      if (Number.isFinite(v) && (field !== 'width' || v > 0)) { draft[property] = v; updateScene(); }
    });
  }
  $('corridor-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = $('corridor-name').value.trim();
    if (!name || new Set(draft.centerline.map(p => p.join(','))).size < 2 || draft.floor_m >= draft.ceiling_m) {
      feedback('Nhập tên, vẽ hai điểm khác nhau và đặt đáy thấp hơn đỉnh.', true);
      return;
    }
    const index = project.corridors.findIndex(c => c.id === draft.id);
    draft.name = name;
    if (index < 0) project.corridors.push(draft);
    else project.corridors[index] = draft;
    project.route.corridor_id ||= draft.id;
    closeDraft(); changed(); feedback('Đã áp dụng hành lang.');
  });
  action('add-waypoint', () => {
    if (!view) throw new Error('Cần WebGL để đặt waypoint trên bản đồ.');
    if (!project.route.corridor_id) throw new Error('Chọn hành lang của tuyến trước.');
    if (!Number.isFinite($('altitude').valueAsNumber)) throw new Error('Nhập Z khi đặt waypoint.');
    setTool(tool === 'waypoint' ? null : 'waypoint');
  });
  action('check', async () => {
    const current = revision;
    const snapshotValue = snapshot();
    const [value, profile] = await Promise.all([
      api('/api/check', snapshotValue),
      api('/api/profile', snapshotValue),
    ]);
    if (revision === current) {
      result = value;
      showProfile(profile);
      renderResults();
      updateScene();
      feedback('Đã kiểm tra toàn bộ các đoạn tuyến.');
    }
  });
  action('download-json', async () => download('du-an-uav.json', JSON.stringify(await api('/api/normalize', snapshot()), null, 2), 'application/json'));
  action('download-csv', async () => download('waypoints.csv', await api('/api/waypoints.csv', snapshot(), true), 'text/csv'));
  action('download-kml', async () => download('duong-bay.kml', await api('/api/export.kml', snapshot(), true), 'application/vnd.google-earth.kml+xml'));
  action('download-geojson', async () => download('duong-bay.geojson', await api('/api/export.geojson', snapshot(), true), 'application/geo+json'));
  action('download-plan', async () => download('duong-bay.plan', await api('/api/export.plan', snapshot(), true), 'application/json'));
  const setViewMode = mode => {
    view?.setMode(mode);
    $('top').setAttribute('aria-pressed', String(mode === 'top'));
    $('perspective').setAttribute('aria-pressed', String(mode === 'perspective'));
    $('fpv').setAttribute('aria-pressed', String(mode === 'fpv'));
    setTool(null);
    updateScene();
  };
  action('top', () => setViewMode('top'));
  action('perspective', () => setViewMode('perspective'));
  action('fpv', () => setViewMode('fpv'));
  action('fit', () => view?.fit());
  action('flight-volumes', async () => {
    const toggle = $('flight-volumes');
    const enabled = toggle.getAttribute('aria-pressed') !== 'true';
    toggle.disabled = true;
    try {
      await view.setFlightVolumes(enabled);
      toggle.setAttribute('aria-pressed', String(enabled));
      $('flight-volume-legend').hidden = !enabled;
    } finally {
      toggle.disabled = false;
    }
  });
  $('point-size').addEventListener('input', () => view?.setPointSize($('point-size').valueAsNumber));
  action('play', play);
  action('pause', () => {
    if (!simulation) return;
    simulation.playing = !simulation.playing;
    if (simulation.playing) simulation.lastTime = performance.now();
    $('pause-label').textContent = simulation.playing ? 'Tạm dừng' : 'Tiếp tục';
  });
  action('stop', stop);
  $('scrub').addEventListener('input', () => {
    if (!simulation) return;
    simulation.travel = Number($('scrub').value);
    simulation.playing = false;
    $('pause-label').textContent = 'Tiếp tục';
    renderSim();
  });
  $('speed-x').addEventListener('change', () => {
    if (simulation) simulation.lastTime = performance.now();
  });
}

start().catch(error => feedback(error.message, true));
