import { describe, expect, it } from 'vitest';
import { ViewportBudget } from '../src/xr/ViewportBudget';

function headset(rate = 72) {
  const budget = new ViewportBudget();
  const left:number[]=[], right:number[]=[];
  const session = {frameRate:rate,visibilityState:'visible'};
  const views = [
    { recommendedViewportScale:1, requestViewportScale:(value:number)=>left.push(value) },
    { recommendedViewportScale:1, requestViewportScale:(value:number)=>right.push(value) },
  ];
  const frame = {session,getViewerPose:()=>({views})} as unknown as XRFrame;
  const space = {} as XRReferenceSpace;
  let now=0;
  function run(seconds:number, fps:number, busy=false, fixed=false) {
    for(let i=0;i<seconds*fps;i++){
      now+=1000/fps;
      budget.update(now,frame,space,busy,fixed);
    }
  }
  return {budget,session,views,left,right,run};
}

describe('Stereo viewport requests',()=>{
  it('leaves both eyes alone through a stall, loading, hidden frames and a stable 90 Hz',()=>{
    const {session,left,right,run}=headset(90);
    run(1,90);
    run(1/8,8);
    run(2,30,true);
    session.visibilityState='visible-blurred';
    run(2,30);
    session.visibilityState='visible';
    run(3,90);
    expect(left).toEqual([]);
    expect(right).toEqual([]);
  });
  it('reduces both eyes in small steps, recovers slowly, backs off after an unsuccessful recovery',()=>{
    const {budget,left,right,run}=headset();
    run(4,36);
    expect(left).toEqual([.92,.84,.76]);
    run(5,72);
    expect(budget.requested).toBe(.76);
    run(5,72);
    expect(budget.requested).toBe(.84);
    run(1.35,36);
    run(14,72);
    expect(left).toEqual([.92,.84,.76,.84,.76]);
    expect(right).toEqual(left);
    budget.reset();
    expect(budget.requested).toBe(1);
  });
  it('reserves the smallest viewport for consecutive severe misses or runtime advice',()=>{
    const {budget,left,right,run,views}=headset();
    run(4,36);
    expect(budget.requested).toBe(.76);
    run(.25,36,true);
    run(1.1,36);
    expect(budget.requested).toBe(.76);
    run(1.1,36);
    expect(left).toEqual([.92,.84,.76,.68]);
    run(10,72);
    expect(budget.requested).toBe(.76);
    views[1].recommendedViewportScale=.68;
    run(1.1,72);
    expect(budget.requested).toBe(.68);
    expect(right).toEqual(left);
  });
  it('uses the more constrained eye without chasing small fluctuations',()=>{
    const {views,left,right,run}=headset();
    views[0].recommendedViewportScale=.83;
    run(3,72);
    views[0].recommendedViewportScale=.86;
    run(10,72);
    expect(left).toEqual([.92,.84]);
    expect(right).toEqual(left);
    run(2,36,false,true);
    expect(left).toEqual([.92,.84,1]);
    expect(right).toEqual(left);
  });
  it('does not resize a single eye or fail rendering on unsupported runtimes',()=>{
    const {views,budget,left,run}=headset();
    Reflect.deleteProperty(views[1],'requestViewportScale');
    run(2,36);
    expect(left).toEqual([]);
    budget.reset();
    views[1].requestViewportScale=()=>{throw new Error('session closing');};
    run(2,36);
    expect(left).toEqual([.92,1]);
    expect(budget.requested).toBe(1);
  });
});
