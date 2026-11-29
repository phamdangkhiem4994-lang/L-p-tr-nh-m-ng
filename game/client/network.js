import {backendOrigin,websocketURL} from './endpoints.js';
import {metrics,monitoredFetch} from './network-monitor.js?v=reconnect1';
const apiOrigin=()=>backendOrigin(location.href,document.querySelector('meta[name=game-api-origin]')?.content);
const KEY = 'truyen-net.session.v1';
export function readSession() {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY));
    return value && ['roomCode', 'playerId', 'token'].every(k => typeof value[k] === 'string' && value[k]) ? value : null;
  } catch { return null; }
}
export function saveSession(value) {
  try { value ? sessionStorage.setItem(KEY, JSON.stringify(value)) : sessionStorage.removeItem(KEY); } catch { /* Private mode can disable storage. */ }
}
export async function enterRoom(name, code) {
  const {response,data} = await monitoredFetch(new URL(code ? `/api/rooms/${encodeURIComponent(code)}/join` : '/api/rooms',apiOrigin()), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name })
  });
  if (!response.ok || data.error) throw new Error(data.error || 'Không thể vào phòng. Hãy thử lại.');
  if (!data.roomCode || !data.playerId || !data.token) throw new Error('Phản hồi phòng không hợp lệ.');
  return { roomCode: data.roomCode, playerId: data.playerId, token: data.token };
}
export function checkHealth() {
  return monitoredFetch(new URL('/api/health',apiOrigin()),{cache:'no-store',signal:AbortSignal.timeout(15000)});
}
export class Connection {
  constructor(session, onMessage, onStatus, {
    url = websocketURL(apiOrigin()),
    events = window,
    isOnline = () => navigator.onLine,
    createSocket = address => new WebSocket(address)
  } = {}) {
    Object.assign(this, { session, onMessage, onStatus, url, events, isOnline, createSocket,
      stopped: false, attempt: 0, socket: null, state: 'idle' });
    this.handleOffline = () => this.disconnect(this.socket);
    this.handleOnline = () => {
      if (this.stopped || this.socket) return;
      clearTimeout(this.timer);
      this.timer = null;
      this.connect();
    };
    events.addEventListener('offline', this.handleOffline);
    events.addEventListener('online', this.handleOnline);
    this.connect();
  }
  status(value) {
    if (this.state === value) return;
    this.state = value;
    metrics.setStatus(value);
    this.onStatus(value);
  }
  current(socket) {
    return !this.stopped && socket === this.socket;
  }
  startPing(socket) {
    if (this.pingTimer) return;
    const ping = () => {
      if (!this.current(socket) || this.pingPending) return;
      const id = ++this.pingSequence;
      this.pingPending = { id, at: performance.now() };
      this.pongTimer = setTimeout(() => {
        if (!this.current(socket)) return;
        metrics.log('WS', 'Heartbeat timeout');
        this.disconnect(socket);
      }, 12000);
      try { this.send({ type: 'network.ping', id }); }
      catch { this.disconnect(socket); }
    };
    this.pingSequence = 0;
    this.pingTimer = setInterval(ping, 5000);
    ping();
  }
  stopPing() {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.pingTimer = null;
    this.pongTimer = null;
    this.pingPending = null;
  }
  connect() {
    if (this.stopped || this.socket) return;
    if (!this.isOnline()) {
      this.status('offline');
      return;
    }
    this.status(this.attempt || this.state === 'offline' ? 'reconnecting' : 'connecting');
    this.supportsPing = false;
    let socket;
    try { socket = this.createSocket(this.url); }
    catch { this.scheduleRetry(); return; }
    this.socket = socket;
    this.watchdog = setTimeout(() => {
      if (!this.current(socket)) return;
      metrics.log('WS', 'Session attach timeout');
      this.disconnect(socket);
    }, 12000);
    socket.onopen = () => {
      if (!this.current(socket)) return;
      try { this.send({ type: 'session.attach', ...this.session }); }
      catch { this.disconnect(socket); }
    };
    socket.onmessage = event => {
      if (!this.current(socket)) return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (!message || typeof message.type !== 'string') return;
      metrics.record('WS', 'received', message.type, event.data);
      if (message.type === 'session.ready') this.supportsPing = message.networkPing === true;
      if (message.type === 'network.pong') {
        if (this.pingPending?.id === message.id) {
          clearTimeout(this.pongTimer);
          metrics.latency(performance.now() - this.pingPending.at);
          this.pingPending = null;
        }
        return;
      }
      if (message.type === 'room.snapshot') {
        clearTimeout(this.watchdog);
        this.attempt = 0;
        this.status('online');
        if (this.supportsPing) this.startPing(socket);
      }
      this.onMessage(message);
    };
    // WebSocket errors are followed by close, which supplies the close code.
    socket.onclose = event => {
      if (!this.current(socket)) return;
      if ([4001, 4002, 4003].includes(event.code)) {
        this.close();
        this.status(event.code === 4003 ? 'kicked' : event.code === 4002 ? 'displaced' : 'expired');
        return;
      }
      this.disconnect(socket);
    };
  }
  releaseSocket() {
    clearTimeout(this.watchdog);
    this.stopPing();
    const socket = this.socket;
    this.socket = null;
    // Detach before closing so a late callback cannot affect a newer connection.
    if (socket && socket.readyState < 2) {
      try { socket.close(); } catch { /* The transport may already be closing. */ }
    }
  }
  disconnect(socket) {
    if (!this.current(socket)) return;
    this.releaseSocket();
    clearTimeout(this.timer);
    this.timer = null;
    this.scheduleRetry();
  }
  scheduleRetry() {
    if (this.stopped) return;
    if (!this.isOnline()) {
      this.status('offline');
      return;
    }
    this.status('reconnecting');
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, Math.min(1000 * 2 ** this.attempt++, 8000));
  }
  send(message) {
    if (this.socket?.readyState !== 1) throw new Error('Đang kết nối lại. Nét vẽ của bạn vẫn được giữ.');
    const payload = JSON.stringify(message);
    this.socket.send(payload);
    metrics.record('WS', 'sent', message.type, payload);
  }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = null;
    this.releaseSocket();
    this.events.removeEventListener('offline', this.handleOffline);
    this.events.removeEventListener('online', this.handleOnline);
    metrics.setStatus('idle');
  }
}
