/* Streaming narrow-band Morse detector, shared by microphone, file and demo. */
const RU={'.-':'А','-...':'Б','.--':'В','--.':'Г','-..':'Д','.':'Е','...-':'Ж','--..':'З','..':'И','.---':'Й','-.-':'К','.-..':'Л','--':'М','-.':'Н','---':'О','.--.':'П','.-.':'Р','...':'С','-':'Т','..-':'У','..-.':'Ф','....':'Х','-.-.':'Ц','---.':'Ч','----':'Ш','--.-':'Щ','--.--':'Ъ','-.--':'Ы','-..-':'Ь','..-..':'Э','..--':'Ю','.-.-':'Я'};
const EN={'.-':'A','-...':'B','-.-.':'C','-..':'D','.':'E','..-.':'F','--.':'G','....':'H','..':'I','.---':'J','-.-':'K','.-..':'L','--':'M','-.':'N','---':'O','.--.':'P','--.-':'Q','.-.':'R','...':'S','-':'T','..-':'U','...-':'V','.--':'W','-..-':'X','-.--':'Y','--..':'Z'};
const NUM={'-----':'0','.----':'1','..---':'2','...--':'3','....-':'4','.....':'5','-....':'6','--...':'7','---..':'8','----.':'9'};
const MARK={'-...-':'=','.-.-.-':'.','--..--':',','..--..':'?','-..-.':'/'};
const MAP={ru:{...RU,...NUM,...MARK},en:{...EN,...NUM,...MARK}};
class MorseDecoder {
  constructor(rate,settings,emit){
    this.cfg=settings; this.emit=emit; this.n=Math.round(rate*.015); this.ms=1000*this.n/rate;
    this.freq=[0,-35,35,-70,70,-155,155,-235,235].map(offset=>2*Math.cos(2*Math.PI*(settings.hz+offset)/rate));
    this.v=new Float64Array(this.freq.length); this.prev=new Float64Array(this.freq.length); this.pos=0; this.block=0; this.energy=0;
    this.key=false; this.candidate=0; this.onAt=0; this.lastOff=-1; this.pattern=''; this.words=false; this.have=false;
    this.dot=settings.dot; this.auto=settings.auto!==false; this.floor=10**(settings.threshold/20); this.peak=0; this.noise=0; this.rawPeak=0; this.heard=0;
  }
  feed(pcm){
    for(let i=0;i<pcm.length;i++){
      const s=pcm[i]; this.energy+=s*s;
      for(let j=0;j<this.freq.length;j++){let v=s+this.freq[j]*this.v[j]-this.prev[j];this.prev[j]=this.v[j];this.v[j]=v;}
      if(++this.pos===this.n){
        let e=[]; for(let j=0;j<this.freq.length;j++)e.push(Math.sqrt(Math.max(0,this.v[j]**2+this.prev[j]**2-this.freq[j]*this.v[j]*this.prev[j]))*Math.SQRT2/this.n);
        const level=Math.max(...e.slice(0,5)), side=Math.max(...e.slice(5));
        const best=e.indexOf(level);
        this.frame(level,side,Math.sqrt(this.energy/this.n),this.cfg.hz+[0,-35,35,-70,70][best]);
        this.pos=0; this.energy=0;this.v.fill(0);this.prev.fill(0);
      }
    }
  }
  frame(level,side,rms,hz){
    const t=this.block++*this.ms, narrow=level>side*(this.key?1.32:1.55) && level>rms*(this.key?.32:.40);
    if(this.block===1)this.noise=Math.min(level,.00018);
    if(!narrow || level<this.noise*2.7)this.noise=this.noise*.942+level*.058;
    else this.noise*=.998;
    if(this.auto)this.noise=Math.min(.008,this.noise);
    this.peak=Math.max(this.peak*.972,narrow?level:0);
    this.rawPeak=Math.max(this.rawPeak*.89,rms);
    const gate=this.auto?Math.max(.000085,this.noise*2.1,this.peak*.52):Math.max(this.floor,this.peak*.48);
    const on=narrow && level>gate*(this.key?.78:1);
    if(on){this.heard=t;this.lastHz=hz;}
    this.candidate=on===this.key?0:this.candidate+1;
    if(this.candidate>=2){
      const at=t-this.ms; this.key=on;this.candidate=0;
      if(on){
        if(this.lastOff>=0){
          const gap=at-this.lastOff;
          if(gap>=this.letterGap())this.flush();
          if(this.have && gap>=this.groupGap())this.words=true;
        }
        this.onAt=at;
      }else{
        const duration=at-this.onAt;
        if(duration>=this.dot*.40 && duration<=this.dot*5){
          const dash=duration>=this.dot*1.90;
          this.pattern+=dash?'-':'.';
          if(this.cfg.adapt){
            const candidate=duration/(dash?3:1);
            if(candidate>this.dot*.57 && candidate<this.dot*1.55)
              this.dot=Math.max(this.cfg.dot*.56,Math.min(this.cfg.dot*1.70,this.dot*.84+candidate*.16));
          }
          this.emit({type:'code',code:this.pattern});
        }else if(duration>this.dot*5){
          this.flush(); this.emit({type:'code',code:''});
        }
        this.lastOff=at;
      }
    }
    if(!this.key&&!this.candidate&&this.lastOff>=0&&t-this.lastOff>=this.letterGap())this.flush();
    if(this.block%4===0)this.emit({type:'meter',level,raw:this.rawPeak,gate,key:this.key,dot:this.dot,hz:this.lastHz||0,recent:this.lastHz&&t-this.heard<1200});
  }
  letterGap(){return this.cfg.profile==='device'? Math.max(this.dot*2.15,this.cfg.letter) : this.dot*2.2;}
  groupGap(){return this.cfg.profile==='device'? Math.max(this.letterGap()+this.dot,this.cfg.group) : this.dot*5.7;}
  flush(){
    if(!this.pattern)return;
    const letter=(MAP[this.cfg.lang]||MAP.ru)[this.pattern]||'�';
    this.emit({type:'letter',letter,code:this.pattern,space:this.words});
    this.have=true;this.words=false;this.pattern='';
  }
}
function makeDemo(cfg){
  const rate=16000, steps=[], byChar=Object.fromEntries(Object.entries(MAP[cfg.lang]).map(([code,letter])=>[letter,code]));
  const wait=(ms)=>steps.push([ms,0]);
  wait(180);
  const words=(cfg.lang==='ru'?'ПРИВЕТ МИР':'HELLO 123').split(' ');
  for(const [w,word] of words.entries()){
    if(w)wait(cfg.profile==='device'?Math.max(cfg.group+100,1285):cfg.dot*7);
    for(const [i,letter] of Array.from(word).entries()){
      if(i)wait(cfg.profile==='device'?Math.max(cfg.letter+110,770):cfg.dot*3);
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
  return {rate,pcm,expected:words.join(' ')};
}
if(typeof AudioWorkletProcessor!=='undefined'){
  registerProcessor('morse-listener',class extends AudioWorkletProcessor{
    constructor(options){super();this.decoder=new MorseDecoder(sampleRate,options.processorOptions,x=>this.port.postMessage(x));}
    process(inputs,outputs){for(const output of outputs)for(const ch of output)ch.fill(0);const channel=inputs[0]?.[0];if(channel)this.decoder.feed(channel);return true;}
  });
}
if(typeof module!=='undefined')module.exports={MorseDecoder,makeDemo,MAP};
