const encoder = new TextEncoder();
const WINDOW = 5000;
const MAX_LOG = 40;

export class NetworkMetrics {
  constructor(clock = () => performance.now()) {
    this.clock = clock;
    this.totals = { sent: 0, received: 0, sentBytes: 0, receivedBytes: 0 };
    this.samples = [];
    this.events = [];
    this.latencies = [];
    this.ping = null;
    this.http = 'Chưa kiểm tra';
    this.ws = 'idle';
  }
  log(protocol, label, direction = '', bytes = 0) {
    this.events.unshift({ protocol, label, direction, bytes, time: new Date().toLocaleTimeString('vi-VN') });
    if (this.events.length > MAX_LOG) this.events.pop();
  }
  prune(now = this.clock()) {
    while (this.samples.length && this.samples[0].at <= now - WINDOW) this.samples.shift();
  }
  record(protocol, direction, label, payload) {
    const bytes = encoder.encode(payload).length;
    const now = this.clock();
    this.totals[direction]++;
    this.totals[direction + 'Bytes'] += bytes;
    this.prune(now);
    this.samples.push({ at: now, direction, bytes });
    this.log(protocol, label, direction, bytes);
  }
  rates() {
    this.prune();
    const bytes = { sent: 0, received: 0 };
    for (const sample of this.samples) bytes[sample.direction] += sample.bytes;
    return { sent: bytes.sent / 5 / 1024, received: bytes.received / 5 / 1024 };
  }
  setStatus(status) {
    if (this.ws === status) return;
    this.ws = status;
    if (status !== 'online') this.ping = null;
    this.log('WS', status);
  }
  latency(ms) {
    this.ping = Math.round(ms);
    this.latencies.push(this.ping);
    if (this.latencies.length > 30) this.latencies.shift();
  }
}

export const metrics = new NetworkMetrics();

export async function monitoredFetch(url, options = {}, meter = metrics) {
  const method = options.method ?? 'GET';
  const path = new URL(url).pathname.replace(/\/api\/rooms\/[^/]+\/join$/, '/api/rooms/:code/join');
  const start = meter.clock();
  meter.record('HTTP', 'sent', `${method} ${path}`, options.body ?? '');
  try {
    const response = await fetch(url, options);
    const text = await response.text();
    meter.record('HTTP', 'received', `${response.status} ${path}`, text);
    meter.http = `${response.status} · ${Math.round(meter.clock() - start)} ms`;
    let data;
    try { data = JSON.parse(text); } catch { data = {}; }
    return { response, data };
  } catch (error) {
    meter.http = 'Lỗi kết nối';
    meter.log('HTTP', 'Lỗi kết nối');
    throw error;
  }
}

const wsLabels = { idle: 'Chưa kết nối', connecting: 'Đang kết nối', online: 'Đã kết nối', reconnecting: 'Đang kết nối lại', offline: 'Mất mạng', expired: 'Hết phiên', displaced: 'Phiên bị thay thế', kicked: 'Đã rời phòng' };

export function mountNetworkMonitor(panel, { health, room, voice }) {
  const get = id => panel.querySelector('#' + id);
  const put = (id, value) => { get(id).textContent = value; };
  const rate = value => `${value.toFixed(2)} KiB/s`;
  let checking = false;
  async function check() {
    if (checking) return;
    checking = true;
    get('net-check').disabled = true;
    try { await health(); } catch { /* Recorded by monitoredFetch. */ }
    finally { checking = false; get('net-check').disabled = false; render(); }
  }
  function render() {
    put('net-summary', metrics.ping == null ? 'Mạng' : `${metrics.ping} ms`);
    if (!panel.open) return;
    put('net-ping', metrics.ping == null ? '—' : `${metrics.ping} ms`);
    put('net-http', metrics.http);
    put('net-ws', wsLabels[metrics.ws] ?? metrics.ws);
    put('net-rtc', voice());
    put('net-room', room());
    const rates = metrics.rates();
    put('net-tx', rate(rates.sent)); put('net-rx', rate(rates.received));
    put('net-sent', metrics.totals.sent); put('net-received', metrics.totals.received);
    const graph = get('net-graph');
    const values = metrics.latencies;
    const max = Math.max(100, ...values);
    put('net-scale', values.length ? `0–${max} ms · ${values.length} mẫu` : 'Chưa có mẫu RTT');
    graph.setAttribute('aria-label',values.length?`RTT (ms): ${values.join(', ')}`:'Chưa có mẫu RTT');
    graph.replaceChildren(...values.map(value => {
      const bar = document.createElement('i');
      bar.style.height = `${Math.max(3, value / max * 100)}%`;
      bar.title = `${value} ms`;
      return bar;
    }));
    const entries = metrics.events.slice(0, 20).map(event => {
      const row = document.createElement('li');
      const time = document.createElement('time'); time.textContent = event.time;
      const label = document.createElement('span'); label.textContent = `${event.protocol} ${event.direction === 'sent' ? '↑' : event.direction === 'received' ? '↓' : '·'} ${event.label}`;
      const size = document.createElement('small'); size.textContent = event.direction ? `${event.bytes} B` : '';
      row.append(time, label, size); return row;
    });
    get('net-events').replaceChildren(...entries);
  }
  panel.addEventListener('toggle', () => { if (panel.open) { render(); check(); } });
  get('net-check').addEventListener('click', check);
  setInterval(render, 1000);
  render();
}
