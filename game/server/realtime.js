import { WebSocketServer, WebSocket } from 'ws';
import { GameError } from './game.js';
import { randomUUID } from 'node:crypto';

export function attachRealtime(server,store,{sameOrigin}) {
  const wss=new WebSocketServer({noServer:true,maxPayload:1024*1024});
  const sessions=new Map();
  const key=(code,id)=>`${code}:${id}`;
  function send(ws,message) {
    if (ws.readyState!==WebSocket.OPEN)return;
    if (ws.bufferedAmount>2*1024*1024) {ws.terminate();return;}
    ws.send(JSON.stringify(message));
  }
  function roomSockets(code) {
    return [...sessions.values()].filter(ws=>ws.identity?.roomCode===code && ws.readyState===WebSocket.OPEN);
  }
  function roomSend(code,message) {
    for(const ws of roomSockets(code)) send(ws,message);
  }
  function voiceRoster(code) {
    roomSend(code,{type:'voice.roster',members:roomSockets(code).filter(ws=>ws.voice).map(ws=>ws.voice)});
  }
  function communicate(ws,message) {
    const {roomCode:code,playerId}=ws.identity;
    const room=store.room(code), player=room.players.find(p=>p.id===playerId&&p.online);
    if(!player)throw new GameError('Bạn chưa kết nối với phòng.');
    if(message.type==='chat.send') {
      if(typeof message.text!=='string'||!message.text.trim()||message.text.length>500)throw new GameError('Tin nhắn cần từ 1 đến 500 ký tự.');
      const text=message.text.trim();
      const now=Date.now();
      if(!ws.chatBucket||now-ws.chatBucket.start>=10000)ws.chatBucket={start:now,count:0};
      if(++ws.chatBucket.count>10)throw new GameError('Bạn gửi tin nhắn quá nhanh.');
      const entry={id:randomUUID(),playerId,name:player.name,text,at:now};
      room.chat??=[];
      room.chat.push(entry);if(room.chat.length>50)room.chat.shift();
      roomSend(code,{type:'chat.message',entry});return;
    }
    if(message.type==='voice.join') {
      if(!ws.voice)ws.voice={id:randomUUID(),playerId,name:player.name,muted:false};
      voiceRoster(code);return;
    }
    if(message.type==='voice.leave') {ws.voice=null;voiceRoster(code);return;}
    if(!ws.voice)throw new GameError('Hãy tham gia voice trước.');
    if(message.type==='voice.mute') {
      if(typeof message.muted!=='boolean')throw new GameError('Trạng thái mic không hợp lệ.');
      ws.voice.muted=message.muted;voiceRoster(code);return;
    }
    if(message.type==='voice.signal') {
      const target=roomSockets(code).find(peer=>peer!==ws&&peer.voice?.id===message.to);
      if(!target)return;
      const signal=message.signal;
      if(!signal||typeof signal!=='object'||Array.isArray(signal))throw new GameError('Tín hiệu voice không hợp lệ.');
      let data;
      if(['offer','answer'].includes(signal.type)&&typeof signal.sdp==='string'&&signal.sdp.length<=60000) {
        data={type:signal.type,sdp:signal.sdp};
      } else if(signal.type==='candidate'&&signal.candidate&&typeof signal.candidate.candidate==='string'&&signal.candidate.candidate.length<=4096) {
        const {candidate,sdpMid,sdpMLineIndex,usernameFragment}=signal.candidate;
        if((sdpMid!=null&&(typeof sdpMid!=='string'||sdpMid.length>256))||(sdpMLineIndex!=null&&(!Number.isInteger(sdpMLineIndex)||sdpMLineIndex<0||sdpMLineIndex>100))||(usernameFragment!=null&&(typeof usernameFragment!=='string'||usernameFragment.length>256)))throw new GameError('ICE không hợp lệ.');
        data={type:'candidate',candidate:{candidate,sdpMid,sdpMLineIndex,usernameFragment}};
      } else throw new GameError('Tín hiệu voice không hợp lệ.');
      send(target,{type:'voice.signal',from:ws.voice.id,to:target.voice.id,signal:data});return;
    }
    throw new GameError('Lệnh giao tiếp không hợp lệ.');
  }
  function broadcast(code) {
    for (const ws of wss.clients) if(ws.identity?.roomCode===code) {
      try {send(ws,{type:'room.snapshot',snapshot:store.snapshot(code,ws.identity.playerId)});}
      catch {send(ws,{type:'request.error',error:'Phòng hoặc phiên đã hết hạn.'});ws.close(4001);}
    }
    voiceRoster(code);
  }
  server.on('upgrade',(request,socket,head)=>{
    if(request.url!=='/ws' || !sameOrigin(request)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;
    }
    wss.handleUpgrade(request,socket,head,ws=>wss.emit('connection',ws,request));
  });
  wss.on('connection',ws=>{
    ws.alive=true;ws.bucket={start:Date.now(),count:0};
    const authTimeout=setTimeout(()=>ws.close(4001,'Authentication required'),5000);
    ws.on('pong',()=>{ws.alive=true;});
    ws.on('error',()=>{});
    ws.on('message',raw=>{
      let code=ws.identity?.roomCode, communication=false;
      try {
        const now=Date.now();
        if(!ws.totalBucket||now-ws.totalBucket.start>=10000)ws.totalBucket={start:now,count:0};
        if(++ws.totalBucket.count>450) {ws.close(4008,'Too many requests');return;}
        let message;
        try {message=JSON.parse(raw.toString());} catch {throw new GameError('Dữ liệu JSON không hợp lệ.');}
        if(!message || typeof message!=='object' || Array.isArray(message))throw new GameError('Lệnh không hợp lệ.');
        communication=Boolean(ws.identity&&typeof message.type==='string'&&(message.type.startsWith('chat.')||message.type.startsWith('voice.')));
        const bucketName=communication?'communicationBucket':'bucket';
        if(!ws[bucketName]||now-ws[bucketName].start>=10000)ws[bucketName]={start:now,count:0};
        if(++ws[bucketName].count>(communication?400:50)) {ws.close(4008,'Too many requests');return;}
        if(!ws.identity) {
          if(message.type!=='session.attach' || !store.authenticate(message.roomCode,message.playerId,message.token)) {
            send(ws,{type:'request.error',error:'Phiên không hợp lệ hoặc phòng đã hết hạn.'});ws.close(4001);return;
          }
          clearTimeout(authTimeout);
          code=String(message.roomCode).toUpperCase();
          ws.identity={roomCode:code,playerId:message.playerId};
          const old=sessions.get(key(code,message.playerId));
          sessions.set(key(code,message.playerId),ws);if(old)old.close(4002,'Session resumed elsewhere');
          store.setOnline(code,message.playerId,true);
          send(ws,{type:'session.ready',playerId:message.playerId,networkPing:true});
          send(ws,{type:'chat.history',entries:store.room(code).chat??[]});broadcast(code);return;
        }
        if(sessions.get(key(code,ws.identity.playerId))!==ws)throw new GameError('Phiên này đã được mở ở nơi khác.');
        if(message.type==='network.ping') {
          if(Number.isSafeInteger(message.id)&&message.id>=0)send(ws,{type:'network.pong',id:message.id});
          return;
        }
        if(communication){communicate(ws,message);return;}
        if(message.type==='session.leave') {
          store.leave(code,ws.identity.playerId);sessions.delete(key(code,ws.identity.playerId));
          ws.identity=null;ws.close(1000);broadcast(code);return;
        }
        store.command(code,ws.identity.playerId,message);
        if (message.type==='room.kick') {
          const targetKey=key(code,message.playerId), target=sessions.get(targetKey);
          sessions.delete(targetKey);
          if (target) {target.identity=null;target.close(4003,'Removed by room host');}
        }
        broadcast(code);
      } catch(error) {
        if(!(error instanceof GameError))console.error('Game request failed:',error);
        send(ws,{type:communication?'communication.error':'request.error',error:error instanceof GameError?error.message:'Server gặp lỗi, vui lòng thử lại.'});
        if(code&&!communication)broadcast(code);
      }
    });
    ws.on('close',()=>{
      clearTimeout(authTimeout);const identity=ws.identity;
      if(!identity || sessions.get(key(identity.roomCode,identity.playerId))!==ws)return;
      sessions.delete(key(identity.roomCode,identity.playerId));
      try {store.setOnline(identity.roomCode,identity.playerId,false);broadcast(identity.roomCode);} catch {}
    });
  });
  const clock=setInterval(()=>{for(const code of store.tick())broadcast(code);},250);
  const heartbeat=setInterval(()=>{
    for(const ws of wss.clients) {if(!ws.alive){ws.terminate();continue;}ws.alive=false;ws.ping();}
  },30000);
  clock.unref();heartbeat.unref();
  return {broadcast,close(){clearInterval(clock);clearInterval(heartbeat);for(const ws of wss.clients)ws.terminate();wss.close();}};
}
