import * as THREE from 'three';

export function highBanks(toe: Float32Array, heights: Float32Array) {
  const n=toe.length;
  // Grow a beach only under a continuous bank of high ground. A chain
  // of low rocks gets clear water, with no dry fill between boulders.
  const high=new Uint8Array(n);
  for (let i=0;i<n;i++) {
    if (!toe[i] || heights[i]<1.25 || high[i]) continue;
    for(const sign of [-1,1]) {
      for(let j=1;j<=n;j++) {
        const k=(i+sign*j+n)%n;
        if(!toe[k] || high[k]) break;
        high[k]=1;
      }
    }
    high[i]=1;
  }
  return high;
}

/**
 * Fit a shallow beach and an upright crown to the survey. A crown's
 * base and tip share the same radial depth. Independent depth samples
 * there would shear every tree as the visitor moves off axis.
 */
export function gradeCoast(geometry: THREE.BufferGeometry, eye?: number) {
  const p=geometry.getAttribute('position');
  if (!p) return;
  const bins=1024, span=bins/(2*Math.PI);
  const samples=Array.from({length:bins},()=>[] as number[]);
  const sample=(x:number,z:number)=>Math.atan2(x,-z)*span + bins;
  for(let i=0;i<p.count;i++){
    if (p.getY(i)>.012) continue;
    const x=p.getX(i), z=p.getZ(i), r=Math.hypot(x,z);
    const k=Math.round(sample(x,z))%bins;
    samples[k].push(r);
  }
  // Use the more distant of the middle two. When a rock shares a
  // bearing with a beach, fitting the gap between them would move both.
  const median = samples.map(group=>group.sort((a,b)=>a-b)[group.length>>1]);
  const profile=new Float32Array(bins);
  for(let i=0;i<bins;i++){
    let weight=0, sum=0;
    for(let j=-9;j<=9;j++){
      const k=(i+j+bins)%bins;
      if(!median[k]) continue;
      const w=Math.exp(-j*j/31.);
      weight+=w;
      sum+=w*median[k];
    }
    // Do not connect an offshore rock to the near end of the sand.
    if (weight>.16 && (median[i] || median[(i+bins-1)%bins] ||
       median[(i+1)%bins] || median[(i+2)%bins] || median[(i+bins-2)%bins])) profile[i]=sum/weight;
  }
  const toe = eye ? fairToe(profile) : profile;
  // A detached shoal is only a few handspans high. Its top cannot
  // use the several metres of depth reserved for an inland tree line.
  // Measure the tallest projected point of each connected bank first.
  const extent = new Float32Array(bins);
  if (eye) {
    for (let i=0;i<p.count;i++){
      const x=p.getX(i), z=p.getZ(i);
      const k=Math.round(sample(x,z))%bins;
      if (!toe[k]) continue;
      const range=Math.max(.02,Math.hypot(x,z));
      const high=toe[k]*((p.getY(i)-eye)/range+eye/profile[k]);
      extent[k]=Math.max(extent[k],high);
    }
  }
  const high=highBanks(toe,extent);
  const heights = new Float32Array(bins);
  for(let i=0;i<p.count;i++){
    const y=p.getY(i);
    const x=p.getX(i),z=p.getZ(i),r=Math.hypot(x,z);
    const u=sample(x,z),k=Math.floor(u);
    const a=profile[k%bins], b=profile[(k+1)%bins];
    if (!a || !b || r<2.) continue;
    const d=THREE.MathUtils.lerp(a,b,u-k);
    if (eye && eye>0 && r>.77*d) {
      const foot = THREE.MathUtils.lerp(toe[k%bins],toe[(k+1)%bins],u-k);
      // Grade against the measured beach angle. The horizon and top of
      // every palm retain the source ray, even when a distant spit has to
      // be shortened. Keep surveyed water contacts at sea level.
      const e = (y-eye)/r + eye/d;
      const apron = THREE.MathUtils.smoothstep(e*d,0,1.12);
      const clear = high[k%bins] ? 4.8*(.22+.78*THREE.MathUtils.smoothstep(foot/d,.49,.99))
        : .22+.36*extent[k%bins];
      const depth = foot + clear*apron;
      const elevation = THREE.MathUtils.lerp(foot*e, eye+(y-eye)*depth/r, apron);
      heights[Math.round(u)%bins] = Math.max(heights[Math.round(u)%bins], elevation);
      p.setXYZ(i,x*depth/r,elevation,z*depth/r);
    } else {
      const mix=(1-THREE.MathUtils.smoothstep(Math.abs(r-d)/r,.095,.25))*
        (1-THREE.MathUtils.smoothstep(y,.09,.46));
      const s=THREE.MathUtils.lerp(1,(d+y*2.7)/r,mix);
      p.setXYZ(i,x*s,y,z*s);
    }
  }
  geometry.computeBoundingSphere();
  return {toe, heights};
}

/** A few pixels of error near the horizon put the waterline tens of
 * metres too far away. Limit the gradient of log range per radian and
 * smooth curvature on the connected arcs only. */
function fairToe(profile: Float32Array) {
  const n = profile.length;
  const run = profile.slice();
  const gradient = Math.exp(.62*2*Math.PI/n);
  for (const sign of [-1,1]) {
    for (let j=0; j<2*n; ++j) {
      const k=(sign*j + 2*n)%n;
      const last = run[(k+n-sign)%n];
      if (last) run[k]=Math.min(run[k],last*gradient);
    }
  }
  return run.map((d,i)=>{
    if(!d) return 0;
    let sum=d, weight=1;
    for (const sign of [-1,1]) {
      for(let j=1;j<=17;j++) {
        const r=run[(i+n+j*sign)%n];
        if (!r) break;
        const w=Math.exp(-j*j/86);
        sum+=r*w;
        weight+=w;
      }
    }
    return sum/weight;
  });
}

/** Keep translations near the capture eye one-to-one. Beyond the valid
 * parallax baseline, ease asymptotically to a fraction of the nearest
 * contact. Only move the distant proxy, never the real waves or beach.
 * Use the rig centre so stereo separation and head rotations stay intact. */
export function coastParallax(land: THREE.Object3D, yaw: number) {
  const origin=land.position.clone();
  const c=Math.cos(yaw), s=Math.sin(yaw);
  let radius=Infinity;
  land.traverse((obj)=>{
    if (!(obj instanceof THREE.Mesh)) return;
    const p=obj.geometry.getAttribute('position');
    for(let i=0;i<p.count;i++){
      if (p.getY(i)<=.02) radius=Math.min(radius,Math.hypot(p.getX(i),p.getZ(i)));
    }
  });
  return (eye:THREE.Vector3)=>{
    const x=c*eye.x-s*eye.z-origin.x, z=s*eye.x+c*eye.z-origin.z;
    const r=Math.hypot(x,z);
    const near=radius*.16;
    const k=r>near && near>0 ? 1-(near+near*1.65*Math.tanh((r-near)/(1.65*near)))/r : 0;
    land.position.x=origin.x+x*k;
    land.position.z=origin.z+z*k;
  };
}
