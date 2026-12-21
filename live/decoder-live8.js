/* Streaming narrow-band Morse detector, shared by microphone, file and demo. */
const RU={'.-':'А','-...':'Б','.--':'В','--.':'Г','-..':'Д','.':'Е','...-':'Ж','--..':'З','..':'И','.---':'Й','-.-':'К','.-..':'Л','--':'М','-.':'Н','---':'О','.--.':'П','.-.':'Р','...':'С','-':'Т','..-':'У','..-.':'Ф','....':'Х','-.-.':'Ц','---.':'Ч','----':'Ш','--.-':'Щ','--.--':'Ъ','-.--':'Ы','-..-':'Ь','..-..':'Э','..--':'Ю','.-.-':'Я'};
const EN={'.-':'A','-...':'B','-.-.':'C','-..':'D','.':'E','..-.':'F','--.':'G','....':'H','..':'I','.---':'J','-.-':'K','.-..':'L','--':'M','-.':'N','---':'O','.--.':'P','--.-':'Q','.-.':'R','...':'S','-':'T','..-':'U','...-':'V','.--':'W','-..-':'X','-.--':'Y','--..':'Z'};
const NUM={'-----':'0','.----':'1','..---':'2','...--':'3','....-':'4','.....':'5','-....':'6','--...':'7','---..':'8','----.':'9'};
const MARK={'-...-':'=','.-.-.-':'.','--..--':',','..--..':'?','-..-.':'/'};
const MAP={ru:{...RU,...NUM,...MARK},en:{...EN,...NUM,...MARK}};
const DEVICE_PROFILE=Object.freeze({
  hz:1238.3, dot:83, dash:249, intra:83, interChar:750, interGroup:1250,
  letter:360, group:1030
});
class Radiogram {
  constructor(){this.reset();}
  reset(){this.header=0;this.count=0;this.active=false;this.done=false;this.last=null;this.interrupted=false;}
  expire(at){
    if(this.last===null || at-this.last<7000)return false;
    this.interrupted=this.active;this.header=0;this.count=0;this.active=false;this.last=null;
    return true;
  }
  push(letter,at){
    this.expire(at);
    if(!this.active){
      if(letter==='Ж'){
        this.header=Math.min(4,this.header+1);this.done=false;this.interrupted=false;this.last=at;
      }else if(letter==='=' && this.header===3){
        this.active=true;this.count=0;this.header=0;this.last=at;
      }else{this.header=0;this.last=null;}
      return null;
    }
    const index=this.count++;
    this.last=at;
    const event={letter,newPacket:index===0,newGroup:index>0&&index%5===0};
    if(this.count===20){this.active=false;this.done=true;this.last=null;}
    return event;
  }
}
class MorseDecoder {
  constructor(rate,settings,emit){
    this.cfg=settings; this.emit=emit; this.strict=settings.strict!==false && settings.profile==='device'; this.n=Math.round(rate*(this.strict?.042:.036)); this.hop=Math.round(rate*.010); this.ms=1000*this.hop/rate;
    this.offsets=this.strict?[0,-17,17,-8,8, -120,120,-176,176,-235,235,-46,46]:[0,-32,32,-64,64, -120,120,-176,176,-235,235];
    const bins=this.offsets.map(dx=>settings.hz+dx);
    this.ring=new Float32Array(this.n); this.pos=0; this.total=0; this.until=this.n; this.block=0;
    this.cos=bins.map(()=>new Float32Array(this.n)); this.sin=bins.map(()=>new Float32Array(this.n));
    const win=Array.from({length:this.n},(_,i)=>(.5-.5*Math.cos(2*Math.PI*i/(this.n-1))));
    const norm=Math.SQRT2/win.reduce((sum,v)=>sum+v,0);
    for(let k=0;k<bins.length;k++)for(let i=0;i<this.n;i++){
      const phase=2*Math.PI*bins[k]*i/rate;
      this.cos[k][i]=win[i]*norm*Math.cos(phase);
      this.sin[k][i]=win[i]*norm*Math.sin(phase);
    }
    this.e=new Float32Array(bins.length); this.sides=new Float32Array(6);
    this.key=false; this.candidate=0; this.onAt=0; this.lastOff=-1; this.pattern=''; this.words=false; this.have=false;
    this.dot=settings.dot; this.auto=settings.auto!==false; this.floor=10**(settings.threshold/20);
    this.peak=0; this.noise=0; this.rawPeak=0; this.heard=0;
  }
  feed(pcm){
    for(let i=0;i<pcm.length;i++){
      this.ring[this.pos]=pcm[i];
      if(++this.pos===this.n)this.pos=0;
      if(--this.until>0)continue;
      this.until=this.hop;
      let energy=0;
      for(let j=0;j<this.n;j++){const v=this.ring[j];energy+=v*v;}
      for(let k=0;k<this.e.length;k++){
        const cs=this.cos[k], sn=this.sin[k], p=this.pos, n=this.n, ring=this.ring;
        const split=n-p;
        let x=0,y=0;
        for(let j=0;j<split;j++){const v=ring[p+j];x+=v*cs[j];y+=v*sn[j];}
        for(let j=split;j<n;j++){const v=ring[j-split];x+=v*cs[j];y+=v*sn[j];}
        this.e[k]=Math.hypot(x,y);
      }
      let best=0;
      for(let k=1;k<5;k++)if(this.e[k]>this.e[best])best=k;
      for(let k=0;k<this.sides.length;k++)this.sides[k]=this.e[k+5];
      this.sides.sort();
      const neighbor=(this.sides[2]+this.sides[3])*.5;
      const edgeLeft=Math.max(this.e[5],this.e[7]),edgeRight=Math.max(this.e[6],this.e[8]);
      const edge=this.strict?Math.max(this.e[11],this.e[12]):best===3?edgeLeft:best===4?edgeRight:Math.min(edgeLeft,edgeRight);
      this.frame(this.e[best],neighbor,edge,Math.sqrt(energy/this.n),this.cfg.hz+this.offsets[best]);
    }
  }
  frame(level,side,edge,rms,hz){
    const t=this.block++*this.ms;
    // Compare the narrow tone against nearby bins, not overall loudness.
    // Nearby broadband noise sets the floor; sustained tones elsewhere do not.
    const spectral=level>side*(this.key?1.65:3.05) && level>edge*(this.strict?(this.key?.98:1.11):(this.key?1.0:1.16));
    if(this.block===1)this.noise=side;
    this.noise=this.noise*.90+side*.10;
    this.peak=Math.max(this.peak*.965,spectral&&level>side*2.35?level:0);
    this.rawPeak=Math.max(this.rawPeak*.90,rms);
    const abs=this.auto?.000065:this.floor;
    const gate=Math.max(abs,this.noise*(this.key?1.40:2.25),this.peak*(this.key?.33:.47));
    const on=spectral && level>gate;
    if(on){this.heard=t;this.lastHz=hz;}
    this.candidate=on===this.key?0:this.candidate+1;
    if(this.candidate>=3){
      const at=t-2*this.ms; this.key=on;this.candidate=0;
      if(on){
        if(this.lastOff>=0){
          const gap=at-this.lastOff;
          if(gap>=this.letterGap())this.flush();
          else if(this.strict&&this.pattern&&(gap<this.dot*.25||gap>this.dot*1.90))this.bad=true;
          if(this.have && gap>=this.groupGap())this.words=true;
        }
        this.onAt=at;
      }else{
        const duration=at-this.onAt;
        const ratio=duration/this.dot;
        const valid=this.strict?((ratio>=.59&&ratio<=1.53)||(ratio>=2.40&&ratio<=3.69)):(ratio>=.51&&ratio<=5);
        if(valid){
          const dash=duration>=this.dot*1.96;
          this.pattern+=dash?'-':'.';
          if(this.cfg.adapt){
            const candidate=duration/(dash?3:1);
            if(candidate>this.dot*.57 && candidate<this.dot*1.55)
              this.dot=Math.max(this.cfg.dot*(this.strict?.84:.56),Math.min(this.cfg.dot*(this.strict?1.16:1.70),this.dot*.94+candidate*.06));
          }
          this.emit({type:'code',code:this.pattern});
        }else if(this.strict){
          if(this.pattern)this.bad=true;
          this.emit({type:'code',code:''});
        }else if(duration>this.dot*5){
          this.flush(); this.emit({type:'code',code:''});
        }
        this.lastOff=at;
      }
    }
    if(!this.key&&!this.candidate&&this.lastOff>=0&&t-this.lastOff>=this.letterGap())this.flush();
    if(this.block%8===0)this.emit({type:'meter',at:t,level,raw:this.rawPeak,gate,key:this.key,dot:this.dot,hz:this.lastHz||0,recent:this.lastHz&&t-this.heard<1200});
  }
  letterGap(){return this.cfg.profile==='device'? Math.max(this.dot*2.15,this.cfg.letter) : this.dot*2.2;}
  groupGap(){return this.cfg.profile==='device'? Math.max(this.letterGap()+this.dot,this.cfg.group) : this.dot*5.7;}
  flush(){
    if(!this.pattern){this.bad=false;return;}
    const found=(MAP[this.cfg.lang]||MAP.ru)[this.pattern];
    if(this.strict&&(!found||this.bad)){
      this.pattern='';this.bad=false;this.emit({type:'code',code:''});return;
    }
    const letter=found||'�';
    this.emit({type:'letter',at:this.block*this.ms,letter,code:this.pattern,space:this.words});
    this.have=true;this.words=false;this.pattern='';
  }
}
function makeDemo(cfg){
  const rate=16000, steps=[], byChar=Object.fromEntries(Object.entries(MAP[cfg.lang]).map(([code,letter])=>[letter,code]));
  const wait=(ms)=>steps.push([ms,0]);
  wait(180);
  const words=(cfg.radiogram&&cfg.lang==='ru'?'ЖЖЖ= АБВГД ЕЗИЙК ЛМНОП РСТУФ':cfg.lang==='ru'?'ПРИВЕТ МИР':'HELLO 123').split(' ');
  for(const [w,word] of words.entries()){
    if(w)wait(cfg.profile==='device'?Math.max(cfg.group+100,DEVICE_PROFILE.interGroup):cfg.dot*7);
    for(const [i,letter] of Array.from(word).entries()){
      if(i)wait(cfg.profile==='device'?Math.max(cfg.letter+110,DEVICE_PROFILE.interChar):cfg.dot*3);
      for(const [j,key] of Array.from(byChar[letter]).entries()){
        if(j)wait(cfg.dot);
        steps.push([cfg.dot*(key==='-'?3:1),1]);
      }
    }
  }
  wait(cfg.profile==='device'?Math.max(cfg.letter+200,900):cfg.dot*4.2);
  let length=0; const frames=steps.map(([ms,on])=>[Math.round(ms*rate/1000),on]);
  for(const [n] of frames)length+=n;
  const pcm=new Float32Array(length);let off=0;
  for(const [n,on] of frames){
    for(let i=0;i<n;i++)pcm[off+i]=(on?.16*Math.min(1,i/65,(n-1-i)/65)*(Math.sin(2*Math.PI*cfg.hz*i/rate)+.27*Math.sin(4*Math.PI*cfg.hz*i/rate)):0)
      +.003*Math.sin((off+i)*.232)+.002*Math.sin((off+i)*.975);
    off+=n;
  }
  return {rate,pcm,expected:words.slice(cfg.radiogram&&cfg.lang==='ru'?1:0).join(' ')};
}
if(typeof AudioWorkletProcessor!=='undefined'){
  registerProcessor('morse-listener',class extends AudioWorkletProcessor{
    constructor(options){super();this.decoder=new MorseDecoder(sampleRate,options.processorOptions,x=>this.port.postMessage(x));}
    process(inputs,outputs){for(const output of outputs)for(const ch of output)ch.fill(0);const channel=inputs[0]?.[0];if(channel)this.decoder.feed(channel);return true;}
  });
}
if(typeof module!=='undefined')module.exports={MorseDecoder,makeDemo,MAP,DEVICE_PROFILE,Radiogram};
