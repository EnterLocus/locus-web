import { rainRate, type Stereo } from './rainField';

/** The listener can cross a doorway or
 * change seats without restarting the pattern or jumping between mixes. */
export class Rain {
  private worker: Worker | undefined;
  private buffers: AudioBuffer[] = [];
  private sources: AudioBufferSourceNode[] = [];
  private readonly filter: BiquadFilterNode;
  private readonly levels: GainNode[];
  private amount = 0;
  private shelter = 0;

  constructor(private ctx: AudioContext, output: AudioNode) {
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = -4;
    this.filter.connect(output);
    this.levels = [ctx.createGain(),ctx.createGain(),ctx.createGain()];
    for (const node of this.levels) {
      node.gain.value = 0;
      node.connect(this.filter);
    }
    this.worker = new Worker(new URL('./rain.worker.ts',import.meta.url), {type:'module'});
    this.worker.onmessage = ({data}: MessageEvent<Stereo[]>) => {
      this.worker?.terminate();
      this.worker = undefined;
      this.buffers = data.map(([l,r]) => {
        const b=ctx.createBuffer(2,l.length,rainRate);
        b.copyToChannel(l,0); b.copyToChannel(r,1);
        return b;
      });
      if (this.amount) this.start();
    };
  }

  private start() {
    this.sources = this.buffers.map((buffer,i) => {
      const source = this.ctx.createBufferSource();
      source.loop=true;
      source.buffer=buffer;
      source.connect(this.levels[i]);
      source.start(0,this.ctx.currentTime%buffer.duration);
      return source;
    });
    this.setMix();
  }

  private setMix() {
    const now=this.ctx.currentTime;
    const a=this.amount;
    // With a light passing shower leave space between the nearest drops.
    // Gradually blend in the dense chatter as rainfall becomes continuous.
    const near=.98-.21*this.shelter;
    const dense=Math.min(1,Math.max(0,(a-.14)/.66));
    const gains=[(.041+.48*a)*(.99-.19*this.shelter),
      (.41+.094*a)*near,Math.sqrt(dense)*(.184+.52*a)*near];
    for (const [i,node] of this.levels.entries()) {
      node.gain.setTargetAtTime(a ? gains[i] : 0,now,a ? .37 : .17);
    }
    this.filter.frequency.setTargetAtTime(8300-3690*this.shelter,now,.41);
  }

  set(amount: number, shelter: number) {
    if (this.amount===amount && this.shelter===shelter) return;
    this.amount=amount;
    this.shelter=shelter;
    if (!this.sources.length && amount && this.buffers.length) this.start();
    else if (this.sources.length) {
      this.setMix();
      if (!amount) {
        // Let all layers decay under their own gain nodes. A new storm
        // can begin during this fade without bringing back the old voices.
        for (const [i,source] of this.sources.entries()) {
          const old=this.levels[i];
          source.onended=()=>{source.disconnect();old.disconnect();};
          source.stop(this.ctx.currentTime+1.3);
          const next=this.ctx.createGain();
          next.gain.value=0;
          next.connect(this.filter);
          this.levels[i]=next;
        }
        this.sources=[];
      }
    }
  }

  dispose() {
    this.worker?.terminate();
    for (const source of this.sources) source.stop();
    this.filter.disconnect();
    this.buffers=[];
  }
}
