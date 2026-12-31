import * as THREE from 'three';

/** Fit a column of the original land atlas to each occupied bearing. The
 * survey can straddle the panorama seam, have gaps and contain separate
 * shoals. Do not project the outermost palm all the way to the horizon. */
export function islandColumns(surface: THREE.BufferGeometry, toe: Float32Array) {
  const n=toe.length, p=surface.getAttribute('position'), uv=surface.getAttribute('uv');
  if (!uv || !p || !n) return;
  const count=new Uint32Array(n), top=new Float32Array(n);
  const sum=new Float64Array(n*6);
  for(let i=0;i<p.count;i++) {
    const x=p.getX(i), z=p.getZ(i), y=p.getY(i);
    const k=Math.round(n*(1+Math.atan2(x,-z)/(2*Math.PI)))%n;
    if (!toe[k] || y<0 || Math.hypot(x,z)<.84*toe[k]) continue;
    const j=6*k, u=uv.getX(i), v=uv.getY(i);
    ++count[k];
    top[k]=Math.max(top[k],y);
    sum[j]+=y; sum[j+1]+=y*y;
    sum[j+2]+=u; sum[j+3]+=u*y;
    sum[j+4]+=v; sum[j+5]+=v*y;
  }
  const radii: number[]=[];
  const data=new Uint16Array(8*n);
  const half=THREE.DataUtils.toHalfFloat;
  for (let k=0;k<n;k++){
    if (count[k]<2 || top[k]<.08) continue;
    const j=k*6, m=1/count[k], h=sum[j]*m;
    // Least-squares atlas coordinates s(y), t(y) retain the local
    // vertical scale even where the shore has been graded for parallax.
    const variance=sum[j+1]*m-h*h;
    if (variance<.0001) continue;
    const u=sum[j+2]*m, v=sum[j+4]*m;
    const du=(sum[j+3]*m-h*u)/variance, dv=(sum[j+5]*m-h*v)/variance;
    if (Math.abs(du)>.05 || Math.abs(dv)>.75) continue;
    const r=4*k;
    data[r]=half(toe[k]);
    data[r+1]=half(top[k]);
    data[r+2]=half(u-du*h);
    data[r+3]=half(v-dv*h);
    data[r+4*n]=half(du);
    data[r+4*n+1]=half(dv);
    if (top[k]>1) radii.push(toe[k]);
  }
  if (!radii.length) return;
  radii.sort((a,b)=>a-b);
  // Linear texture sampling also runs across an occupied/empty pair.
  // Hold range, UV and gradients constant in the one-bin gutter and fade
  // only silhouette height. A lerp towards zero range otherwise invents
  // a thin, brightly reflecting spit running from the island to the eye.
  for(let k=0;k<n;k++) {
    if (data[4*k+1]) continue;
    const a=(k+n-1)%n, b=(k+1)%n;
    const near=data[4*a+1] ? a : b;
    if(!data[4*near+1]) continue;
    data[4*k]=data[4*near];
    data[4*k+2]=data[4*near+2];
    data[4*k+3]=data[4*near+3];
    data[4*(n+k)]=data[4*(n+near)];
    data[4*(n+k)+1]=data[4*(n+near)+1];
  }
  // The first cylindrical hit only seeds the parallax correction.
  // A ray just outside the silhouette on that cylinder may still strike
  // the island several bins away. Interpolate the search radius across
  // gaps, never the visible height or atlas coordinates. Resolve opacity
  // against the actual second hit and feather narrow tips on both sides.
  const reach=Math.min(n,20);
  for(let i=0;i<n;i++) {
    let weight=0, average=0, coverage=0;
    for(let d=-reach;d<=reach;d++) {
      const k=(i+n+d)%n;
      if(!data[4*k+1]) continue;
      const f=1/(1+.56*d*d);
      weight+=f;
      average+=f*(toe[k]+3.6*THREE.MathUtils.smoothstep(top[k],.1,2.4));
      coverage+=Math.max(0,6-Math.abs(d));
    }
    data[4*(n+i)+2]=weight ? half(average/weight) : 0;
    data[4*(n+i)+3]=half(THREE.MathUtils.smoothstep(coverage/36,.28,1));
  }
  const columns=new THREE.DataTexture(data,n,2,THREE.RGBAFormat,THREE.HalfFloatType);
  columns.name='Island profile';
  columns.wrapS=THREE.RepeatWrapping;
  columns.magFilter=columns.minFilter=THREE.LinearFilter;
  columns.needsUpdate=true;
  return {columns, radius:radii[radii.length>>1]};
}

export const islandReflection = /* glsl */ `
  #ifdef ISLAND_REFLECTION
    uniform sampler2D uIslandProfile, uIslandAtlas;
    uniform float uCrownRadius, uTideY;
    // Positive root of the intersection with a cylindrical section.
    // Solve once for a bearing, then refine with the local strand line.
    float distanceToCrown(float radius,float b,float r2) {
      return sqrt(max(0.,b*b + radius*radius-r2)) - b;
    }
    float bearing(vec2 p) {
      return atan(p.x,-p.y+1e-6)*.159154943 + .5/float(textureSize(uIslandProfile,0).x);
    }
    vec3 mirrorIsland(vec3 sky,vec3 surface,vec3 ray,vec3 tint,float blur) {
      float c=uBankPose.z, s=uBankPose.w;
      mat2 local=mat2(c,s,-s,c);
      vec2 p=local*(surface.xz-uBankPose.xy);
      float r2=dot(p,p);
      float inv=1./max(.1,length(ray.xz));
      vec2 dir=local*ray.xz*inv;
      float b=dot(p,dir);
      float t=distanceToCrown(uCrownRadius,b,r2);
      if(t<.015 || ray.y*inv*t>16.) return sky;
      float az=bearing(p+t*dir);
      float radius=textureLod(uIslandProfile,vec2(az,.75),0.).z;
      if(radius<.01) return sky;
      float reach=distanceToCrown(radius,b,r2);
      float u=bearing(p+reach*dir);
      vec4 data=textureLod(uIslandProfile,vec2(u,.25),0.);
      float y=surface.y-uTideY+ray.y*reach*inv;
      float aa=.064+reach*.012;
      float opacity=smoothstep(-aa,aa,y)*(1.-smoothstep(data.y-aa,data.y+aa,y));
      opacity*=smoothstep(.025,.26,data.y)*smoothstep(.025,.4,reach);
      opacity*=1.-smoothstep(1.1,6.,abs(length(p+reach*dir)-data.x-min(data.y,3.6)));
      if(opacity<=0.) return sky;
      vec4 fit=textureLod(uIslandProfile,vec2(u,.75),0.);
      opacity*=fit.w;
      vec2 uv=data.zw+fit.xy*clamp(y,0.,data.y);
      vec3 land=textureLod(uIslandAtlas,uv,blur).rgb*tint;
      return mix(sky,land,opacity);
    }
  #endif
`;
