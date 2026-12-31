import { fireworkScore, relativeTime, type Break } from '../core/fireworks';
import {sampleRate, voices, type Sound} from './pyroField';

interface Event {
  shell: Break;
  time: number;
  kind: Sound;
  level: number;
  x: number;
  count: number;
}

// Keep the attack on the visible break. Distance colours the report and
// its reflections without a second, late "pop" when another shell is lit.
// Simultaneous clusters share a voice centred on their firing positions.
function cues(): Event[] {
  const events: Event[]=[];
  const spacing = {lift: .43, fan: .43, break: .24, glitter: 1.75};
  for (const shell of fireworkScore) {
    const {time,x,height,radius,distance,form,flight} = shell;
    const pressure = Math.min(1.06, radius/150)*500/Math.hypot(x,height,distance);
    function add(kind:Sound, at:number, level:number) {
      events.push({shell,time:at,kind,level,x,count:1});
    }
    if (form==='mineWall' || form==='cometWall') {
      add('fan',time-flight,form==='mineWall' ? .19 : .13);
    } else {
      add('lift',time-flight,.14*pressure);
      add('break',time,(radius>200 ? .93 : radius<100 ? .49 : .72)*pressure);
      if (form==='brocade'||form==='willow'||form==='palm'||form==='senrin') {
        // Let the listener hear the last embers of a hanging shell
        // without a continuous rattle under the next salvo.
        add('glitter',time+.96+(shell.seed%29)*.006,.17*pressure);
      }
    }
  }
  const result: Event[]=[];
  const last: Partial<Record<Sound,Event>>={};
  for (const cue of events.sort((a,b)=>a.time-b.time)) {
    const earlier=last[cue.kind];
    if (earlier && cue.time-earlier.time < spacing[cue.kind]) {
      earlier.x += (cue.x-earlier.x)/++earlier.count;
      earlier.level=Math.max(earlier.level,cue.level);
    } else {
      last[cue.kind]=cue;
      result.push(cue);
    }
  }
  // Avoid a second hard transient when the lower tier and crown coincide.
  const breaks=result.filter(c=>c.kind==='break');
  return result.filter(c=>c.kind==='break'||c.kind==='glitter'||
    !breaks.some(b=>Math.abs(relativeTime(c.time,b.time))<.13));
}
export const fireworkCues=cues();

/** Advance against the same phase as the shader, with no background
 * timers. A seek, suspension or pause cannot flush an old volley. */
export class FireworkSound {
  private readonly buffers=new Map<Sound,AudioBuffer[]>();
  private readonly worker:Worker;
  private readonly voices=new Map<AudioBufferSourceNode,GainNode>();
  private last:number|null=null;
  constructor(private ctx:AudioContext,private output:AudioNode){
    this.worker=new Worker(new URL('./firework.worker.ts',import.meta.url),{type:'module'});
    this.worker.onmessage=({data}:{data:{kind:Sound, samples:Float32Array<ArrayBuffer>[]}})=>{
      this.buffers.set(data.kind,data.samples.map(samples=>{
        const clip=ctx.createBuffer(1,samples.length,sampleRate);
        clip.copyToChannel(samples,0);
        return clip;
      }));
      if(this.buffers.size===Object.keys(voices).length)this.worker.terminate();
    };
  }

  dispose() {
    this.stop();
    this.worker.terminate();
    this.buffers.clear();
  }

  private lead = 0;

  update(seconds:number,yaw:number) {
    if (this.last === null) {
      // Compensate for a bounded output buffer once per playback segment.
      // Microscopic changes to the reported latency cannot retrigger cues.
      this.lead = Math.min(.085,(this.ctx.outputLatency || 0)+(this.ctx.baseLatency || 0));
    }
    const dt = this.last === null ? 0 : relativeTime(seconds,this.last);
    if (dt<0 || dt>=.24) this.stop();
    const before = this.last === null ? seconds-.028 : this.last+this.lead;
    const boundary = seconds+this.lead;
    for (const cue of fireworkCues) {
      if (relativeTime(before,cue.time)<0 && relativeTime(boundary,cue.time)>=0)
        this.play(cue,yaw);
    }
    this.last=seconds;
  }

  private play(cue:Event,yaw:number){
    // Reserve space for the crown even when the lower tiers are dense.
    if(this.voices.size>=(cue.kind==='break'?24:19))return;
    const b=cue.shell, c=this.ctx;
    const bank=this.buffers.get(cue.kind);
    if(!bank)return;
    const index=cue.kind==='break' ?
      (b.radius<100 ? b.seed%3 : 3+b.seed%4) :
      b.seed%bank.length;
    const clip=bank[index];
    const source=c.createBufferSource();
    source.buffer=clip;
    source.playbackRate.value=.94+((b.seed*79)%23)*.005+(b.radius>200 ? -.046 : 0);
    const level=c.createGain(), panner=c.createPanner();
    level.gain.value=cue.level;
    panner.distanceModel='inverse';
    panner.rolloffFactor=0;
    const dx=cue.kind==='lift'?cue.x*.78:cue.x;
    const x=dx*Math.cos(yaw)-b.distance*Math.sin(yaw);
    const z=-dx*Math.sin(yaw)-b.distance*Math.cos(yaw);
    panner.positionX.value=x;
    panner.positionY.value=cue.kind==='lift'||cue.kind==='fan'?2:b.height;
    panner.positionZ.value=z;
    source.connect(level).connect(panner).connect(this.output);
    this.voices.set(source,level);
    source.onended=()=>{
      this.voices.delete(source);
      source.disconnect();level.disconnect();panner.disconnect();
    };
    source.start();
  }

  stop(){
    if(this.last===null)return;
    this.last=null;
    const now=this.ctx.currentTime;
    for(const [voice,level] of this.voices){
      level.gain.setTargetAtTime(0,now,.026);
      voice.stop(now+.14);
    }
    this.voices.clear();
  }
}
