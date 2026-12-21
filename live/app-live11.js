'use strict';
const $=id=>document.getElementById(id);
const {hz,dot,letter,group}=DEVICE_PROFILE;
const defaults={profile:'device',lang:'ru',hz,dot,letter,group,threshold:-52,adapt:true,auto:true,strict:true,radiogram:true};
const pref='morse-live-settings-v4';
const packet=new Radiogram();
const speechEngine=window.speechSynthesis;
const recordedRates={original:1,low:.87,high:1.13};
const ruNames='а|бэ|вэ|гэ|дэ|е|жэ|зэ|и|и краткое|ка|эль|эм|эн|о|пэ|эр|эс|тэ|у|эф|ха|цэ|чэ|ша|ща|твёрдый знак|ы|мягкий знак|э|ю|я'.split('|');
const ruWords='Анна|Борис|Василий|Галина|Дмитрий|Елена|Женя|Зинаида|Иван|Йод|Константин|Леонид|Михаил|Николай|Ольга|Павел|Роман|Сергей|Татьяна|Ульяна|Фёдор|Харитон|Цапля|Человек|Шура|Щука|Твёрдый знак|Ы|Мягкий знак|Эхо|Юрий|Яков'.split('|');
const ruAlphabet='АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
let voiceChoice='original',voiceVolume=100,systemVoices=[],speechEpoch=0,speechUsed=false;
const framed=()=>cfg.radiogram&&cfg.lang==='ru';
let cfg={...defaults}, talking=true, sayWords=false, compat=false;
try{
  const fresh=localStorage.getItem(pref), previous=localStorage.getItem('morse-live-settings-v3');
  const saved=JSON.parse(fresh||previous||localStorage.getItem('morse-live-settings-v1')||'null');
  if(saved){
    const prefs={...saved.cfg};
    if(!fresh&&prefs.profile==='device'){
      const legacy=previous?{hz:1298.7,dot:85.7}:{hz:1300,dot:85.6,letter:340,group:1060};
      for(const field of Object.keys(legacy))if(prefs[field]===legacy[field])delete prefs[field];
    }
    cfg={...cfg,...prefs};talking=saved.talking!==false;sayWords=!!saved.sayWords;compat=!!saved.compat;voiceChoice=typeof saved.voiceChoice==='string'?saved.voiceChoice:'original';voiceVolume=Number.isFinite(saved.voiceVolume)?Math.min(300,Math.max(10,saved.voiceVolume)):100;
  }
}catch{}
function save(){try{localStorage.setItem(pref,JSON.stringify({cfg,talking,sayWords,compat,voiceChoice,voiceVolume}));}catch{}}
function writeInputs(){
  for(const key of Object.keys(defaults))if(key==='adapt'||key==='auto'||key==='strict'||key==='radiogram')$(key).checked=!!cfg[key];else $(key).value=cfg[key];
  fields();packetStatus();
}
function fields(){for(const key of ['letter','group'])$(key).disabled=$('profile').value!=='device';$('threshold').disabled=$('auto').checked;$('strict').disabled=$('profile').value!=='device';}
function msg(str='',error=false){$('message').textContent=str;$('message').dataset.error=error;}
function line(dot=cfg.dot){$('profileText').textContent=cfg.hz.toLocaleString('ru-RU',{maximumFractionDigits:1})+' Гц · точка '+dot.toLocaleString('ru-RU',{maximumFractionDigits:1})+' мс';}
function writeSettings(){
  const next={profile:$('profile').value,lang:$('lang').value,adapt:$('adapt').checked,auto:$('auto').checked,strict:$('strict').checked,radiogram:$('radiogram').checked};
  for(const key of ['hz','dot','letter','group','threshold']){
    const el=$(key), v=el.valueAsNumber;
    if(!Number.isFinite(v)||v<+el.min||v>+el.max){msg('Проверь значение в поле «'+el.parentElement.firstChild.textContent.trim()+'».',true);el.focus();return;}
    next[key]=v;
  }
  if(next.profile==='device'&&next.group<=next.letter){msg('Порог группы должен быть больше порога буквы.',true);return;}
  if(mode)stop();
  cfg=next;packet.reset();packetStatus();updateVoiceChoices();sayWords=$('sayWords').checked;compat=$('compat').checked;save();line();msg('Настройки применены. Можно начать приём.');
}
$('profile').addEventListener('change',fields);$('auto').addEventListener('change',fields);
$('apply').onclick=writeSettings;
$('radiogram').onchange=()=>{
  if(mode)stop('Режим изменён. Включи приём заново.');
  cfg.radiogram=$('radiogram').checked;packet.reset();packetStatus();save();
};
function packetStatus(){
  $('packetStatus').textContent=!framed()?'':packet.active
    ? 'Принято '+packet.count+' из 20 · группа '+(Math.floor(packet.count/5)+1)+' из 4'
    : packet.done?'Готово: 4 группы по 5 · жду следующую «Ж Ж Ж =»'
    : packet.interrupted?'Приём прерван · жду новый заголовок «Ж Ж Ж =»'
    : 'Жду «Ж Ж Ж =»'+(packet.header>0&&packet.header<=3?' · Ж: '+packet.header+'/3':'');
}
$('reset').onclick=()=>{if(mode)stop();cfg={...defaults};packet.reset();compat=false;sayWords=false;$('sayWords').checked=false;$('compat').checked=false;writeInputs();save();line();msg('Параметры твоего устройства восстановлены.');};
$('speech').checked=talking;$('speech').onchange=()=>{talking=$('speech').checked;if(!talking)quiet();save();};
let context,voiceBuffer,voicePromise,voiceAt=0, voiceNodes=new Set(),pendingVoice=[];
let nativeQueue=[],nativeCurrent=null,nativeWatch=0,nativeFailed=false;
let mode='',token=0,stream,mic,node,timer=0,watchdog=0,transcript='',stopping=false,frames=0,compatActive=false,lastFrames=0,lastMicUpdate=0;
function setMode(m){
  mode=m;
  const labels={mic:'Приём с микрофона',pending:'Жду разрешение на микрофон',demo:'Демо: идёт приём',file:'Разбор аудиофайла'};
  $('stateText').textContent=labels[m]||'Микрофон выключен';
  $('state').dataset.on=m==='mic'||m==='demo';
  $('start').textContent=m?'Остановить':'Включить микрофон';
  for(const key of ['demo','file'])$(key).disabled=!!m;
}
function session(type){try{if(navigator.audioSession)navigator.audioSession.type=type;}catch{}}
function retireAudio(){
  const old=context;
  context=null;moduleReady=null;voicePromise=null;voiceAt=0;
  if(old&&old.state!=='closed')try{old.close().catch(()=>{});}catch{}
}
function resumeOutput(){
  try{speechEngine?.resume?.();}catch{}
  const active=context;
  if(!active)return Promise.resolve();
  return active.resume().then(()=>{
    if(active===context)$('resume').hidden=active.state==='running';
  });
}
function prepare(){
  const AC=window.AudioContext||window.webkitAudioContext;
  if(!AC)throw new Error('В этом браузере нет Web Audio.');
  if(!context||context.state==='closed'){
    context=new AC();moduleReady=null;voicePromise=null;voiceAt=0;
    const active=context;
    active.addEventListener?.('statechange',()=>{
      if(active===context)$('resume').hidden=active.state==='running'||active.state==='closed';
    });
    try{
      const unlock=active.createBufferSource();
      unlock.buffer=active.createBuffer(1,1,active.sampleRate);
      unlock.connect(active.destination);unlock.onended=()=>unlock.disconnect();unlock.start();
    }catch{}
  }
  const active=context,resumed=resumeOutput();
  if(!voiceBuffer&&!voicePromise){
    voicePromise=(async()=>{
      const raw=Uint8Array.from(atob(VOICE_DATA),s=>s.charCodeAt(0));
      const decoded=await active.decodeAudioData(raw.buffer);
      if(active!==context)return;
      voiceBuffer=decoded;
      for(const entry of pendingVoice.splice(0))playRecorded(entry.key);
    })().catch(()=>{
      if(active!==context)return;
      voicePromise=null;pendingVoice=[];msg('Не удалось загрузить озвучку. Расшифровка останется на экране.',true);
    });
  }
  return resumed;
}
function updateVoiceChoices(){
  const select=$('voice');
  const builtin=[['original','Запись · обычный'],['low','Запись · ниже и медленнее'],['high','Запись · выше и быстрее']];
  const lang=cfg.lang==='en'?'en':'ru';
  systemVoices=(speechEngine?.getVoices()||[]).filter(v=>v.localService&&v.lang.toLowerCase().split(/[-_]/)[0]===lang);
  const local=systemVoices.map(v=>['system:'+v.voiceURI,'Системный · '+v.name]);
  select.replaceChildren(...[...builtin,...local].map(([value,label])=>new Option(label,value)));
  select.value=[...builtin,...local].some(([value])=>value===voiceChoice)?voiceChoice:'original';
}
function currentSystemVoice(){
  return systemVoices.find(v=>'system:'+v.voiceURI===voiceChoice);
}
function speechText(key){
  const pos=ruAlphabet.indexOf(key);
  if(cfg.lang==='ru'&&pos>=0)return (sayWords?ruWords:ruNames)[pos];
  return ({'=':'равно','/':'дробь','.':'точка',',':'запятая','?':'вопрос'})[key]&&cfg.lang==='ru'
    ? ({'=':'равно','/':'дробь','.':'точка',',':'запятая','?':'вопрос'})[key]:key;
}
function playVoice(key){
  if(currentSystemVoice()&&!nativeFailed&&typeof SpeechSynthesisUtterance!=='undefined'){
    nativeQueue.push(key);nextNative();return;
  }
  playRecorded(key);
}
function nextNative(){
  if(nativeCurrent||!nativeQueue.length)return;
  const key=nativeQueue.shift(),selected=currentSystemVoice();
  if(!selected||nativeFailed){playRecorded(key);nextNative();return;}
  const epoch=speechEpoch,u=new SpeechSynthesisUtterance(speechText(key));
  nativeCurrent=u;
  u.voice=selected;u.lang=selected.lang;u.rate=.88;u.volume=Math.min(1,voiceVolume/100);
  const isCurrent=()=>epoch===speechEpoch&&nativeCurrent===u;
  const finish=()=>{clearTimeout(nativeWatch);nativeWatch=0;nativeCurrent=null;};
  let started=false;
  const fallback=()=>{
    if(!isCurrent())return;
    finish();nativeFailed=true;
    try{speechEngine.cancel();}catch{}
    speechUsed=false;
    const unspoken=nativeQueue.splice(0);
    if(!started)playRecorded(key);
    for(const waiting of unspoken)playRecorded(waiting);
    msg('Системный голос не ответил. Продолжаю встроенной озвучкой.');
  };
  u.onstart=()=>{if(isCurrent()){started=true;clearTimeout(nativeWatch);nativeWatch=setTimeout(fallback,10000);}};
  u.onend=()=>{if(isCurrent()){finish();nextNative();}};
  u.onerror=fallback;
  nativeWatch=setTimeout(fallback,1700);
  try{speechUsed=true;speechEngine.resume?.();speechEngine.speak(u);}catch{fallback();}
}
const voiceLimiters=new WeakMap();
function recordedOutput(active){
  if(voiceVolume<=130||!active.createDynamicsCompressor)return active.destination;
  let limit=voiceLimiters.get(active);
  if(!limit){
    limit=active.createDynamicsCompressor();
    limit.threshold.value=-5;limit.knee.value=5;limit.ratio.value=18;
    limit.attack.value=.002;limit.release.value=.10;
    limit.connect(active.destination);voiceLimiters.set(active,limit);
  }
  return limit;
}
function playRecorded(key){
  if(!context||context.state==='closed')return;
  if(context.state!=='running')resumeOutput().catch(()=>{$('resume').hidden=false;});
  const name=cfg.lang==='en'&&/^[0-9]$/.test(key)?'en'+key:sayWords&&VOICE_INDEX['word'+key]?'word'+key:key;
  const indices=VOICE_INDEX[name];
  if(!indices)return;
  if(!voiceBuffer){pendingVoice.push({key,time:context.currentTime});return;}
  const at=Math.max(context.currentTime+.015,voiceAt);
  const speed=(recordedRates[voiceChoice]||1)*(mode==='mic'&&at-context.currentTime>1.0?1.26:1);
  const s=context.createBufferSource();
  s.buffer=voiceBuffer;s.playbackRate.value=speed;
  const gain=context.createGain();gain.gain.value=.78*voiceVolume/100;
  s.connect(gain);gain.connect(recordedOutput(context));
  s.onended=()=>{voiceNodes.delete(s);s.disconnect();gain.disconnect();};
  voiceNodes.add(s);s.start(at,indices[0],indices[1]);voiceAt=at+indices[1]/speed+.085;
}
function quiet(){++speechEpoch;clearTimeout(nativeWatch);nativeWatch=0;nativeQueue=[];nativeCurrent=null;nativeFailed=false;if(speechUsed){try{speechEngine?.cancel();}catch{}speechUsed=false;}for(const s of voiceNodes){try{s.stop();}catch{}}voiceNodes.clear();pendingVoice=[];voiceAt=0;}
function showVolume(){
  $('voiceVolume').value=voiceVolume;
  $('voiceVolumeLabel').textContent=voiceVolume+'%';
}
$('voice').onchange=()=>{quiet();voiceChoice=$('voice').value;save();};
$('voiceVolume').oninput=()=>{voiceVolume=Math.min(300,Math.max(10,+$('voiceVolume').value||100));showVolume();save();};
speechEngine?.addEventListener?.('voiceschanged',updateVoiceChoices);
$('check').onclick=async()=>{
  try{
    if(!stream)session('playback');
    updateVoiceChoices();quiet();const epoch=speechEpoch,ready=prepare();
    const keys=cfg.lang==='ru'?['Б','В','М','Н','5']:['B','V','M','N','5'];
    if(currentSystemVoice()){
      for(const key of keys)playVoice(key);
      await ready;
    }else{
      await ready;await voicePromise;
      if(epoch!==speechEpoch||!voiceBuffer)return;
      for(const key of keys)playVoice(key);
    }
    if(epoch===speechEpoch)msg('Проверка голоса: '+keys.join(', ')+'. Громкость iPhone можно добавить боковыми кнопками во время теста.');
  }catch(e){msg(e.message,true);}
};
function stop(message='',retainAudio=false){
  if(stopping)return;
  stopping=true;++token;clearInterval(timer);clearInterval(watchdog);timer=0;watchdog=0;frames=0;lastFrames=0;lastMicUpdate=0;
  releaseNode();
  if(mic){mic.disconnect();mic=null;}
  if(stream){for(const tr of stream.getTracks())tr.stop();stream=null;}
  if(!retainAudio){quiet();retireAudio();session('playback');}$('resume').hidden=true;
  $('source').textContent='';$('diagnostic').textContent='';$('bar').style.width='0%';$('code').textContent='';line();setMode('');msg(message);
  stopping=false;
}
function show(data,voice=talking){
  if(data.type==='meter'){
    if(framed()&&packet.expire(data.at))packetStatus();
    const db=20*Math.log10(Math.max(data.raw||0,.00001));
    $('bar').style.width=Math.min(100,Math.max(0,(db+96)*1.45))+'%';line(data.dot);
    if(mode==='mic'){
      frames++;if(performance.now()-lastMicUpdate>210){
        lastMicUpdate=performance.now();
        const text=data.recent?'Ловлю тон ≈ '+Math.round(data.hz)+' Гц':db>-57?'Микрофон работает. Тон на фоне шума пока не выделился.':db>-88?'Слабый звук. Поднеси микрофон ближе.':'Вход почти без звука. Проверь выбранный микрофон.';
        $('diagnostic').textContent=text+' · вход '+Math.round(db)+' дБ'+(compatActive?' · совместимый режим':'');
      }
    }
    return;
  }
  if(data.type==='code'){$('code').textContent=data.code.replaceAll('.','·').replaceAll('-','−');return;}
  if(data.type==='letter'){
    if(framed()){
      const event=packet.push(data.letter,data.at);
      packetStatus();
      if(!event)return;
      transcript+=(event.newPacket&&transcript?'\n':event.newGroup?' ':'')+event.letter;
    }else transcript+=(data.space&&transcript?' ':'')+data.letter;
    $('last').textContent=data.letter;
    $('code').textContent=data.code.replaceAll('.','·').replaceAll('-','−');
    $('transcript').textContent=transcript;$('transcript').scrollTop=$('transcript').scrollHeight;
    $('copy').disabled=$('clear').disabled=false;
    if(voice&&talking&&data.letter!=='�')playVoice(data.letter);
  }
}
function empty(){
  packet.reset();packetStatus();transcript='';$('transcript').textContent='';$('last').textContent='·';$('code').textContent='';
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
function releaseNode(){
  if(!node)return;
  if(node.port)node.port.onmessage=null;
  if('onaudioprocess' in node)node.onaudioprocess=null;
  try{mic?.disconnect(node);}catch{}
  try{node.disconnect();}catch{}
  node=null;
}
function useCompat(my){
  if(my!==token)return;
  if(!context.createScriptProcessor)throw new Error('В этом браузере нет совместимого аудиовхода.');
  releaseNode();
  packet.reset();packetStatus();const demod=new MorseDecoder(context.sampleRate,cfg,show);
  node=context.createScriptProcessor(1024,1,1);
  node.onaudioprocess=e=>{
    e.outputBuffer.getChannelData(0).fill(0);
    if(my===token)demod.feed(e.inputBuffer.getChannelData(0));
  };
  mic.connect(node);node.connect(context.destination);compatActive=true;
}
async function goMic(){
  if(!navigator.mediaDevices?.getUserMedia){msg('Открой сайт напрямую в Safari по HTTPS: в этом окне микрофон недоступен.',true);return;}
  packet.reset();packetStatus();const my=++token;frames=0;lastFrames=0;compatActive=false;setMode('pending');msg();$('source').textContent='';$('diagnostic').textContent='';
  try{
    quiet();retireAudio();session('play-and-record');
    const ready=prepare();ready.catch(()=>{});
    const device=$('device').value;
    const constraints={channelCount:{ideal:1},echoCancellation:false,autoGainControl:false,noiseSuppression:false};
    if(device)constraints.deviceId={exact:device};
    let incoming;
    try{incoming=await navigator.mediaDevices.getUserMedia({audio:constraints,video:false});}
    catch(e){
      if(my!==token)return;
      if(!['NotReadableError','OverconstrainedError','AbortError','TypeError'].includes(e.name)||device)throw e;
      incoming=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
    }
    if(my!==token){incoming.getTracks().forEach(t=>t.stop());return;}
    stream=incoming;
    const track=stream.getAudioTracks()[0];
    track.addEventListener('ended',()=>{if(my===token)stop('Система отключила микрофон.');});
    track.addEventListener('mute',()=>{if(my===token)msg('Система временно заглушила микрофон.',true);});
    track.addEventListener('unmute',()=>{if(my===token)msg('Микрофон снова доступен.');});
    resumeOutput().catch(()=>{$('resume').hidden=false;});
    await Promise.race([ready,new Promise(resolve=>setTimeout(resolve,750))]);
    if(my!==token)return;
    mic=context.createMediaStreamSource(stream);
    setMode('mic');$('source').textContent='Вход: '+(track.label||'системный микрофон')+'.';
    fillDevices(track).catch(()=>{});
    msg(framed()?'Приём включён. Для новой радиограммы передай «Ж Ж Ж =» сначала.':'Приём включён. Поднеси микрофон к источнику сигнала.');
    if(compat||!context.audioWorklet){useCompat(my);}
    else{
      try{
        if(!moduleReady)moduleReady=context.audioWorklet.addModule('decoder-live8.js').catch(e=>{moduleReady=null;throw e;});
        await Promise.race([moduleReady,new Promise((_,reject)=>setTimeout(()=>reject(new Error('AudioWorklet timeout')),1600))]);
        if(my!==token)return;
        node=new AudioWorkletNode(context,'morse-listener',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],processorOptions:cfg});
        node.onprocessorerror=()=>{if(my===token)try{useCompat(my);}catch{msg('Не удалось запустить обработку микрофона.',true);}};
        node.port.onmessage=e=>{if(my===token)show(e.data);};
        mic.connect(node);node.connect(context.destination);
      }catch{if(my===token)useCompat(my);}
    }
    if(my!==token)return;
    resumeOutput().catch(()=>{$('resume').hidden=false;});
    watchdog=setInterval(()=>{
      if(my!==token)return;
      if(context.state!=='running'){
        $('resume').hidden=false;
        $('diagnostic').textContent='Safari приостановил звук. Нажми «Возобновить звук».';
      }else if(frames===lastFrames){
        if(!compatActive){
          try{useCompat(my);}catch{}
        }else if(context.state!=='running'){
          $('diagnostic').textContent='Safari приостановил аудио. Нажми «Возобновить звук».';
          $('resume').hidden=false;
        }else{
          $('diagnostic').textContent='Поток не поступает. Проверь разрешение Safari, затем перезапусти приём.';
        }
      }else{$('resume').hidden=true;}
      lastFrames=frames;
    },1350);
  }catch(e){
    if(my!==token)return;
    stop();
    const known={NotAllowedError:'Safari не дал доступ к микрофону. Проверь разрешение для сайта.',NotFoundError:'Микрофон не найден.',NotReadableError:'Микрофон занят или недоступен.',OverconstrainedError:'Выбранный микрофон недоступен. Выбери «Автоматически».'};
    msg(known[e.name]||e.message,true);
  }
}
$('resume').onclick=()=>{session(stream?'play-and-record':'playback');resumeOutput().catch(()=>msg('Не удалось восстановить звук. Останови и снова включи микрофон.',true));};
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
    const result=framed()
      ? packet.active?'Запись закончилась: в последней радиограмме '+packet.count+' из 20 символов.'
        : transcript?'Запись разобрана. Озвучка доступна при живом приёме и в демо.':'Радиограмма не найдена. Проверь заголовок «Ж Ж Ж =» и сигнал.'
      : transcript?'Запись разобрана. Озвучка доступна при живом приёме и в демо.':'Сигнал не найден. Проверь частоту и порог.';
    stop(result);
  }catch(e){if(my===token){stop();msg('Запись не прочиталась. Попробуй WAV, M4A или MP3.',true);}}
};
window.addEventListener('pagehide',()=>{if(mode)stop();});
$('sayWords').checked=sayWords;$('compat').checked=compat;writeInputs();line();showVolume();updateVoiceChoices();
