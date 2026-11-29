import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { createGameServer } from '../server/http.js';

const strokes=[{color:'#663399',size:5,points:[{x:0.1,y:0.2},{x:0.6,y:0.7}]}];
async function launch(t,options={}) {
  const app=createGameServer(options);await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  t.after(()=>app.close());return {app,url:`http://127.0.0.1:${app.server.address().port}`};
}
async function post(url,path,body) {
  const res=await fetch(url+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const data=await res.json();return {status:res.status,data};
}
async function connect(url,session,options) {
  const ws=new WebSocket(url.replace('http','ws')+'/ws',options);
  const messages=[];const waiters=new Set();
  ws.on('message',raw=>{const m=JSON.parse(raw);messages.push(m);for(const w of [...waiters])w(m);});
  await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});
  const wait=(predicate)=>new Promise((resolve,reject)=>{
    const found=messages.find(predicate);if(found)return resolve(found);
    const timer=setTimeout(()=>{waiters.delete(onMessage);reject(new Error('Timed out waiting for message'));},3000);
    function onMessage(m){if(predicate(m)){clearTimeout(timer);waiters.delete(onMessage);resolve(m);}}
    waiters.add(onMessage);
  });
  ws.send(JSON.stringify({type:'session.attach',...session}));
  return {ws,messages,wait,send:m=>ws.send(JSON.stringify(m)),snapshot:predicate=>wait(m=>m.type==='room.snapshot'&&predicate(m.snapshot)).then(m=>m.snapshot)};
}
test('authenticated network ping echoes only to the requester without changing room state',async t=>{
 const {url}=await launch(t);
 const a=(await post(url,'/api/rooms',{name:'A'})).data;
 const b=(await post(url,`/api/rooms/${a.roomCode}/join`,{name:'B'})).data;
 const peers=await Promise.all([a,b].map(session=>connect(url,session)));
 t.after(()=>peers.forEach(peer=>peer.ws.terminate()));
 const [alice,bob]=peers;
 await Promise.all(peers.map(peer=>peer.snapshot(s=>s.players.length===2&&s.players.every(p=>p.online))));
 assert.equal((await alice.wait(m=>m.type==='session.ready')).networkPing,true);
 const snapshots=alice.messages.filter(m=>m.type==='room.snapshot').length;
 alice.send({type:'network.ping',id:'bad'});
 alice.send({type:'network.ping',id:7});
 assert.deepEqual(await alice.wait(m=>m.type==='network.pong'),{type:'network.pong',id:7});
 assert.equal(alice.messages.filter(m=>m.type==='room.snapshot').length,snapshots);
 assert.equal(bob.messages.some(m=>m.type==='network.pong'),false);
});

test('three real clients play simultaneous chains and share a private step-by-step reveal',async t=>{
 const {url}=await launch(t);
 const a=(await post(url,'/api/rooms',{name:'A'})).data;
 const sessions=[a];for(const name of ['B','C'])sessions.push((await post(url,`/api/rooms/${a.roomCode}/join`,{name})).data);
 const peers=[];for(const session of sessions)peers.push(await connect(url,session));
 t.after(()=>peers.forEach(p=>p.ws.terminate()));
 await peers[0].snapshot(s=>s.players.length===3&&s.players.every(p=>p.online));
 peers[0].send({type:'game.start'});
 for(let round=0;round<3;round++) {
  const snapshots=await Promise.all(peers.map(p=>p.snapshot(s=>s.turnIndex===round&&s.task)));
  if(round===1){assert.equal(snapshots[1].task.text,'private-0');assert.equal(JSON.stringify(snapshots[2]).includes('private-0'),false);}
  for(let i=0;i<3;i++) {
   const s=snapshots[i];peers[i].send({type:'answer.submit',gameId:s.gameId,turnId:s.turnId,
    kind:round%2?'drawing':'text',...(round%2?{strokes}:{text:round===0?`private-${i}`:`guess-${i}`})});
  }
 }
 const reveal=await peers[0].snapshot(s=>s.phase==='reveal');assert.deepEqual(reveal.result.chains,[]);
 peers[1].send({type:'reveal.next',gameId:reveal.gameId,revealCount:0});
 await peers[1].wait(m=>m.type==='request.error');
 for(let k=0;k<9;k++) {
  peers[0].send({type:'reveal.next',gameId:reveal.gameId,revealCount:k});
  const opened=await Promise.all(peers.map(p=>p.snapshot(s=>s.result?.revealCount===k+1)));
  assert.deepEqual(opened[0].result,opened[1].result);assert.deepEqual(opened[1].result,opened[2].result);
  assert.equal(opened[0].result.chains.reduce((n,c)=>n+c.steps.length,0),k+1);
 }
 peers[0].send({type:'game.restart'});
 const restarted=await peers[1].snapshot(s=>s.phase==='writing'&&s.gameId!==reveal.gameId);
 const resumed=await connect(url,sessions[1]);peers.push(resumed);
 const state=await resumed.snapshot(s=>s.gameId===restarted.gameId);
 assert.equal(state.deadline,restarted.deadline);assert.equal(state.task.kind,'prompt');
});

test('HTTP rejects unsafe inputs, protects server files and WebSocket auth',async t=>{
  const {url}=await launch(t);
  assert.equal((await post(url,'/api/rooms',{name:''})).status,400);
  assert.equal((await post(url,'/api/rooms/ABCDEF/join',{name:'A'})).status,400);
  assert.equal((await fetch(url+'/server/words.js')).status,404);
  assert.equal((await fetch(url+'/client/../../server/game.js')).status,404);
  const foreign=await fetch(url+'/api/rooms',{method:'POST',headers:{'content-type':'application/json',origin:'https://attacker.invalid'},body:'{"name":"X"}'});
  assert.equal(foreign.status,403);
  const bad=await connect(url,{roomCode:'MISSING',playerId:'x',token:'x'});t.after(()=>bad.ws.terminate());
  const error=await bad.wait(m=>m.type==='request.error');assert.match(error.error,/phiên/i);
  assert.equal(bad.messages.some(m=>m.type==='room.snapshot'),false);
});
test('lobby host kicks online and offline peers, revokes sessions and shares round settings',async t=>{
 const {url}=await launch(t);const a=(await post(url,'/api/rooms',{name:'Host'})).data;
 const users=[a];for(const name of ['B','C','D','E'])users.push((await post(url,`/api/rooms/${a.roomCode}/join`,{name})).data);
 const peers=[];for(const u of users)peers.push(await connect(url,u));
 t.after(()=>peers.forEach(p=>p.ws.terminate()));
 await peers[0].snapshot(s=>s.players.length===5&&s.players.every(p=>p.online));
 peers[1].send({type:'room.kick',playerId:users[2].playerId});
 await peers[1].wait(m=>m.type==='request.error');
 const closed=new Promise(resolve=>peers[4].ws.once('close',code=>resolve(code)));
 peers[0].send({type:'room.kick',playerId:users[4].playerId});assert.equal(await closed,4003);
 await peers[1].snapshot(s=>s.players.length===4&&!s.players.some(p=>p.id===users[4].playerId));
 peers[3].ws.terminate();await peers[0].snapshot(s=>s.players.some(p=>p.id===users[3].playerId&&!p.online));
 peers[0].send({type:'room.kick',playerId:users[3].playerId});await peers[0].snapshot(s=>s.players.length===3);
 const removed=await connect(url,users[4]);peers.push(removed);await removed.wait(m=>m.type==='request.error');
 assert.equal(removed.messages.some(m=>m.type==='room.snapshot'),false);
 peers[0].send({type:'room.settings',turns:8});
 await Promise.all(peers.slice(0,3).map(p=>p.snapshot(s=>s.settings.turns===8)));
 peers[0].send({type:'game.start'});const s=await peers[2].snapshot(s=>s.phase==='writing');assert.equal(s.totalTurns,8);
});

test('GitHub Pages origin supports CORS preflight, room entry and WSS authentication; other origins are rejected',async t=>{
 const origin='https://phamdangkhiem4994-lang.github.io';
 const {url}=await launch(t,{allowedOrigins:[origin]});
 const preflight=await fetch(url+'/api/rooms',{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST','access-control-request-headers':'content-type'}});
 assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
 const created=await fetch(url+'/api/rooms',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({name:'Pages player'})});
 assert.equal(created.status,201);assert.equal(created.headers.get('access-control-allow-origin'),origin);
 const session=await created.json(),peer=await connect(url,session,{origin});t.after(()=>peer.ws.terminate());
 assert.equal((await peer.snapshot(s=>s.players[0].online)).players[0].name,'Pages player');
 for(const bad of ['https://attacker.invalid',origin+'.attacker.invalid']){
  const res=await fetch(url+'/api/rooms',{method:'OPTIONS',headers:{origin:bad,'access-control-request-method':'POST','access-control-request-headers':'content-type'}});
  assert.equal(res.status,403);assert.equal(res.headers.get('access-control-allow-origin'),null);
 }
 const untrusted=new WebSocket(url.replace('http','ws')+'/ws',{origin:'https://attacker.invalid'});
 const status=await new Promise((resolve,reject)=>{untrusted.once('unexpected-response',(req,res)=>{res.resume();resolve(res.statusCode);});untrusted.once('error',reject);});
 assert.equal(status,403);untrusted.terminate();
});


test('room chat keeps bounded history and voice signals stay within joined room members',async t=>{
  const {url}=await launch(t);
  const a=(await post(url,'/api/rooms',{name:'Alice'})).data;
  const b=(await post(url,`/api/rooms/${a.roomCode}/join`,{name:'Bob'})).data;
  const outsider=(await post(url,'/api/rooms',{name:'Outside'})).data;
  const peers=await Promise.all([a,b,outsider].map(user=>connect(url,user)));
  t.after(()=>peers.forEach(peer=>peer.ws.terminate()));
  const [alice,bob,other]=peers;
  await alice.snapshot(s=>s.players.length===2&&s.players.every(p=>p.online));
  await bob.snapshot(s=>s.players.length===2&&s.players.every(p=>p.online));
  await other.snapshot(s=>s.players[0].online);
  alice.send({type:'chat.send',text:'  hello <script>  ',name:'Fake'});
  const chat=await bob.wait(m=>m.type==='chat.message');
  assert.equal(chat.entry.text,'hello <script>');assert.equal(chat.entry.name,'Alice');assert.equal(chat.entry.playerId,a.playerId);
  alice.send({type:'chat.send',text:'x'.repeat(501)});
  await alice.wait(m=>m.type==='communication.error');
  assert.equal(alice.messages.some(m=>m.type==='request.error'),false);
  assert.equal(other.messages.some(m=>m.type==='chat.message'),false);
  alice.send({type:'voice.join'});bob.send({type:'voice.join'});other.send({type:'voice.join'});
  const roster=await alice.wait(m=>m.type==='voice.roster'&&m.members.length===2);
  await bob.wait(m=>m.type==='voice.roster'&&m.members.length===2);
  const foreign=await other.wait(m=>m.type==='voice.roster'&&m.members.length===1);
  const aid=roster.members.find(m=>m.playerId===a.playerId).id,bid=roster.members.find(m=>m.playerId===b.playerId).id;
  alice.send({type:'voice.signal',to:foreign.members[0].id,signal:{type:'offer',sdp:'private'}});
  alice.send({type:'voice.signal',to:bid,signal:{type:'offer',sdp:'example-offer'}});
  const signal=await bob.wait(m=>m.type==='voice.signal');
  assert.deepEqual(signal,{type:'voice.signal',from:aid,to:bid,signal:{type:'offer',sdp:'example-offer'}});
  assert.equal(other.messages.some(m=>m.type==='voice.signal'),false);
  alice.send({type:'voice.mute',muted:true});
  await bob.wait(m=>m.type==='voice.roster'&&m.members.some(p=>p.id===aid&&p.muted));
  const resumed=await connect(url,a);peers.push(resumed);
  const history=await resumed.wait(m=>m.type==='chat.history');
  assert.deepEqual(history.entries,[chat.entry]);
  await bob.wait(m=>m.type==='voice.roster'&&m.members.length===1&&m.members[0].id===bid);
  resumed.send({type:'voice.join'});
  const next=await resumed.wait(m=>m.type==='voice.roster'&&m.members.length===2);
  assert.notEqual(next.members.find(p=>p.playerId===a.playerId).id,aid);
  resumed.send({type:'voice.leave'});
  await resumed.wait(m=>m.type==='voice.roster'&&m.members.length===1&&m.members[0].id===bid);
  bob.ws.terminate();
  await resumed.wait(m=>m.type==='voice.roster'&&m.members.length===0);
});

test('reconnect preserves identity, accepted answers and current authoritative turn',async t=>{
  const {url}=await launch(t);
  const a=(await post(url,'/api/rooms',{name:'A'})).data;
  const sessions=[a];
  for(const name of ['B','C'])sessions.push((await post(url,`/api/rooms/${a.roomCode}/join`,{name})).data);
  const peers=await Promise.all(sessions.map(session=>connect(url,session)));
  t.after(()=>peers.forEach(peer=>peer.ws.terminate()));
  await peers[0].snapshot(s=>s.players.length===3&&s.players.every(p=>p.online));
  peers[0].send({type:'game.start'});
  const initial=await Promise.all(peers.map(peer=>peer.snapshot(s=>s.phase==='writing')));
  peers[0].ws.terminate();
  await peers[1].snapshot(s=>s.players.some(p=>p.id===a.playerId&&!p.online));
  const resumed=await connect(url,a);peers.push(resumed);
  const state=await resumed.snapshot(s=>s.phase==='writing');
  assert.equal((await resumed.wait(m=>m.type==='session.ready')).playerId,a.playerId);
  assert.equal(state.gameId,initial[0].gameId);
  assert.equal(state.turnId,initial[0].turnId);
  assert.equal(state.deadline,initial[0].deadline);
  assert.equal(state.submitted,false);
  const answer={type:'answer.submit',gameId:state.gameId,turnId:state.turnId,kind:'text',text:'Reconnect answer'};
  resumed.send(answer);
  await resumed.snapshot(s=>s.submitted);
  resumed.ws.terminate();
  const again=await connect(url,a);peers.push(again);
  assert.equal((await again.snapshot(s=>s.phase==='writing')).submitted,true);
  again.send(answer);
  await again.wait(m=>m.type==='request.error');
  for(let i=1;i<=2;i++)peers[i].send({...answer,text:`Answer ${i}`});
  const next=await again.snapshot(s=>s.phase==='drawing');
  assert.notEqual(next.turnId,state.turnId);
  assert.equal(next.submitted,false);
  again.ws.terminate();
  const current=await connect(url,a);peers.push(current);
  assert.equal((await current.snapshot(s=>s.phase==='drawing')).turnId,next.turnId);
});
