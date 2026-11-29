import { SoundEffects, transitionSounds, mountSoundControls } from './sound.js';
import { invitedRoom, mountInvite } from './invite.js';
import { Connection, enterRoom, readSession, saveSession, checkHealth } from './network.js?v=lab1';
import { mountNetworkMonitor, metrics } from './network-monitor.js?v=lab1';
import { NetworkSimulator } from './network-simulator.js?v=lab1';
import { DrawingPad, observeDrawing } from './canvas.js?v=shapes1';
import { landing, lobby, game } from './views.js?v=topics1';
import { results, mountResults } from './results.js?v=album2';
import { RoomCommunication } from './communication.js?v=chat1';
import { generateTopics, readTopicHistory, rememberTopic } from './topics.js';

const root=document.querySelector('#app');
const notice=document.querySelector('#notice');
const connectionStatus=document.querySelector('#connection');
const leaveButton=document.querySelector('#leave');
let session=readSession(),connection=null,snapshot=null,currentKey='',pad=null,cleanups=[],pending=false;
let connected=false,toastTimer=null,interruptedSubmission=false;
let soundStorage,topicStorage;try{soundStorage=localStorage;topicStorage=localStorage;}catch{}
let topicTimer=null,topicGeneration=0;
const sound=new SoundEffects({storage:soundStorage,createContext:()=>{
  const Context=window.AudioContext||window.webkitAudioContext;return Context?new Context():null;
},visible:()=>!document.hidden});
mountSoundControls(sound,document);
const communication=new RoomCommunication(document.querySelector('#communication'),{send,toast});
const simulator=new NetworkSimulator({log:label=>metrics.log('LAB',label)});
mountNetworkMonitor(document.querySelector('#network-monitor'),{
  simulator,
  setOffline:value=>{simulator.offline=value;connection?.setSimulationOffline(value);},
  health:checkHealth,
  room:()=>snapshot?`${snapshot.players.filter(player=>player.online).length}/${snapshot.players.length} online`:'Chưa vào phòng',
  voice:()=>{
    if(!communication.voiceId)return communication.joining?'Đang mở mic':'Chưa tham gia';
    const peers=[...communication.peers.values()];
    if(!peers.length)return 'Đang chờ bạn chơi';
    return `${peers.filter(peer=>peer.pc.connectionState==='connected').length}/${peers.length} kết nối P2P`;
  }
});
const drafts=new Map();
const inviteCode=invitedRoom(location.href);
function toast(message) {
  notice.textContent=message;notice.hidden=false;clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{notice.hidden=true;},6000);
}
function cleanup() {clearTimeout(topicTimer);topicTimer=null;topicGeneration++;pad?.destroy();pad=null;cleanups.forEach(fn=>fn());cleanups=[];}
function send(message) {
  try {if(!connected)throw new Error('Đang kết nối lại, vui lòng chờ.');connection.send(message);return true;}
  catch(error){toast(error.message);return false;}
}
function reset() {
  communication.reset();
  connection?.close();connection=null;session=null;snapshot=null;currentKey='';connected=false;
  pending=false;interruptedSubmission=false;drafts.clear();saveSession(null);cleanup();showLanding();
}
function showLanding() {
  root.innerHTML=landing();leaveButton.hidden=true;connectionStatus.textContent='Vẽ tiếp, vui thêm.';
  const name=root.querySelector('#name'),code=root.querySelector('#code');
  name.maxLength=24;code.maxLength=6;
  if(inviteCode){code.value=inviteCode;root.querySelector('#create').textContent='Vào phòng được mời →';name.focus();}
  const form=root.querySelector('#entry-form');
  const submit=async join=>{
    if(!name.reportValidity())return;
    const roomCode=join?code.value.trim().toUpperCase():'';
    if(join&&!/^[A-F0-9]{6}$/.test(roomCode)){toast('Nhập mã phòng gồm 6 ký tự.');code.focus();return;}
    const buttons=form.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);
    try {session=await enterRoom(name.value.trim(),roomCode);saveSession(session);connect();}
    catch(error){toast(error.message);buttons.forEach(b=>b.disabled=false);}
  };
  form.addEventListener('submit',event=>{event.preventDefault();submit(Boolean(inviteCode));});
  root.querySelector('#join').addEventListener('click',()=>submit(true));
  code.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();submit(true);}});
}
function connect() {
  leaveButton.hidden=false;
  connection?.close();
  connection=new Connection(session,message=>{
    if(communication.receive(message))return;
    if(message.type==='room.snapshot')receive(message.snapshot);
    else if(message.type==='request.error') {pending=false;interruptedSubmission=false;if(pad)pad.locked=false;updateControls();toast(message.error);}
  },status=>{
    connected=status==='online';
    if(!connected&&pending)interruptedSubmission=true;
    communication.setOnline(connected);
    const labels={online:'● Đã kết nối',connecting:'Đang kết nối…',reconnecting:'Đang kết nối lại…',offline:'Mất mạng · Đang chờ kết nối',expired:'Phiên đã hết hạn',displaced:'Phiên đang mở ở cửa sổ khác'};
    connectionStatus.textContent=labels[status]??status;
    connectionStatus.classList.toggle('online',connected);
    if(status==='expired'||status==='displaced'||status==='kicked') {
      const text=status==='kicked'?'Chủ phòng đã đưa bạn ra khỏi phòng.':status==='expired'?'Phòng hoặc phiên đã hết hạn. Hãy vào phòng lại.':'Phiên đã mở ở cửa sổ khác. Mỗi người dùng một tab riêng nhé.';
      reset();toast(text);
    } else updateControls();
  },{simulator});
}
function receive(next) {
  if(pending&&snapshot?.task&&((next.turnId===snapshot.turnId&&next.submitted)||(!interruptedSubmission&&next.turnId!==snapshot.turnId)))sound.play('submit');
  for(const effect of transitionSounds(snapshot,next))sound.play(effect);
  const key=`${next.phase}:${next.gameId}:${next.turnId}:${next.task?.kind??'waiting'}:${next.submitted}`;
  const changed=key!==currentKey;
  if(snapshot && snapshot.gameId!==next.gameId)drafts.clear();
  snapshot=next;
  communication.show(session.playerId);
  if(interruptedSubmission) {
    if(!changed&&next.task&&!next.submitted)toast('Đã kết nối lại. Bài chưa được server nhận, bạn có thể gửi lại.');
    pending=false;interruptedSubmission=false;
  }
  if(changed){pending=false;currentKey=key;}
  // Preserve the live canvas and typed answer when another player reconnects.
  if(changed||next.phase==='lobby'||next.phase==='reveal'||!next.task)render();
  updateControls();updateClock();
}
function render() {
  cleanup();
  root.innerHTML=snapshot.phase==='lobby'?lobby(snapshot,session.playerId):snapshot.phase==='reveal'?results(snapshot,session.playerId):game(snapshot,session.playerId);
  root.querySelector('#copy-code')?.addEventListener('click',async()=>{
    try {await navigator.clipboard.writeText(snapshot.roomCode);toast('Đã sao chép mã phòng.');}
    catch {toast(`Mã phòng: ${snapshot.roomCode}`);}
  });
  mountInvite(root,snapshot.roomCode,toast);
  root.querySelector('#round-count')?.addEventListener('change',event=>{
    if(!send({type:'room.settings',turns:Number(event.target.value)}))event.target.value=String(snapshot.settings.turns);
  });
  root.querySelectorAll('[data-kick]').forEach(button=>button.addEventListener('click',()=>{
    if(send({type:'room.kick',playerId:button.dataset.kick}))button.disabled=true;
  }));
  root.querySelector('#start')?.addEventListener('click',()=>send({type:'game.start'}));
  root.querySelector('#reveal-next')?.addEventListener('click',()=>send({type:'reveal.next',gameId:snapshot.gameId,revealCount:snapshot.result.revealCount}));
  root.querySelector('#back-lobby')?.addEventListener('click',()=>send({type:'room.lobby'}));
  root.querySelector('#restart')?.addEventListener('click',()=>send({type:'game.restart'}));
  if(snapshot.phase==='reveal'){cleanups.push(mountResults(root,snapshot));return;}
  const task=snapshot.task;
  if(!task)return;
  if(task.referenceDrawing)cleanups.push(observeDrawing(root.querySelector('#reference'),task.referenceDrawing.strokes));
  const drawing=root.querySelector('#drawing');
  if(drawing) {
    const key=`${snapshot.gameId}:${snapshot.turnId}`;
    if(!drafts.has(key))drafts.set(key,[]);
    pad=new DrawingPad(drawing,drafts.get(key),()=>updateControls());
    const colorPicker=root.querySelector('#custom-color');
    const sizeInput=root.querySelector('#brush-size');
    const syncTools=()=>{
      root.querySelector('#pencil').setAttribute('aria-pressed',String(!pad.erasing&&!pad.shape));
      root.querySelectorAll('[data-shape]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.shape===pad.shape)));
      root.querySelector('#eraser').setAttribute('aria-pressed',String(pad.erasing));
      root.querySelectorAll('[data-color]').forEach(button=>{
        const selected=!pad.erasing&&button.dataset.color===pad.inkColor;
        button.classList.toggle('selected',selected);
        button.setAttribute('aria-pressed',String(selected));
      });
      colorPicker.value=pad.inkColor;
      sizeInput.value=String(pad.size);
      root.querySelector('#size-name').textContent=pad.erasing?'Cỡ tẩy':'Nét bút';
      root.querySelector('#brush-value').value=pad.size;
      const dot=root.querySelector('#brush-dot');
      dot.style.setProperty('--dot-size',pad.size+'px');
      dot.style.setProperty('--dot-color',pad.color);
    };
    root.querySelectorAll('[data-color]').forEach(button=>button.addEventListener('click',()=>{
      pad.selectColor(button.dataset.color);syncTools();
    }));
    colorPicker.addEventListener('input',()=>{pad.selectColor(colorPicker.value);syncTools();});
    sizeInput.addEventListener('input',()=>{pad.setSize(Number(sizeInput.value));syncTools();});
    root.querySelector('#pencil').addEventListener('click',()=>{pad.selectTool(false);syncTools();});
    root.querySelector('#eraser').addEventListener('click',()=>{pad.toggleEraser();syncTools();});
    root.querySelectorAll('[data-shape]').forEach(button=>button.addEventListener('click',()=>{pad.selectShape(button.dataset.shape);syncTools();}));
    syncTools();
    root.querySelector('#undo').addEventListener('click',()=>pad.undo());
    root.querySelector('#redo').addEventListener('click',()=>pad.redo());
    const shortcuts=event=>{
      if(!(event.ctrlKey||event.metaKey)||event.altKey||event.target.closest('input,textarea,select,[contenteditable]'))return;
      const key=event.key.toLowerCase();
      if(key!=='z'&&key!=='y')return;
      event.preventDefault();
      if(key==='y'||event.shiftKey)pad.redo();else pad.undo();
    };
    document.addEventListener('keydown',shortcuts);
    cleanups.push(()=>document.removeEventListener('keydown',shortcuts));
    root.querySelector('#clear').addEventListener('click',()=>{if(!pending&&confirm('Xóa toàn bộ nét vẽ ở lượt này?'))pad.clear();});
    root.querySelector('#submit-answer').addEventListener('click',()=>submit('drawing'));
  }
  const guess=root.querySelector('#guess');
  if(guess) {
    guess.maxLength=160;
    const key=`guess:${snapshot.gameId}:${snapshot.turnId}`;
    guess.value=drafts.get(key)??'';
    guess.addEventListener('input',()=>{drafts.set(key,guess.value);updateControls();});
    root.querySelector('#guess-form').addEventListener('submit',event=>{event.preventDefault();submit('text');});
    const openTopics=root.querySelector('#topic-open');
    if(openTopics) {
      const picker=root.querySelector('#topic-picker');
      const list=root.querySelector('#topic-list');
      const category=root.querySelector('#topic-category');
      const refresh=root.querySelector('#topic-refresh');
      const generate=()=>{
        picker.hidden=false;
        list.innerHTML='<p class="topic-loading" role="status">Đang nghĩ ra vài ý tưởng…</p>';
        openTopics.disabled=true;refresh.disabled=true;category.disabled=true;
        const generation=++topicGeneration;
        topicTimer=setTimeout(()=>{
          if(generation!==topicGeneration||!root.contains(picker))return;
          const suggestions=generateTopics({
            category:category.value,
            used:readTopicHistory(topicStorage,snapshot.roomCode)
          });
          list.innerHTML=suggestions.map((suggestion,index)=>`<article class="topic-card"><span>${suggestion.category}</span><p>${suggestion.text}</p><button class="button secondary" type="button" data-topic-index="${index}">Sử dụng</button></article>`).join('');
          list.querySelectorAll('[data-topic-index]').forEach(button=>button.addEventListener('click',()=>{
            const suggestion=suggestions[Number(button.dataset.topicIndex)];
            if(!suggestion)return;
            guess.value=suggestion.text;
            guess.dispatchEvent(new Event('input',{bubbles:true}));
            try {rememberTopic(topicStorage,snapshot.roomCode,suggestion.text);}
            catch {toast('Đã điền câu, nhưng chưa lưu được lịch sử chủ đề trên thiết bị này.');}
            guess.focus();
          }));
          openTopics.disabled=false;refresh.disabled=false;category.disabled=false;
          topicTimer=null;
        },180);
      };
      openTopics.addEventListener('click',generate);
      refresh.addEventListener('click',generate);
      category.addEventListener('change',generate);
    }
  }
}
function submit(kind) {
  if(pending||!snapshot?.task)return;
  const message={type:'answer.submit',gameId:snapshot.gameId,turnId:snapshot.turnId,kind};
  if(kind==='drawing') {
    pad.finish();if(!pad.hasInk()){toast('Vẽ một chút trước khi nộp nhé.');return;}
    message.strokes=pad.strokes;
  } else {message.text=root.querySelector('#guess').value.trim();if(!message.text)return;}
  if(send(message)) {pending=true;if(pad)pad.locked=true;updateControls();}
}
function updateControls() {
  const ready=connected&&snapshot?.players.length>=3&&snapshot.players.every(p=>p.online);
  for(const id of ['start','restart']){const button=root.querySelector(`#${id}`);if(button)button.disabled=!ready;}
  const roundStatus=root.querySelector('#round-status');
  const submitted=new Set(snapshot?.submittedPlayerIds??[]);
  if(roundStatus)roundStatus.textContent=`Đã nộp ${submitted.size}/${snapshot.orderedPlayerIds.length} người · Mọi người làm bài cùng lúc`;
  root.querySelectorAll('[data-player]').forEach(row=>{
    const done=submitted.has(row.dataset.player);
    row.classList.toggle('done',done);row.querySelector('span').textContent=done?'✓':'○';
    row.querySelector('small').textContent=done?'Đã nộp':'Đang làm bài';
  });
  const submitButton=root.querySelector('#submit-answer');
  if(submitButton)submitButton.disabled=!connected||pending||(pad?!pad.hasInk():!root.querySelector('#guess')?.value.trim());
  if(pad) {
    pad.locked=pending;
    root.querySelectorAll('[data-color],[data-shape],#custom-color,#brush-size,#pencil,#eraser').forEach(control=>control.disabled=pending);
    root.querySelector('#undo').disabled=pending||!pad.strokes.length;
    root.querySelector('#redo').disabled=pending||!pad.redoStrokes.length;
    root.querySelector('#clear').disabled=pending||!pad.strokes.length;
  }
  const submissionStatus=root.querySelector('#submission-status');
  if(submissionStatus&&snapshot?.task) {
    submissionStatus.textContent=!connected?'Mất kết nối. Bản nháp được giữ, đồng hồ vẫn chạy.':pending?'Đang gửi bài…':pad?'Cứ vẽ theo trí tưởng tượng của bạn.':'';
  }
}
function updateClock() {
  const clock=root.querySelector('#clock');if(!clock||!snapshot)return;
  const remaining=Math.max(0,Math.ceil((snapshot.deadline-Date.now())/1000));
  sound.countdown(snapshot,remaining);
  clock.textContent=remaining;clock.parentElement.classList.toggle('urgent',remaining<=10);
}
leaveButton.addEventListener('click',()=>{
  if(snapshot&&['writing','drawing','guessing'].includes(snapshot.phase)&&!confirm('Rời phòng khi đang chơi? Lượt của bạn vẫn sẽ tính giờ.'))return;
  try{connection?.send({type:'session.leave'});}catch{}
  reset();
});
setInterval(updateClock,250);
if(session&&(!inviteCode||session.roomCode===inviteCode)){root.innerHTML='<div class="wait-space"><h1>Đang trở lại phòng…</h1></div>';connect();}else showLanding();
