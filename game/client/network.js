import {backendOrigin,websocketURL} from './endpoints.js';
import {metrics,monitoredFetch} from './network-monitor.js';
const apiOrigin=backendOrigin(location.href,document.querySelector('meta[name=game-api-origin]')?.content);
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
  const {response,data} = await monitoredFetch(new URL(code ? `/api/rooms/${encodeURIComponent(code)}/join` : '/api/rooms',apiOrigin), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name })
  });
  if (!response.ok || data.error) throw new Error(data.error || 'Không thể vào phòng. Hãy thử lại.');
  if (!data.roomCode || !data.playerId || !data.token) throw new Error('Phản hồi phòng không hợp lệ.');
  return { roomCode: data.roomCode, playerId: data.playerId, token: data.token };
}
export function checkHealth() {
  return monitoredFetch(new URL('/api/health',apiOrigin),{cache:'no-store',signal:AbortSignal.timeout(15000)});
}
export class Connection {
  constructor(session, onMessage, onStatus) {
    Object.assign(this, { session, onMessage, onStatus, stopped: false, attempt: 0, socket: null });
    this.connect();
  }
  status(value) {
    metrics.setStatus(value);
    this.onStatus(value);
  }
  startPing() {
    if(this.pingTimer)return;
    const ping=()=>{
      if(this.socket?.readyState!==WebSocket.OPEN)return;
      if(this.pingPending)metrics.ping=null;
      const id=++this.pingSequence;
      this.pingPending={id,at:performance.now()};
      this.send({type:'network.ping',id});
    };
    this.pingSequence=0;
    ping();
    this.pingTimer=setInterval(ping,5000);
  }
  stopPing() {
    clearInterval(this.pingTimer);this.pingTimer=null;this.pingPending=null;
  }
  connect() {
    if (this.stopped) return;
    this.status(this.attempt ? 'reconnecting' : 'connecting');
    this.supportsPing=false;
    const socket = new WebSocket(websocketURL(apiOrigin));
    this.socket = socket;
    socket.onopen = () => {
      if (this.stopped) return;
      this.send({ type: 'session.attach', ...this.session });
      this.watchdog = setTimeout(() => socket.close(), 12000);
    };
    socket.onmessage = event => {
      if (this.stopped || socket !== this.socket) return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      metrics.record('WS','received',message.type,event.data);
      if(message.type==='session.ready')this.supportsPing=message.networkPing===true;
      if(message.type==='network.pong') {
        if(this.pingPending?.id===message.id) {
          metrics.latency(performance.now()-this.pingPending.at);
          this.pingPending=null;
        }
        return;
      }
      if (message.type === 'room.snapshot') {
        clearTimeout(this.watchdog);
        this.attempt = 0;
        this.status('online');
        if(this.supportsPing)this.startPing();
      }
      this.onMessage(message);
    };
    socket.onerror = () => socket.close();
    socket.onclose = event => {
      clearTimeout(this.watchdog);
      if (this.stopped) return;
      this.stopPing();
      if (event.code === 4001 || event.code === 4002 || event.code === 4003) {
        this.stopped = true;
        this.status(event.code === 4003 ? 'kicked' : event.code === 4002 ? 'displaced' : 'expired');
        return;
      }
      this.status('reconnecting');
      this.timer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.attempt++, 8000));
    };
  }
  send(message) {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('Đang kết nối lại. Nét vẽ của bạn vẫn được giữ.');
    const payload=JSON.stringify(message);
    this.socket.send(payload);
    metrics.record('WS','sent',message.type,payload);
  }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.watchdog);
    this.stopPing();
    metrics.setStatus('idle');
    this.socket?.close();
  }
}
