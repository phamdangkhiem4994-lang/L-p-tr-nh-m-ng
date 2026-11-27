export class RoomCommunication {
  constructor(panel,{send,toast}) {
    this.panel=panel;this.send=send;this.toast=toast;
    this.get=id=>panel.querySelector('#'+id);
    this.online=false;this.playerId=null;this.entries=[];this.members=[];this.peers=new Map();
    this.stream=null;this.voiceId=null;this.joining=false;this.generation=0;this.unread=0;
    this.get('chat-form').addEventListener('submit',event=>{
      event.preventDefault();const input=this.get('chat-input'),text=input.value.trim();
      if(text&&this.online&&this.send({type:'chat.send',text}))input.value='';
    });
    this.get('voice-join').addEventListener('click',()=>this.join());
    this.get('voice-mute').addEventListener('click',()=>this.mute());
    this.get('voice-leave').addEventListener('click',()=>this.leave());
    panel.addEventListener('toggle',()=>{if(panel.open){this.unread=0;this.updateUnread();this.scroll();}});
  }
  show(playerId) {this.playerId=playerId;this.panel.hidden=false;this.renderChat();this.updateControls();}
  setOnline(online) {
    if(this.online===online)return;
    this.online=online;
    if(!online){this.stopVoice();this.members=[];this.renderMembers();}
    this.updateControls();
  }
  reset() {
    this.setOnline(false);this.stopVoice();this.playerId=null;this.entries=[];this.members=[];this.unread=0;
    this.get('chat-input').value='';this.panel.open=false;this.panel.hidden=true;
    this.renderChat();this.renderMembers();this.updateUnread();this.updateControls();
  }
  receive(message) {
    if(message.type==='chat.history') {
      this.entries=message.entries;this.renderChat();return true;
    }
    if(message.type==='chat.message') {
      this.entries.push(message.entry);if(this.entries.length>50)this.entries.shift();
      if(!this.panel.open&&message.entry.playerId!==this.playerId){this.unread++;this.updateUnread();}
      this.renderChat();return true;
    }
    if(message.type==='voice.roster') {this.roster(message.members);return true;}
    if(message.type==='voice.signal') {this.signal(message);return true;}
    if(message.type==='communication.error') {this.toast(message.error);return true;}
    return false;
  }
  updateUnread() {const badge=this.get('chat-unread');badge.hidden=!this.unread;badge.textContent=String(Math.min(99,this.unread));}
  scroll() {const log=this.get('chat-log');log.scrollTop=log.scrollHeight;}
  renderChat() {
    const log=this.get('chat-log');const nearEnd=log.scrollHeight-log.scrollTop-log.clientHeight<40;
    log.replaceChildren();
    if(!this.entries.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='Chưa có tin nhắn. Chào hội bạn đi!';log.append(empty);}
    for(const entry of this.entries) {
      const item=document.createElement('div');item.className='chat-entry'+(entry.playerId===this.playerId?' mine':'');
      const name=document.createElement('strong');name.textContent=entry.playerId===this.playerId?'Bạn':entry.name;
      const body=document.createElement('span');body.textContent=entry.text;item.append(name,body);log.append(item);
    }
    if(nearEnd)this.scroll();
  }
  updateControls() {
    this.get('chat-input').disabled=!this.online;this.get('chat-send').disabled=!this.online;
    this.get('voice-join').hidden=Boolean(this.stream);this.get('voice-join').disabled=!this.online||this.joining;
    this.get('voice-join').textContent=this.joining?'Đang kết nối…':'Tham gia voice';
    this.get('voice-mute').hidden=!this.voiceId;this.get('voice-leave').hidden=!this.stream;
    const muted=Boolean(this.stream&&!this.stream.getAudioTracks().some(track=>track.enabled));
    this.get('voice-mute').textContent=muted?'Bật mic':'Tắt mic';
    this.get('voice-mute').setAttribute('aria-pressed',String(muted));
    this.get('voice-badge').textContent=this.voiceId?(muted?'· Mic tắt':'· Mic bật'):'';
    this.get('voice-status').textContent=!this.online?'Đang kết nối lại…':this.joining?'Đang yêu cầu microphone…':this.voiceId?(muted?'Mic đang tắt. Bạn vẫn nghe được mọi người.':'Đã tham gia. Mic đang bật.'):'Bật mic để nói chuyện với hội bạn.';
  }
  renderMembers() {
    const list=this.get('voice-members');list.replaceChildren();
    this.get('voice-count').textContent=this.members.length+' người';
    for(const member of this.members){const item=document.createElement('span');item.className='voice-member';item.textContent=(member.muted?'🔇 ':'🎙 ')+(member.playerId===this.playerId?'Bạn':member.name);list.append(item);}
  }
  async join() {
    if(!this.online||this.stream||this.joining)return;
    if(!navigator.mediaDevices?.getUserMedia||!globalThis.RTCPeerConnection){this.toast('Voice cần trình duyệt hỗ trợ microphone trên HTTPS hoặc localhost.');return;}
    const generation=++this.generation;this.joining=true;this.updateControls();
    try {
      const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
      if(generation!==this.generation||!this.online){stream.getTracks().forEach(track=>track.stop());return;}
      this.stream=stream;this.joining=false;
      for(const track of stream.getAudioTracks())track.addEventListener('ended',()=>{if(this.stream===stream)this.leave();});
      if(!this.send({type:'voice.join'}))this.stopVoice();
      else this.joinTimer=setTimeout(()=>{if(this.stream&&!this.voiceId){this.leave();this.toast('Không thể kết nối voice với phòng.');}},8000);
    } catch(error) {
      if(generation!==this.generation)return;
      this.stopVoice();this.toast(error.name==='NotAllowedError'?'Bạn chưa cấp quyền microphone.':'Không thể mở microphone. Hãy kiểm tra thiết bị.');
    }
    this.updateControls();
  }
  mute() {
    if(!this.voiceId||!this.stream)return;
    const muted=this.stream.getAudioTracks().some(track=>track.enabled);
    for(const track of this.stream.getAudioTracks())track.enabled=!muted;
    this.send({type:'voice.mute',muted});this.updateControls();
  }
  leave() {if(this.online&&this.stream)this.send({type:'voice.leave'});this.stopVoice();this.updateControls();}
  stopVoice() {
    ++this.generation;clearTimeout(this.joinTimer);this.joining=false;this.voiceId=null;
    for(const id of this.peers.keys())this.removePeer(id);
    const stream=this.stream;this.stream=null;stream?.getTracks().forEach(track=>track.stop());
  }
  roster(members) {
    this.members=members;this.renderMembers();
    if(!this.stream)return;
    const own=members.find(member=>member.playerId===this.playerId);
    if(!own){if(this.voiceId){this.stopVoice();this.updateControls();}return;}
    if(this.voiceId!==own.id){this.voiceId=own.id;clearTimeout(this.joinTimer);}
    const wanted=new Set(members.filter(member=>member.id!==own.id).map(member=>member.id));
    for(const id of this.peers.keys())if(!wanted.has(id))this.removePeer(id);
    for(const id of wanted)if(!this.peers.has(id)) {
      try {const peer=this.createPeer(id);if(own.id<id)this.offer(peer);}
      catch {this.toast('Không thể tạo kết nối voice.');}
    }
    this.updateControls();
  }
  createPeer(id) {
    const pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});
    const audio=document.createElement('audio');audio.autoplay=true;audio.playsInline=true;this.get('voice-audio').append(audio);
    const peer={id,pc,audio,candidates:[],queue:Promise.resolve()};this.peers.set(id,peer);
    for(const track of this.stream.getAudioTracks())pc.addTrack(track,this.stream);
    pc.onicecandidate=event=>{if(event.candidate)this.relay(peer,{type:'candidate',candidate:event.candidate.toJSON()});};
    pc.ontrack=event=>{audio.srcObject=event.streams[0]??new MediaStream([event.track]);audio.play().catch(()=>this.toast('Trình duyệt chặn âm thanh. Nhấn vào trang để tiếp tục.'));};
    pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed'&&this.peers.get(id)===peer)this.toast('Một kết nối voice bị lỗi. Có thể cần mạng khác hoặc máy chủ TURN.');};
    return peer;
  }
  removePeer(id) {
    const peer=this.peers.get(id);if(!peer)return;
    this.peers.delete(id);peer.pc.onicecandidate=null;peer.pc.ontrack=null;peer.pc.onconnectionstatechange=null;peer.pc.close();peer.audio.srcObject=null;peer.audio.remove();
  }
  relay(peer,signal) {if(this.voiceId&&this.peers.get(peer.id)===peer)this.send({type:'voice.signal',to:peer.id,signal});}
  async offer(peer) {
    try {await peer.pc.setLocalDescription(await peer.pc.createOffer());this.relay(peer,peer.pc.localDescription.toJSON());}
    catch {if(this.peers.get(peer.id)===peer)this.toast('Không thể kết nối voice với một người chơi.');}
  }
  signal(message) {
    if(!this.voiceId||message.to!==this.voiceId)return;
    const peer=this.peers.get(message.from);if(!peer)return;
    peer.queue=peer.queue.then(async()=>{
      if(this.peers.get(peer.id)!==peer)return;
      const {signal}=message,pc=peer.pc;
      if(signal.type==='candidate') {
        if(pc.remoteDescription)await pc.addIceCandidate(signal.candidate);else peer.candidates.push(signal.candidate);
        return;
      }
      await pc.setRemoteDescription({type:signal.type,sdp:signal.sdp});
      for(const candidate of peer.candidates.splice(0))await pc.addIceCandidate(candidate);
      if(signal.type==='offer'){await pc.setLocalDescription(await pc.createAnswer());this.relay(peer,pc.localDescription.toJSON());}
    }).catch(()=>{if(this.peers.get(peer.id)===peer)this.toast('Không thể hoàn tất kết nối voice.');});
  }
}
