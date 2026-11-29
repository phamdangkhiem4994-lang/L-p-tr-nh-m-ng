import test from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '../client/network.js';

function setup(t) {
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const sockets=[], statuses=[], messages=[];
  const events=new EventTarget();
  let online=true;
  const session={roomCode:'ABC123',playerId:'player',token:'session'};
  const connection=new Connection(session,message=>messages.push(message),status=>statuses.push(status),{
    url:'ws://localhost/ws',events,isOnline:()=>online,
    createSocket:()=>{
      const socket={readyState:0,sent:[],close(){this.readyState=3;},
        send(payload){this.sent.push(JSON.parse(payload));},
        open(){this.readyState=1;this.onopen();},
        receive(message){this.onmessage({data:JSON.stringify(message)});}};
      sockets.push(socket);
      return socket;
    }
  });
  t.after(()=>connection.close());
  const attach=(socket,ping=true)=>{
    socket.open();
    assert.deepEqual(socket.sent[0],{type:'session.attach',...session});
    socket.receive({type:'session.ready',networkPing:ping});
    socket.receive({type:'room.snapshot',snapshot:{turnId:'turn'}});
  };
  return {sockets,statuses,messages,connection,attach,network(value){
    online=value;
    events.dispatchEvent(new Event(value?'online':'offline'));
  }};
}

test('heartbeat detects a silent connection and retries even without close event',t=>{
  const {sockets,statuses,attach,messages}=setup(t);
  const first=sockets[0];attach(first);
  assert.equal(statuses.at(-1),'online');
  const ping=first.sent.at(-1);
  first.receive({type:'network.pong',id:ping.id});
  t.mock.timers.tick(5000);
  assert.equal(first.sent.at(-1).type,'network.ping');
  t.mock.timers.tick(12000);
  assert.equal(statuses.at(-1),'reconnecting');
  assert.equal(first.readyState,3);
  t.mock.timers.tick(1000);
  assert.equal(sockets.length,2);
  const second=sockets[1];attach(second);
  const count=messages.length;
  first.receive({type:'room.snapshot',snapshot:{turnId:'stale'}});
  first.onclose({code:4002});
  assert.equal(messages.length,count);
  assert.equal(statuses.at(-1),'online');
});

test('offline waits for online and cancels retries after terminal closure',t=>{
  const {sockets,statuses,network,attach}=setup(t);
  attach(sockets[0],false);
  network(false);
  assert.equal(statuses.at(-1),'offline');
  t.mock.timers.tick(30000);
  assert.equal(sockets.length,1);
  network(true);
  assert.equal(sockets.length,2);
  attach(sockets[1],false);
  sockets[1].onclose({code:4003});
  assert.equal(statuses.at(-1),'kicked');
  network(false);network(true);
  t.mock.timers.tick(30000);
  assert.equal(sockets.length,2);
});

test('handshake watchdog retries a socket that never opens',t=>{
  const {sockets,statuses,attach}=setup(t);
  t.mock.timers.tick(12000);
  assert.equal(statuses.at(-1),'reconnecting');
  t.mock.timers.tick(1000);
  assert.equal(sockets.length,2);
  sockets[0].open();
  assert.equal(sockets[0].sent.length,0);
  attach(sockets[1],false);
  t.mock.timers.tick(30000);
  assert.equal(statuses.at(-1),'online');
  assert.equal(sockets.length,2);
});
