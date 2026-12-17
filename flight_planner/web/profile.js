const NS = 'http://www.w3.org/2000/svg';
const number = v => v.toLocaleString('vi-VN', {maximumFractionDigits: 1});

export class ProfileChart {
  constructor(host, options = {}) {
    this.host = host;
    this.onSeek = options.onSeek || null;
    this.profile = null;
    this.corridor = null;
    this.marker = null;
    this.hoverD = null;
    this.width = 420;
    this.height = 168;
    this.margin = {left: 42, right: 12, top: 10, bottom: 24};
    host.classList.add('profile-chart');
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('role', 'img');
    this.svg.setAttribute('aria-label', 'Biểu đồ mặt cắt dọc tuyến bay');
    host.append(this.svg);
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'profile-tooltip';
    this.tooltip.hidden = true;
    host.append(this.tooltip);
    this.svg.addEventListener('pointermove', event => this.onMove(event));
    this.svg.addEventListener('pointerleave', () => { this.hoverD = null; this.tooltip.hidden = true; this.drawHover(); });
    this.svg.addEventListener('click', event => {
      const d = this.distanceAt(event);
      if (d !== null && this.onSeek) this.onSeek(d);
    });
    new ResizeObserver(() => {
      const width = Math.max(240, host.clientWidth);
      if (width !== this.width) { this.width = width; this.render(); }
    }).observe(host);
  }

  set(profile, corridor) {
    this.profile = profile;
    this.corridor = corridor;
    this.marker = null;
    this.hoverD = null;
    this.render();
  }

  clear() {
    this.profile = null;
    this.corridor = null;
    this.marker = null;
    this.svg.innerHTML = '';
    this.tooltip.hidden = true;
  }

  sync(distance) {
    this.marker = distance;
    this.drawHover();
  }

  scales() {
    const samples = this.profile.samples;
    const length = this.profile.length_m || 1;
    let low = Math.min(...samples.map(s => s.z));
    let high = Math.max(...samples.map(s => s.z));
    if (this.corridor) {
      low = Math.min(low, this.corridor.floor_m);
      high = Math.max(high, this.corridor.ceiling_m);
    }
    if (high - low < 1) { high += 0.5; low -= 0.5; }
    const pad = (high - low) * 0.08;
    low -= pad; high += pad;
    const {left, right, top, bottom} = this.margin;
    const w = this.width - left - right, h = this.height - top - bottom;
    const x = d => left + (d / length) * w;
    const y = z => top + (1 - (z - low) / (high - low)) * h;
    return {x, y, low, high, length, left, right, top, bottom, w, h};
  }

  distanceAt(event) {
    if (!this.profile) return null;
    const rect = this.svg.getBoundingClientRect();
    const px = (event.clientX - rect.left) * (this.width / rect.width);
    const {left, w, length} = this.scales();
    const ratio = Math.min(1, Math.max(0, (px - left) / w));
    return ratio * length;
  }

  nearest(distance) {
    const samples = this.profile.samples;
    let lo = 0, hi = samples.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].d < distance) lo = mid + 1; else hi = mid;
    }
    const a = samples[Math.max(0, lo - 1)], b = samples[lo];
    return Math.abs(a.d - distance) <= Math.abs(b.d - distance) ? a : b;
  }

  render() {
    if (!this.profile || !this.profile.samples?.length) { this.svg.innerHTML = ''; return; }
    const {samples, length_m: length} = this.profile;
    const s = this.scales();
    const {x, y, low, high, left, top, w, h, bottom, right} = s;
    this.svg.setAttribute('viewBox', `0 0 ${this.width} ${this.height}`);
    this.svg.setAttribute('width', this.width);
    this.svg.setAttribute('height', this.height);
    const parts = [];
    // horizontal grid + y ticks
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const value = low + (high - low) * i / ticks;
      const py = y(value);
      parts.push(`<line class="pc-grid" x1="${left}" y1="${py}" x2="${left + w}" y2="${py}"/>`);
      parts.push(`<text class="pc-tick" x="${left - 6}" y="${py + 3}" text-anchor="end">${number(value)}</text>`);
    }
    // corridor band
    if (this.corridor) {
      const yTop = y(this.corridor.ceiling_m), yFloor = y(this.corridor.floor_m);
      parts.push(`<rect class="pc-band" x="${left}" y="${yTop}" width="${w}" height="${Math.max(1, yFloor - yTop)}"/>`);
      parts.push(`<line class="pc-band-edge" x1="${left}" y1="${yTop}" x2="${left + w}" y2="${yTop}"/>`);
      parts.push(`<line class="pc-band-edge" x1="${left}" y1="${yFloor}" x2="${left + w}" y2="${yFloor}"/>`);
    }
    // status bands (blocked / unknown)
    for (const sample of samples) {
      if (!sample.blocked && !sample.unknown) continue;
      const half = Math.max(0.6, length / w * 0.6);
      const x0 = x(Math.max(0, sample.d - half)), x1 = x(Math.min(length, sample.d + half));
      parts.push(`<rect class="${sample.blocked ? 'pc-flag-blocked' : 'pc-flag-unknown'}" x="${x0}" y="${top}" width="${Math.max(0.8, x1 - x0)}" height="${h}"/>`);
    }
    // x ticks
    for (let i = 0; i <= 4; i++) {
      const d = length * i / 4;
      const px = x(d);
      parts.push(`<text class="pc-tick" x="${px}" y="${top + h + 16}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${number(d)}${i === 4 ? ' m' : ''}</text>`);
    }
    parts.push(`<line class="pc-axis" x1="${left}" y1="${top + h}" x2="${left + w}" y2="${top + h}"/>`);
    // elevation path
    const path = samples.map((sample, i) => `${i ? 'L' : 'M'}${x(sample.d).toFixed(1)} ${y(sample.z).toFixed(1)}`).join(' ');
    parts.push(`<path class="pc-line" d="${path}"/>`);
    parts.push(`<g class="pc-hover" hidden><line class="pc-hover-line" y1="${top}" y2="${top + h}"/><circle class="pc-hover-dot" r="4"/></g>`);
    parts.push(`<g class="pc-marker" hidden><line class="pc-marker-line" y1="${top}" y2="${top + h}"/><circle class="pc-marker-dot" r="4.5"/></g>`);
    this.svg.innerHTML = parts.join('');
    this.markerGroup = this.svg.querySelector('.pc-marker');
    this.hoverGroup = this.svg.querySelector('.pc-hover');
    this.drawHover();
  }

  drawHover() {
    if (!this.profile || !this.markerGroup) return;
    const s = this.scales();
    const place = (group, distance) => {
      if (distance === null || distance === undefined || !Number.isFinite(distance)) {
        group.setAttribute('hidden', '');
        return null;
      }
      const sample = this.nearest(Math.min(s.length, Math.max(0, distance)));
      const px = s.x(sample.d), py = s.y(sample.z);
      group.removeAttribute('hidden');
      const line = group.querySelector('line'), dot = group.querySelector('circle');
      line.setAttribute('x1', px); line.setAttribute('x2', px);
      dot.setAttribute('cx', px); dot.setAttribute('cy', py);
      return {sample, px, py};
    };
    place(this.markerGroup, this.marker);
    const hover = place(this.hoverGroup, this.hoverD);
    if (!hover) { this.tooltip.hidden = true; return; }
    const {sample, px} = hover;
    const flags = [sample.blocked ? 'Va chạm' : '', sample.unknown ? 'Vùng chưa quét' : '',
      sample.outside_corridor ? 'Ngoài hành lang' : ''].filter(Boolean);
    this.tooltip.innerHTML = `<strong>${number(sample.d)} m</strong> · Z ${sample.z.toFixed(2)} m` +
      `<span>X ${sample.x.toFixed(2)} · Y ${sample.y.toFixed(2)}</span>` +
      (flags.length ? `<span class="pc-tip-flags">${flags.join(' · ')}</span>` : '<span>An toàn</span>');
    this.tooltip.hidden = false;
    const ratio = this.svg.clientWidth / this.width || 1;
    const left = px * ratio;
    this.tooltip.style.left = `${Math.min(Math.max(left, 70), this.svg.clientWidth - 70)}px`;
  }

  onMove(event) {
    this.hoverD = this.distanceAt(event);
    this.drawHover();
  }
}
