// The swapchain and the projection stay fixed for the session. Ask the
// browser to use a smaller viewport only after repeated missed frames.
// A request made after Three queried the viewport applies on a later
// getViewport(), never halfway through a stereo pair.
const steps = [1, .92, .84, .76, .68] as const;

export class ViewportBudget {
  private last = NaN;
  private start = 0;
  private frames = 0;
  private slow = 0;
  private stable = 0;
  private severe = 0;
  private level = 0;
  private raisedAt = -Infinity;
  private holdUntil = 0;
  private disabled = false;

  get requested() { return steps[this.level]; }

  reset() {
    this.last = NaN;
    this.level = this.holdUntil = this.severe = this.stable = 0;
    this.raisedAt = -Infinity;
    this.disabled = false;
  }

  private begin(now: number) {
    this.start = this.last = now;
    this.frames = this.slow = 0;
  }

  update(now: number, frame: XRFrame, space: XRReferenceSpace | null, busy: boolean, fixed=false) {
    if (this.disabled || (fixed && !this.level)) return;
    const dt = now-this.last;
    const { session } = frame;
    if (busy || !space || (session.visibilityState && session.visibilityState !== 'visible') ||
        !(dt>0 && dt<110)) {
      this.begin(now);
      this.severe = this.stable = 0;
      return;
    }
    const hz = session.frameRate || 60;
    this.last = now;
    this.frames++;
    if (dt*hz>1450) this.slow++;
    if (!fixed && now-this.start<950) return;

    const missed = this.slow/this.frames;
    this.begin(now);
    try {
      const views = frame.getViewerPose(space)?.views;
      if (!views?.length) return;
      let preferred = 1;
      for (const v of views) {
        if (typeof v.requestViewportScale!=='function') {
          this.disabled=true;
          return;
        }
        const advised = v.recommendedViewportScale;
        if (advised && advised>0) preferred=Math.min(preferred,advised);
      }

      // Keep text and fine details sharp through short bursts of load.
      // The final step is reserved for sustained misses at 76% or a
      // lower recommendation from the runtime.
      this.severe = !fixed && this.requested===.76 && missed>.2 ? this.severe+1 : 0;
      let next = this.level;
      if (fixed) next=0;
      else if (missed>.10 || preferred < this.requested-.05) {
        if (this.requested===.76 && this.severe<2 && preferred>=.71) {
          this.stable=0;
          return;
        }
        next = Math.min(steps.length-1, this.level+1);
        this.stable = 0;
        // A recovery step that immediately missed cadence was premature.
        // Leave the new resolution alone before trying it again.
        if (now-this.raisedAt<3000) this.holdUntil=now+30000;
      } else {
        this.stable = missed<.025 ? this.stable+1 : 0;
        if (this.stable>=9 && next && now>=this.holdUntil && preferred>=steps[next-1]-.02) {
          next--;
          this.raisedAt=now;
          this.stable=0;
        }
      }
      if (next===this.level) return;
      for (let i=0;i<views.length;i++) {
        try {
          views[i].requestViewportScale(steps[next]);
        } catch {
          this.disabled=true;
          for (let j=0;j<i;j++) views[j].requestViewportScale(this.requested);
          return;
        }
      }
      this.level=next;
    } catch {
      // The session may lose tracking or end before the next viewport.
      this.disabled=true;
    }
  }
}
