'use strict';
const $=id=>document.getElementById(id);
const defaults={profile:'device',lang:'ru',hz:1300,dot:85.6,letter:340,group:1060,threshold:-52,adapt:true};
const pref='morse-live-settings-v1';
let cfg={...defaults}, talking=true;
try{const saved=JSON.parse(localStorage.getItem(pref)||'null');if(saved){cfg={...cfg,...saved.cfg};talking=saved.talking!==false;}}catch{}
function save(){try{localStorage.setItem(pref,JSON.stringify({cfg,talking}));}catch{}}
function writeInputs(){
  for(const key of Object.keys(defaults))if(key==='adapt')$(key).checked=!!cfg[key];else $(key).value=cfg[key];
  fields();
}
function fields(){for(const key of ['letter','group'])$(key).disabled=$('profile').value!=='device';}
function msg(str='',error=false){$('message').textContent=str;$('message').dataset.error=error;}
function line(dot=cfg.dot){$('profileText').textContent=cfg.hz.toLocaleString('ru-RU')+' Гц · точка '+Math.round(dot)+' мс';}
function writeSettings(){
  const next={profile:$('profile').value,lang:$('lang').value,adapt:$('adapt').checked};
  for(const key of ['hz','dot','letter','group','threshold']){
    const el=$(key), v=el.valueAsNumber;
    if(!Number.isFinite(v)||v<+el.min||v>+el.max){msg('Проверь значение в поле «'+el.parentElement.firstChild.textContent.trim()+'».',true);el.focus();return;}
    next[key]=v;
  }
  if(next.profile==='device'&&next.group<=next.letter){msg('Порог группы должен быть больше порога буквы.',true);return;}
  if(mode)stop();
  cfg=next;save();line();msg('Настройки применены. Можно начать приём.');
}
$('profile').addEventListener('change',fields);
$('apply').onclick=writeSettings;
$('reset').onclick=()=>{if(mode)stop();cfg={...defaults};writeInputs();save();line();msg('Параметры твоего устройства восстановлены.');};
$('speech').checked=talking;$('speech').onchange=()=>{talking=$('speech').checked;if(!talking)quiet();save();};
let context,voiceBuffer,voicePromise,voiceAt=0, voiceNodes=new Set(),pendingVoice=[];
let mode='',token=0,stream,mic,node,mute,timer=0,transcript='',stopping=false;
function setMode(m){
  mode=m;
  const labels={mic:'Приём с микрофона',pending:'Жду разрешение на микрофон',demo:'Демо: идёт приём',file:'Разбор аудиофайла'};
  $('stateText').textContent=labels[m]||'Микрофон выключен';
  $('state').dataset.on=m==='mic'||m==='demo';
  $('start').textContent=m?'Остановить':'Включить микрофон';
  for(const key of ['demo','file'])$(key).disabled=!!m;
}
function session(type){try{if(navigator.audioSession)navigator.audioSession.type=type;}catch{}}
function prepare(){
  const AC=window.AudioContext||window.webkitAudioContext;
  if(!AC)throw new Error('В этом браузере нет Web Audio.');
  if(!context)context=new AC();
  const resumed=context.resume();
  if(!voicePromise){
    voicePromise=(async()=>{
      const raw=Uint8Array.from(atob(VOICE_DATA),s=>s.charCodeAt(0));
      voiceBuffer=await context.decodeAudioData(raw.buffer);
      for(const entry of pendingVoice.splice(0))if(context.currentTime-entry.time<2.8)playVoice(entry.key);
    })().catch(()=>{voicePromise=null;pendingVoice=[];msg('Не удалось загрузить озвучку. Расшифровка останется на экране.',true);});
  }
  return resumed;
}
function playVoice(key){
  const indices=VOICE_INDEX[cfg.lang==='en'&&/[0-9]/.test(key)?'en'+key:key];
  if(!indices)return;
  if(!voiceBuffer){if(pendingVoice.length<10)pendingVoice.push({key,time:context.currentTime});return;}
  const at=Math.max(context.currentTime+.015,voiceAt);
  if(at-context.currentTime>3)return;
  const s=context.createBufferSource();
  s.buffer=voiceBuffer;
  const gain=context.createGain();gain.gain.value=.78;
  s.connect(gain);gain.connect(context.destination);
  s.onended=()=>{voiceNodes.delete(s);s.disconnect();gain.disconnect();};
  voiceNodes.add(s);s.start(at,indices[0],indices[1]);voiceAt=at+indices[1]+.085;
}
function quiet(){for(const s of voiceNodes){try{s.stop();}catch{}}voiceNodes.clear();pendingVoice=[];voiceAt=0;}
$('check').onclick=async()=>{
  try{
    if(!stream)session('playback');
    await prepare();await voicePromise;
    if(!voiceBuffer)return;
    playVoice(cfg.lang==='ru'?'А':'A');
    msg('Проигрываю «А». Если звучит не в наушнике, проверь вывод звука в Пункте управления.');
  }catch(e){msg(e.message,true);}
};
function stop(message='',retainAudio=false){
  if(stopping)return;
  stopping=true;++token;clearInterval(timer);timer=0;
  if(node){node.port.onmessage=null;node.disconnect();node=null;}
  if(mic){mic.disconnect();mic=null;}
  if(mute){mute.disconnect();mute=null;}
  if(stream){for(const tr of stream.getTracks())tr.stop();stream=null;}
  if(!retainAudio){quiet();session('playback');}
  $('source').textContent='';$('bar').style.width='0%';$('code').textContent='';line();setMode('');msg(message);
  stopping=false;
}
function show(data,voice=talking){
  if(data.type==='meter'){
    const db=20*Math.log10(Math.max(data.level,.00001));
    $('bar').style.width=Math.min(100,Math.max(0,(db+80)*1.6))+'%';line(data.dot);return;
  }
  if(data.type==='code'){$('code').textContent=data.code.replaceAll('.','·').replaceAll('-','−');return;}
  if(data.type==='letter'){
    transcript+=(data.space&&transcript?' ':'')+data.letter;
    $('last').textContent=data.letter;
    $('code').textContent=data.code.replaceAll('.','·').replaceAll('-','−');
    $('transcript').textContent=transcript;$('transcript').scrollTop=$('transcript').scrollHeight;
    $('copy').disabled=$('clear').disabled=false;
    if(voice&&talking&&data.letter!=='�')playVoice(data.letter);
  }
}
function empty(){
  transcript='';$('transcript').textContent='';$('last').textContent='·';$('code').textContent='';
  $('copy').disabled=$('clear').disabled=true;
}
$('clear').onclick=empty;
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText(transcript);msg('Текст скопирован.');}catch{msg('Копирование недоступно. Текст можно выделить вручную.',true);}};
async function fillDevices(track){
  const list=(await navigator.mediaDevices.enumerateDevices()).filter(x=>x.kind==='audioinput'&&x.deviceId&&x.deviceId!=='default');
  if(stream?.getAudioTracks()[0]!==track)return;
  const select=$('device'), last=select.value;
  select.replaceChildren(new Option('Автоматически',''));
  for(const [i,d] of list.entries())select.add(new Option(d.label||'Микрофон '+(i+1),d.deviceId));
  if(list.some(x=>x.deviceId===last))select.value=last;
  const actual=list.find(x=>x.deviceId===track.getSettings().deviceId);
  $('source').textContent='Вход: '+(track.label||actual?.label||'системный микрофон')+'.';
}
let moduleReady;
async function goMic(){
  if(!navigator.mediaDevices?.getUserMedia){msg('Открой сайт по HTTPS в Safari или Chrome: микрофон в этом окне недоступен.',true);return;}
  const my=++token;setMode('pending');msg();$('source').textContent='';
  try{
    session('play-and-record');
    const ready=prepare();ready.catch(()=>{});
    const device=$('device').value;
    const constraints={channelCount:{ideal:1},echoCancellation:false,autoGainControl:false,noiseSuppression:false};
    if(device)constraints.deviceId={exact:device};
    const incoming=await navigator.mediaDevices.getUserMedia({audio:constraints,video:false});
    if(my!==token){incoming.getTracks().forEach(t=>t.stop());return;}
    stream=incoming;
    await ready;
    if(my!==token)return;
    const track=stream.getAudioTracks()[0];
    track.addEventListener('ended',()=>{if(my===token)stop('Система отключила микрофон.');});
    track.addEventListener('mute',()=>{if(my===token)msg('Система временно заглушила микрофон.',true);});
    track.addEventListener('unmute',()=>{if(my===token)msg('Микрофон снова доступен.');});
    if(!context.audioWorklet)throw new Error('Для живого приёма открой страницу в актуальном Safari или Chrome.');
    if(!moduleReady)moduleReady=context.audioWorklet.addModule('decoder.js').catch(e=>{moduleReady=null;throw e;});
    await moduleReady;
    if(my!==token)return;
    session('play-and-record');
    mic=context.createMediaStreamSource(stream);
    node=new AudioWorkletNode(context,'morse-listener',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],processorOptions:cfg});
    node.onprocessorerror=()=>{if(my===token){stop();msg('Ошибка обработки звука. Попробуй включить микрофон заново.',true);}};
    node.port.onmessage=e=>{if(my===token)show(e.data);};
    mute=context.createGain();mute.gain.value=0;
    mic.connect(node);node.connect(mute);mute.connect(context.destination);
    setMode('mic');$('source').textContent='Вход: '+(track.label||'системный микрофон')+'.';
    fillDevices(track).catch(()=>{});
    msg('Поднеси телефон к источнику сигнала. Для остановки нажми кнопку.');
  }catch(e){
    if(my!==token)return;
    stop();
    const known={NotAllowedError:'Safari не дал доступ к микрофону. Проверь разрешение для сайта.',NotFoundError:'Микрофон не найден.',NotReadableError:'Микрофон занят или недоступен.',OverconstrainedError:'Выбранный микрофон недоступен. Выбери «Автоматически».'};
    msg(known[e.name]||e.message,true);
  }
}
$('start').onclick=()=>mode?stop('Приём остановлен.'):goMic();
$('demo').onclick=async()=>{
  const my=++token;setMode('demo');msg('Демо подаёт тестовый сигнал внутри сайта, микрофон не нужен.');empty();quiet();
  try{
    session('playback');await prepare();if(my!==token)return;
    const test=makeDemo(cfg), demod=new MorseDecoder(test.rate,cfg,show);let pos=0,begin=performance.now();
    timer=setInterval(()=>{
      const end=Math.min(test.pcm.length,Math.floor((performance.now()-begin)*test.rate/1000));
      demod.feed(test.pcm.subarray(pos,end));pos=end;
      if(pos===test.pcm.length)stop(transcript===test.expected?'Демо пройдено: «'+test.expected+'».':'Демо: не все буквы распознаны.',true);
    },32);
  }catch(e){if(my===token){stop();msg(e.message,true);}}
};
$('file').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';if(!file||mode)return;
  if(file.size>35*1024*1024){msg('Выбери запись до 35 МБ.',true);return;}
  const my=++token;setMode('file');empty();quiet();msg('Разбираю файл. Он не загружается на сервер.');
  try{
    session('playback');await prepare();
    const audio=await context.decodeAudioData(await file.arrayBuffer());if(my!==token)return;
    const demod=new MorseDecoder(audio.sampleRate,cfg,data=>show(data,false)), ch=audio.getChannelData(0);
    const step=Math.round(audio.sampleRate/2);
    for(let i=0;i<ch.length;i+=step){if(my!==token)return;demod.feed(ch.subarray(i,i+step));await new Promise(r=>setTimeout(r,0));}
    if(my!==token)return;
    demod.feed(new Float32Array(Math.round(audio.sampleRate*demod.letterGap()/1000)+audio.sampleRate/5));
    stop(transcript?'Запись разобрана. Озвучка включается при живом приёме и в демо.':'Сигнал не найден. Проверь частоту и порог.');
  }catch(e){if(my===token){stop();msg('Запись не прочиталась. Попробуй WAV, M4A или MP3.',true);}}
};
window.addEventListener('pagehide',()=>{if(mode)stop();});
writeInputs();line();
