'use strict';
const DEFAULTS = {
 mode:'boxing',wake:true,sound:true,vibrate:true,flash:true,
 boxing:{prep:20,work:180,rest:60,rounds:4,cooldown:30},
 tabata:{prep:5,work:30,rest:15,rounds:4,cycles:3,cycleRest:30,cooldown:30},
 stopwatch:{prep:5,lap:10},
 colors:{prep:'#ffff33',work:'#88fa37',rest:'#f44336',cycleRest:'#f9cf34',cooldown:'#39afe7',paused:'#969696',done:'#ffffff',idle:'#a3e635'},
 sounds:{change:'auto',rest:'auto',count:'auto',finish:'auto'},
 settingsOpen:false
};
function clone(x){return JSON.parse(JSON.stringify(x))}
function load(){try{let s=JSON.parse(localStorage.getItem('roundkit-v1'));return { ...clone(DEFAULTS),...s,boxing:{...DEFAULTS.boxing,...s.boxing},tabata:{...DEFAULTS.tabata,...s.tabata},stopwatch:{...DEFAULTS.stopwatch,...s.stopwatch},colors:{...DEFAULTS.colors,...s.colors},sounds:{...DEFAULTS.sounds,...s.sounds}}}catch{return clone(DEFAULTS)}}
const state=load();
function persist(){try{localStorage.setItem('roundkit-v1',JSON.stringify(state))}catch{}}
const $=id=>document.getElementById(id);
function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
const modes={boxing:'라운드',tabata:'타바타',stopwatch:'스톱워치'};
const schema={
 boxing:[['prep','준비','시작하기 전 카운트다운',0,300,5,'prep'],['work','운동','1라운드 운동시간',1,600,30,'work'],['rest','휴식','라운드 사이 회복시간',0,300,10,'rest'],['rounds','라운드','총 진행 라운드 수',1,10,1,'cooldown'],['cooldown','쿨다운','마지막 운동 후 정리시간',0,600,10,'cooldown']],
 tabata:[['prep','준비','시작하기 전 카운트다운',0,300,5,'prep'],['work','운동','라운드별 운동시간',1,600,5,'work'],['rest','휴식','라운드 사이 휴식시간',0,300,5,'rest'],['rounds','라운드','1사이클에 포함된 라운드 수',1,30,1,'cooldown'],['cycles','사이클','사이클 반복 횟수',1,30,1,'cycleRest'],['cycleRest','사이클 사이에 휴식','사이클 종료 후 회복 간격',0,600,10,'cycleRest'],['cooldown','쿨다운','운동 종료 후 정리시간',0,600,10,'cooldown']],
 stopwatch:[['prep','준비','시작하기 전 카운트다운',0,300,5,'prep'],['lap','타임 랩','간격마다 알림음 (0은 해제)',0,3600,5,'work']]
};
let engine={status:'idle',mode:state.mode,phases:[],index:0,phaseStartedAt:0,phaseEndsAt:0,remaining:0,stopElapsed:0,stopStartedAt:0,lastWhole:null,lastLap:0};
let wakeLock=null,audioCtx=null,renderInterval=null;
let focusView=false; // true면 시간·라운드만 크게 보이는 큰 화면
function fmt(s){s=Math.max(0,Math.ceil(s));const h=Math.floor(s/3600),m=Math.floor(s%3600/60),sec=s%60;return h?`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`:`${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`}
function buildPhases(mode){const s=state[mode],p=[];const push=(type,duration,round,cycle)=>{if(duration>0)p.push({type,duration,round,cycle})};push('prep',s.prep,0,0);
 if(mode==='boxing'){for(let r=1;r<=s.rounds;r++){push('work',s.work,r,1);if(r<s.rounds)push('rest',s.rest,r,1)}push('cooldown',s.cooldown,s.rounds,1)}
 if(mode==='tabata'){for(let c=1;c<=s.cycles;c++){for(let r=1;r<=s.rounds;r++){push('work',s.work,r,c);if(r<s.rounds)push('rest',s.rest,r,c)}if(c<s.cycles)push('cycleRest',s.cycleRest,s.rounds,c)}push('cooldown',s.cooldown,s.rounds,s.cycles)}return p}
function phaseName(type){return {prep:'준비',work:'운동',rest:'휴식',cycleRest:'사이클 휴식',cooldown:'쿨다운',paused:'일시정지',done:'완료',idle:'준비 완료'}[type]||'준비'}
function activePhase(){return engine.phases[engine.index]}

// ---------- 소리 ----------
// 기본(자동) 소리는 기존 wav 파일을 HTMLAudioElement로 재생합니다.
const soundPlayers={
  bell:new Audio('./boxing-bell.wav'),
  count:new Audio('./countdown.wav'),
  rest:new Audio('./rest-tone.wav')
};
Object.values(soundPlayers).forEach(player=>{player.preload='auto';player.playsInline=true;player.load()});
let audioUnlocked=false;
function setAudioMessage(message,warning=false){
 const el=$('audioStatus');if(el){el.textContent=message;el.style.color=warning?'#ffb86b':'#a6d979'}
}
// 무음·진동 모드에서도 소리가 나도록: 들리지 않는 소리를 계속 재생해 '미디어 재생 중'으로 인식시킨다
let keepAlive=null;
function startKeepAlive(){
 try{
  if(navigator.audioSession)navigator.audioSession.type='playback';
  if(!keepAlive){
   const n=8000,buf=new ArrayBuffer(44+n),v=new DataView(buf),w=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i))};
   w(0,'RIFF');v.setUint32(4,36+n,true);w(8,'WAVE');w(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,8000,true);v.setUint32(28,8000,true);v.setUint16(32,1,true);v.setUint16(34,8,true);w(36,'data');v.setUint32(40,n,true);
   for(let i=0;i<n;i++)v.setUint8(44+i,128);
   keepAlive=new Audio(URL.createObjectURL(new Blob([buf],{type:'audio/wav'})));keepAlive.loop=true;keepAlive.volume=0.01;keepAlive.playsInline=true;
  }
  if(keepAlive.paused)keepAlive.play().catch(()=>{});
 }catch{}
}
function stopKeepAlive(){try{if(keepAlive)keepAlive.pause()}catch{}}
function unlockAudio(){
 if(!state.sound)return;
 startKeepAlive();
 try{
  const C=window.AudioContext||window.webkitAudioContext;
  if(C){if(!audioCtx)audioCtx=new C();if(audioCtx.state==='suspended')audioCtx.resume().catch(()=>{});}
 }catch{}
}
function fallbackBeep(kind){
 try{
  unlockAudio();if(!audioCtx||audioCtx.state!=='running')return;
  const now=audioCtx.currentTime,o=audioCtx.createOscillator(),g=audioCtx.createGain();
  o.type=kind==='count'?'sine':'triangle';o.frequency.value=kind==='rest'?520:kind==='count'?880:930;
  g.gain.setValueAtTime(.001,now);g.gain.exponentialRampToValueAtTime(.4,now+.015);
  g.gain.exponentialRampToValueAtTime(.001,now+(kind==='count'?.16:.55));
  o.connect(g).connect(audioCtx.destination);o.start(now);o.stop(now+(kind==='count'?.17:.57));
 }catch{}
}

// 앱 안에서 직접 만들어내는 소리 (파일 없이 재생)
function ctxRun(fn){
 unlockAudio();
 if(!audioCtx)return;
 if(audioCtx.state==='running'){fn(audioCtx.currentTime+0.02);return}
 const t0=Date.now();
 audioCtx.resume().then(()=>{if(audioCtx.state==='running'&&Date.now()-t0<1500)fn(audioCtx.currentTime+0.02)}).catch(()=>{});
}
function tone(t,freq,dur,type,vol){
 const o=audioCtx.createOscillator(),g=audioCtx.createGain();
 o.type=type;o.frequency.value=freq;
 g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(vol,t+.012);g.gain.exponentialRampToValueAtTime(.0001,t+dur);
 o.connect(g).connect(audioCtx.destination);o.start(t);o.stop(t+dur+.03);
}
function bellStrike(t,base,vol,len){
 // 금속 종처럼 배음이 정수배가 아닌 소리를 겹쳐서 땡— 하는 울림을 만듭니다.
 [[1,1,1],[2,.55,.7],[2.76,.5,.55],[5.4,.25,.3],[8.93,.12,.18]].forEach(([ratio,amp,decay])=>{
  const o=audioCtx.createOscillator(),g=audioCtx.createGain();
  o.type='sine';o.frequency.value=base*ratio;
  g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(vol*amp,t+.004);g.gain.exponentialRampToValueAtTime(.0001,t+len*decay);
  o.connect(g).connect(audioCtx.destination);o.start(t);o.stop(t+len*decay+.05);
 });
}
function clackBurst(t,vol){
 const n=Math.floor(audioCtx.sampleRate*.05),buf=audioCtx.createBuffer(1,n,audioCtx.sampleRate),d=buf.getChannelData(0);
 for(let i=0;i<n;i++)d[i]=(Math.random()*2-1)*Math.pow(1-i/n,3);
 const src=audioCtx.createBufferSource(),f=audioCtx.createBiquadFilter(),g=audioCtx.createGain();
 src.buffer=buf;f.type='bandpass';f.frequency.value=1700;f.Q.value=1.4;g.gain.value=vol;
 src.connect(f).connect(g).connect(audioCtx.destination);src.start(t);
}
const SYNTH={
 ring1:t=>bellStrike(t,880,.5,2.2),
 ring3:t=>{[0,.24,.48].forEach((d,i)=>bellStrike(t+d,880,.45,i===2?2.2:.9))},
 buzzer:t=>{
  const g=audioCtx.createGain(),f=audioCtx.createBiquadFilter();
  f.type='lowpass';f.frequency.value=2200;
  g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(.18,t+.02);g.gain.setValueAtTime(.18,t+.8);g.gain.exponentialRampToValueAtTime(.0001,t+.95);
  [392,396].forEach(fr=>{const o=audioCtx.createOscillator();o.type='square';o.frequency.value=fr;o.connect(f);o.start(t);o.stop(t+1)});
  f.connect(g).connect(audioCtx.destination);
 },
 beep:t=>tone(t,880,.18,'sine',.4),
 beep2:t=>{tone(t,880,.14,'sine',.4);tone(t+.22,880,.14,'sine',.4)},
 clack:t=>{clackBurst(t,1.2);clackBurst(t+.2,1.2)}
};
function playSynth(id){ctxRun(SYNTH[id])}

// 내가 고른 소리 파일 (이 기기의 IndexedDB에 저장)
const customPlayers={},customNames={},customUrls={};
function idbOpen(){return new Promise((res,rej)=>{try{const r=indexedDB.open('roundkit-sounds',1);r.onupgradeneeded=()=>r.result.createObjectStore('files');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)}catch(e){rej(e)}})}
async function idbPut(key,val){const db=await idbOpen();return new Promise((res,rej)=>{const tx=db.transaction('files','readwrite');tx.objectStore('files').put(val,key);tx.oncomplete=()=>res();tx.onerror=()=>rej(tx.error)})}
async function idbGet(key){const db=await idbOpen();return new Promise((res,rej)=>{const q=db.transaction('files','readonly').objectStore('files').get(key);q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)})}
async function idbDel(key){const db=await idbOpen();return new Promise((res,rej)=>{const tx=db.transaction('files','readwrite');tx.objectStore('files').delete(key);tx.oncomplete=()=>res();tx.onerror=()=>rej(tx.error)})}
function clearCustom(slot){if(customUrls[slot]){try{URL.revokeObjectURL(customUrls[slot])}catch{}}delete customPlayers[slot];delete customNames[slot];delete customUrls[slot]}
function setCustom(slot,name,blob){
 clearCustom(slot);
 const url=URL.createObjectURL(blob),a=new Audio(url);
 a.preload='auto';a.playsInline=true;
 customPlayers[slot]=a;customNames[slot]=name;customUrls[slot]=url;
}
const SLOTS=[['change','라운드 시작·전환','운동이 시작되거나 단계가 바뀔 때'],['rest','휴식 시작','휴식에 들어갈 때'],['count','종료 3초 전','3·2·1 카운트'],['finish','운동 종료','전체가 끝났을 때']];
const SOUND_CHOICES=[['auto','자동 (기본)'],['ring1','링벨 1회'],['ring3','링벨 3연타'],['buzzer','체육관 버저'],['beep','삑'],['beep2','삑삑'],['clack','딱딱 (나무)'],['off','소리 없음']];
async function loadCustomSounds(){
 for(const [slot] of SLOTS){
  try{const rec=await idbGet(slot);if(rec&&rec.blob)setCustom(slot,rec.name||'내 소리',rec.blob)}catch{}
 }
}

function playElement(player,kind){
 try{
  player.pause();player.currentTime=0;
  const attempt=player.play();
  if(attempt&&typeof attempt.then==='function')attempt.then(()=>{audioUnlocked=true;setAudioMessage('알림음 재생 준비 완료')}).catch(err=>{
    fallbackBeep(kind);
    setAudioMessage(err?.name==='NotAllowedError'?'소리 재생이 차단됨 · 설정의 소리 고르기에서 ▶를 눌러 허용해 주세요':'소리 재생 실패 · 볼륨과 무음 모드 확인',true);
  });
 }catch(err){fallbackBeep(kind);setAudioMessage('소리 재생에 실패했습니다. 설정의 소리 고르기에서 ▶를 눌러주세요.',true)}
}
function beep(kind='change',force=false){
 if(!state.sound&&!force)return;
 unlockAudio();
 const choice=(state.sounds&&state.sounds[kind])||'auto';
 if(choice==='off')return;
 if(choice==='custom'&&customPlayers[kind]){playElement(customPlayers[kind],kind);return}
 if(choice!=='auto'&&choice!=='custom'&&SYNTH[choice]){playSynth(choice);return}
 const sound=kind==='count'?'count':(engine.mode==='boxing'||kind==='finish'?'bell':kind==='rest'?'rest':'count');
 playElement(soundPlayers[sound],kind);
}
function buildSoundPicker(){
 const wrap=$('soundSlots');if(!wrap)return;wrap.replaceChildren();
 for(const [slot,title,desc] of SLOTS){
  const row=el('div','slot-row'),head=el('div','slot-head');
  head.append(el('strong','',title),el('small','',desc));
  const ctl=el('div','slot-ctl'),sel=el('select','slot-select');
  sel.setAttribute('aria-label',title+' 소리');
  const opts=[...SOUND_CHOICES];
  if(customNames[slot])opts.splice(opts.length-1,0,['custom','내 소리: '+customNames[slot]]);
  for(const [v,l] of opts){const o=el('option','',l);o.value=v;sel.append(o)}
  sel.value=(state.sounds[slot]==='custom'&&!customNames[slot])?'auto':(state.sounds[slot]||'auto');
  sel.onchange=()=>{state.sounds[slot]=sel.value;persist();unlockAudio();beep(slot,true)};
  const play=el('button','slot-btn','▶');play.type='button';play.setAttribute('aria-label',title+' 미리듣기');
  play.onclick=()=>{unlockAudio();beep(slot,true)};
  const file=el('input');file.type='file';file.accept='audio/*,.mp3,.m4a,.wav,.ogg,.aac';file.hidden=true;
  const pick=el('button','slot-btn','📁');pick.type='button';pick.setAttribute('aria-label',title+' 내 소리 파일 고르기');
  pick.onclick=()=>file.click();
  file.onchange=async()=>{
   const f=file.files&&file.files[0];file.value='';
   if(!f)return;
   if(f.size>6*1024*1024){setAudioMessage('6MB 이하 파일만 쓸 수 있어요',true);return}
   if(f.type&&!f.type.startsWith('audio/')){setAudioMessage('오디오 파일을 골라주세요 (mp3, m4a, wav 등)',true);return}
   setCustom(slot,f.name,f);state.sounds[slot]='custom';persist();buildSoundPicker();unlockAudio();beep(slot,true);
   let saved=true;try{await idbPut(slot,{name:f.name,blob:f})}catch{saved=false}
   setAudioMessage(saved?'내 소리를 저장했어요':'이 브라우저에서는 파일 저장이 안 돼요 · 지금 화면에서만 사용돼요',!saved);
  };
  ctl.append(sel,play,pick,file);
  if(customNames[slot]){
   const del=el('button','slot-btn','🗑');del.type='button';del.setAttribute('aria-label',title+' 내 소리 삭제');
   del.onclick=async()=>{try{await idbDel(slot)}catch{}clearCustom(slot);if(state.sounds[slot]==='custom')state.sounds[slot]='auto';persist();buildSoundPicker()};
   ctl.append(del);
  }
  row.append(head,ctl);wrap.append(row);
 }
}

// 화면 번쩍임: 단계가 바뀔 때 화면이 잠깐 밝아졌다 사라짐 (신호가 나는 곳마다 함께 호출됨)
function flashScreen(){
 if(!state.flash)return;
 const el=$('flashOverlay');if(!el)return;
 el.classList.remove('go');void el.offsetWidth;el.classList.add('go');
}
function vibrate(){flashScreen();if(state.vibrate&&'vibrate' in navigator)try{navigator.vibrate(140)}catch{}}
async function requestWake(){if(!state.wake||engine.status!=='running'||!('wakeLock' in navigator)||document.visibilityState!=='visible')return;try{if(!wakeLock)wakeLock=await navigator.wakeLock.request('screen');$('wakeSub').textContent='화면 유지 활성화'}catch{$('wakeSub').textContent='현재 환경에서 화면 유지가 제한됩니다'}}
async function releaseWake(){if(wakeLock){try{await wakeLock.release()}catch{}wakeLock=null}$('wakeSub').textContent='지원 환경에서 운동 중 화면 유지'}
function finish(){engine.status='done';engine.remaining=0;beep('finish');vibrate();releaseWake();stopKeepAlive();render()}
function enterPhase(index,startAt,signal=true){engine.index=index;let p=activePhase();if(!p){finish();return}engine.phaseStartedAt=startAt;engine.phaseEndsAt=startAt+p.duration*1000;engine.remaining=p.duration;engine.lastWhole=null;if(signal){beep(p.type==='rest'||p.type==='cycleRest'?'rest':'change');vibrate()}}
function start(){unlockAudio();if(engine.status==='paused'){const now=Date.now();if(engine.mode==='stopwatch')engine.stopStartedAt=now;else{engine.phaseStartedAt=now-(activePhase().duration-engine.remaining)*1000;engine.phaseEndsAt=now+engine.remaining*1000}engine.status='running';requestWake();render();return}
 focusView=true;engine.mode=state.mode;engine.status='running';engine.lastLap=0;engine.stopElapsed=0;engine.stopStartedAt=Date.now();if(engine.mode==='stopwatch'){let prep=state.stopwatch.prep;engine.phases=prep?[{type:'prep',duration:prep}]:[];if(prep)enterPhase(0,Date.now(),true);else beep('change')}
 else{engine.phases=buildPhases(engine.mode);enterPhase(0,Date.now(),true)}requestWake();render()}
function pause(){if(engine.status!=='running')return;tick();if(engine.status!=='running')return;if(engine.mode==='stopwatch'&&engine.phases.length===0)engine.stopElapsed+=Date.now()-engine.stopStartedAt;engine.status='paused';releaseWake();render()}
function reset(){stopKeepAlive();engine={status:'idle',mode:state.mode,phases:[],index:0,phaseStartedAt:0,phaseEndsAt:0,remaining:0,stopElapsed:0,stopStartedAt:0,lastWhole:null,lastLap:0};releaseWake();render()}
function skip(){if(engine.status==='idle'||engine.status==='done')return;unlockAudio();if(engine.mode==='stopwatch'){if(engine.phases.length){engine.phases=[];engine.stopStartedAt=Date.now();engine.stopElapsed=0;engine.status='running';beep('change')}else{engine.stopElapsed=0;engine.stopStartedAt=Date.now();engine.lastLap=0}render();return}
 if(engine.status==='paused')engine.status='running';enterPhase(engine.index+1,Date.now());requestWake();render()}
function tick(){if(engine.status!=='running')return;const now=Date.now();if(engine.mode==='stopwatch'){
 if(engine.phases.length){if(now>=engine.phaseEndsAt){engine.phases=[];engine.stopElapsed=0;engine.stopStartedAt=engine.phaseEndsAt;beep('change');vibrate()}else{engine.remaining=(engine.phaseEndsAt-now)/1000;countBeep(engine.remaining)}}
 else{const interval=state.stopwatch.lap*1000,elapsed=engine.stopElapsed+(now-engine.stopStartedAt);if(interval>0){let currentLap=Math.floor(elapsed/interval);if(currentLap>engine.lastLap){engine.lastLap=currentLap;if(currentLap>0){beep('change');vibrate()}}}}}
 else{let loops=0;while(engine.status==='running'&&now>=engine.phaseEndsAt&&loops++<1000){enterPhase(engine.index+1,engine.phaseEndsAt)}if(engine.status==='running'){engine.remaining=(engine.phaseEndsAt-now)/1000;countBeep(engine.remaining)}}render()}
function countBeep(remaining){const whole=Math.ceil(remaining);if(whole!==engine.lastWhole){if(whole>=1&&whole<=3)beep('count');engine.lastWhole=whole}}
function displayStatus(){if(engine.status==='idle')return 'idle';if(engine.status==='done')return 'done';if(engine.status==='paused')return 'paused';if(engine.mode==='stopwatch'&&!engine.phases.length)return 'work';return activePhase()?.type||'idle'}
function render(){const mode=state.mode,phase=displayStatus(),running=engine.status==='running',paused=engine.status==='paused',panel=$('timerPanel');panel.className='timer-panel phase-'+phase+(running?' running':'');panel.style.setProperty('--phase',state.colors[phase]||state.colors.idle);
 let seconds,progress=0,sub='',pos='';let s=state[mode];
 if(engine.status==='idle'){seconds=mode==='stopwatch'?0:s.work;pos=mode==='boxing'?`ROUND 1 / ${s.rounds}`:mode==='tabata'?`CYCLE 1 / ${s.cycles}`:'STOPWATCH';sub='시작을 누르면 타이머가 작동합니다'}
 else if(engine.status==='done'){seconds=0;pos='FINISH';sub='오늘의 운동 완료'}
 else if(mode==='stopwatch'){if(engine.phases.length){seconds=engine.remaining;pos='GET READY';progress=1-engine.remaining/state.stopwatch.prep;sub='곧 측정을 시작합니다'}else{seconds=(engine.stopElapsed+(running?Date.now()-engine.stopStartedAt:0))/1000;pos='STOPWATCH';progress=s.lap>0?(seconds%s.lap)/s.lap:0;sub=s.lap?`${fmt(s.lap)}마다 알림 · 경과시간`:'경과시간 측정 중'}}
 else{const p=activePhase();seconds=engine.remaining;progress=p?1-engine.remaining/p.duration:0;pos=mode==='boxing'?`ROUND ${p?.round||1} / ${s.rounds}`:`CYCLE ${p?.cycle||1}/${s.cycles} · ${p?.round||1}/${s.rounds}R`;sub=p?.type==='prep'?'곧 운동이 시작됩니다':p?.type==='work'?'운동에 집중하세요':p?.type==='rest'?'다음 라운드를 준비하세요':p?.type==='cycleRest'?'다음 사이클 준비':'호흡을 정리하세요'}
 $('phaseLabel').textContent=engine.status==='paused'?'일시정지':phaseName(phase);$('progressLabel').textContent=pos;$('timeDisplay').textContent=fmt(seconds);$('secondaryLabel').textContent=sub;$('progressFill').style.width=Math.min(100,Math.max(0,progress*100))+'%';$('primaryText').textContent=running?'일시정지':paused?'계속':engine.status==='done'?'다시 시작':'시작';$('primarySymbol').textContent=running?'Ⅱ':'▶';$('skipBtn').disabled=engine.status==='idle'||engine.status==='done';$('skipBtn').style.opacity=$('skipBtn').disabled?'.4':'1';
 // 큰 화면: 시작하면 켜지고, '이전 화면' 버튼으로 끈다 (타이머 상태와는 별개)
 const focusNow=focusView;
 if(document.body.classList.contains('focus')!==focusNow){document.body.classList.toggle('focus',focusNow);window.scrollTo(0,0)}
 $('timeDisplay').classList.toggle('long',$('timeDisplay').textContent.length>5);
}
function changeMode(mode){state.mode=mode;persist();reset();document.querySelectorAll('.mode-tab').forEach(b=>b.classList.toggle('active',b.dataset.mode===mode));$('settingsTitle').textContent=modes[mode]+' 설정';buildSettings();render()}

// ---------- 시간 설정 ----------
function shortTime(v){return v>=60?`${Math.floor(v/60)}:${String(v%60).padStart(2,'0')}`:`${v}초`}
const presets={prep:[5,10,20],work:[60,120,180],rest:[30,60,90],cycleRest:[30,60],cooldown:[30,60,120],lap:[10,30,60],rounds:[3,4,6,8,12],cycles:[3,4,8],'tabata.work':[20,30,40],'tabata.rest':[10,15,20]};
// +/− 버튼: 한 번 누르면 한 칸, 꾹 누르면 연속으로(점점 빠르게) 변경
function holdRepeat(button,delta,get,set){
 let wait=null,rep=null,n=0;
 const stop=()=>{clearTimeout(wait);clearInterval(rep);wait=rep=null};
 button.addEventListener('pointerdown',e=>{
  if(e.pointerType==='mouse'&&e.button!==0)return;
  e.preventDefault();stop();set(get()+delta);n=0;
  wait=setTimeout(()=>{rep=setInterval(()=>{n++;set(get()+delta*(n>20?4:n>8?2:1))},110)},420);
 });
 ['pointerup','pointerleave','pointercancel'].forEach(ev=>button.addEventListener(ev,stop));
 button.addEventListener('click',e=>{if(e.detail===0)set(get()+delta)});
 button.addEventListener('contextmenu',e=>e.preventDefault());
}
// 접히는 설정: 접어두면 한 줄 요약만 보인다
function updateSettingsSummary(){
 const s=state[state.mode],box=$('settingsSummary');if(!box)return;
 let t='';
 if(state.mode==='boxing')t=`${shortTime(s.work)} × ${s.rounds}라운드 · 휴식 ${shortTime(s.rest)} · 준비 ${shortTime(s.prep)}`;
 else if(state.mode==='tabata')t=`${shortTime(s.work)} 운동 / ${shortTime(s.rest)} 휴식 × ${s.rounds}라운드 × ${s.cycles}사이클`;
 else t=`준비 ${shortTime(s.prep)} · ${s.lap?shortTime(s.lap)+'마다 알림':'랩 알림 없음'}`;
 box.textContent=t;
}
function applySettingsOpen(){
 const open=!!state.settingsOpen;
 const fields=$('settingsFields'),hint=$('settingsHint'),toggle=$('settingsToggle');
 if(fields)fields.hidden=!open;if(hint)hint.hidden=!open;
 if(toggle)toggle.setAttribute('aria-expanded',String(open));
}
function buildSettings(){
 const wrapper=$('settingsFields');wrapper.replaceChildren();
 const mode=state.mode;
 for(const [key,title,desc,min,max,step,color] of schema[mode]){
  const isCount=key==='rounds'||key==='cycles';
  const get=()=>state[mode][key];
  let sync=()=>{};
  const set=v=>{const n=Math.round(Number(v));if(!Number.isFinite(n))return;state[mode][key]=Math.min(max,Math.max(min,n));sync();persist();updateSettingsSummary();reset()};
  const row=el('div','setting-row'),label=el('div','setting-caption');
  const dot=el('span','color-bullet');dot.style.background=state.colors[color];
  const strong=el('strong');strong.append(dot,document.createTextNode(title));
  label.append(strong,el('small','',desc));
  const chips=el('div','chip-row');
  for(const v of (presets[mode+'.'+key]||presets[key]||[]).filter(v=>v>=min&&v<=max)){
   const c=el('button','chip',isCount?v+'회':shortTime(v));c.type='button';c.dataset.v=v;c.onclick=()=>set(v);chips.append(c);
  }
  if(chips.children.length)label.append(chips);
  const controls=el('div','number-set'),minus=el('button','stepper','−'),plus=el('button','stepper','+');
  minus.type=plus.type='button';
  minus.setAttribute('aria-label',title+' 감소');plus.setAttribute('aria-label',title+' 증가');
  holdRepeat(minus,-step,get,set);holdRepeat(plus,step,get,set);
  if(isCount){
   const input=el('input','num-input');input.type='number';input.inputMode='numeric';input.min=min;input.max=max;input.step=1;input.setAttribute('aria-label',title);
   input.addEventListener('focus',()=>input.select());
   input.addEventListener('change',()=>set(input.value||min));
   sync=()=>{input.value=get()};
   controls.append(minus,input,plus,el('span','unit','회'));
  }else{
   const mIn=el('input','num-input mini'),sIn=el('input','num-input mini');
   for(const i of [mIn,sIn]){i.type='number';i.inputMode='numeric';i.min=0;i.step=1;i.addEventListener('focus',()=>i.select())}
   mIn.max=Math.floor(max/60);sIn.max=59;
   mIn.setAttribute('aria-label',title+' 분');sIn.setAttribute('aria-label',title+' 초');
   const commit=()=>set((Number(mIn.value)||0)*60+(Number(sIn.value)||0));
   mIn.addEventListener('change',commit);sIn.addEventListener('change',commit);
   sync=()=>{const v=get();mIn.value=Math.floor(v/60);sIn.value=String(v%60).padStart(2,'0')};
   controls.append(minus,mIn,el('span','unit colon',':'),sIn,plus);
  }
  const sync0=sync;sync=()=>{sync0();chips.querySelectorAll('.chip').forEach(c=>c.classList.toggle('on',Number(c.dataset.v)===get()))};
  sync();
  row.append(label,controls);wrapper.append(row);
 }
 updateSettingsSummary();
}
function buildColors(){const wrap=$('colorsList');wrap.replaceChildren();for(const [key,label] of Object.entries({prep:'준비',work:'운동',rest:'휴식',cycleRest:'사이클 휴식',cooldown:'쿨다운',paused:'일시정지',done:'완료',idle:'시작 전'})){const row=document.createElement('label');row.className='color-row';const span=document.createElement('span');span.textContent=label;const input=document.createElement('input');input.type='color';input.value=state.colors[key];input.oninput=()=>{state.colors[key]=input.value;persist();render();buildSettings()};row.append(span,input);wrap.append(row)}}
$('primaryBtn').onclick=()=>engine.status==='running'?pause():start();$('resetBtn').onclick=reset;$('skipBtn').onclick=skip;document.querySelectorAll('.mode-tab').forEach(b=>b.onclick=()=>changeMode(b.dataset.mode));$('wakeToggle').checked=state.wake;$('soundToggle').checked=state.sound;$('vibrateToggle').checked=state.vibrate;{const ft=$('flashToggle');if(ft){ft.checked=state.flash;ft.onchange=e=>{state.flash=e.target.checked;persist();if(state.flash)flashScreen()}}}$('wakeToggle').onchange=e=>{state.wake=e.target.checked;persist();state.wake?requestWake():releaseWake()};$('soundToggle').onchange=e=>{state.sound=e.target.checked;persist();if(state.sound)unlockAudio();else stopKeepAlive()};$('vibrateToggle').onchange=e=>{state.vibrate=e.target.checked;persist()};$('prefsButton').onclick=()=>{buildColors();$('prefsDialog').showModal()};$('resetColors').onclick=()=>{state.colors=clone(DEFAULTS.colors);persist();buildColors();buildSettings();render()};
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){if(engine.status==='running')requestWake();tick()}else{releaseWake()}});
window.addEventListener('pagehide',releaseWake);
if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').then(()=>{$('offlineLabel').textContent='· 오프라인 사용 지원'}).catch(()=>{$('offlineLabel').textContent='· HTTPS로 배포 시 오프라인 지원'}))}
{const jv=$('jsVersion');if(jv)jv.textContent='· 스크립트 1.6'}
// 큰 화면 ↔ 이전 화면 (타이머는 그대로 두고 화면만 바꾼다)
{const bb=$('backBtn');if(bb)bb.onclick=()=>{focusView=false;render()}}
{const eb=$('expandBtn');if(eb)eb.onclick=()=>{focusView=true;render()}}
{const tg=$('settingsToggle');if(tg)tg.onclick=()=>{state.settingsOpen=!state.settingsOpen;persist();applySettingsOpen()}}
applySettingsOpen();
changeMode(state.mode);buildSoundPicker();loadCustomSounds().then(buildSoundPicker);renderInterval=setInterval(tick,100);if(!('wakeLock' in navigator))$('wakeSub').textContent='이 브라우저에서는 화면 유지 미지원';
