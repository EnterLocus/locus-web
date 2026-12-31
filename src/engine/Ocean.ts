import * as THREE from 'three';
import { seaSpectrumGLSL } from './SeaSpectrum';

/** Metres around the central play space have most of the vertices; the wings
 * reach the optical horizon. Both eyes draw the same fixed world grid. */
export function oceanGrid(radius: number, steps = 176): THREE.PlaneGeometry {
  const mesh = new THREE.PlaneGeometry(2,2,steps,steps);
  const p = mesh.getAttribute('position');
  const scale = (v: number) => 19*v + 43*v**7 + (radius - 62)*v**19;
  for (let i=0; i<p.count; i++) p.setXYZ(i,scale(p.getX(i)),0,scale(-p.getY(i)));
  mesh.computeBoundingSphere();
  mesh.boundingSphere!.radius += 1;
  return mesh;
}

export const nearSeaRadius = 24;

/**
 * Draw the opaque water before the sky. Keep one grid, one set of waves and
 * identical boundary vertices in both passes. The optical annulus and the
 * shoreline mask at grazing incidence still need the photographic backdrop.
 */
export function partitionSea(grid: THREE.PlaneGeometry, radius: number): number {
  const reach = Math.min(nearSeaRadius, radius * .18); // opticalHorizon starts at .19
  const positions = grid.getAttribute('position');
  const inside = new Uint8Array(positions.count);
  for (let i = 0; i < inside.length; i++) {
    const x = positions.getX(i), z = positions.getZ(i);
    inside[i] = +(x*x + z*z <= reach*reach);
  }
  const indices = grid.index!.array;
  const rim = indices.slice();
  let a = 0, b = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i], i1 = indices[i + 1], i2 = indices[i + 2];
    if (inside[i0] && inside[i1] && inside[i2]) {
      indices[a++] = i0; indices[a++] = i1; indices[a++] = i2;
    } else {
      rim[b++] = i0; rim[b++] = i1; rim[b++] = i2;
    }
  }
  indices.set(rim.subarray(0,b),a);
  grid.addGroup(0, a, 0);
  grid.addGroup(a, b, 1);
  return reach;
}

// The sum of the five wave amplitudes below is 2.553. Even at the most
// distant lifted crest V.y must exceed .008 in *each* eye. If the camera
// skims the surface use the regular, fully blended pass for the whole grid.
export function seaIsOpaque(
  world: THREE.Matrix4, reach: number, scale: number, eye: THREE.Vector3, stereo: THREE.ArrayCamera | null,
): boolean {
  const m = world.elements;
  if (Math.abs(m[5]-1) > 1e-7 || Math.abs(m[1])+Math.abs(m[9]) > 1e-7 ||
      Math.abs(m[0]*m[0]+m[2]*m[2]-1) + Math.abs(m[8]*m[8]+m[10]*m[10]-1) > 1e-6 ||
      Math.abs(m[0]*m[8]+m[2]*m[10]) > 1e-6) return false;
  const bound = 2.56 * Math.abs(scale);
  const eyes = stereo?.cameras;
  const count = eyes?.length || 1;
  for (let i = 0; i < count; i++) {
    const e = eyes?.[i]?.matrixWorld.elements;
    const x = (e?.[12] ?? eye.x)-m[12], y = (e?.[13] ?? eye.y)-m[13], z = (e?.[14] ?? eye.z)-m[14];
    if (!(y-bound > .009*(Math.hypot(x,z)+reach+bound))) return false;
  }
  return true;
}

// The far annulus represents the sea all the way to the optical horizon.
// Map infinity to the last row of the finite grid. This covers the camera
// plate's lower edge from a high window without changing near-field parallax
// or pushing WebXR's far plane past the authored sky.
export const oceanHorizon = /* glsl */ `
  float opticalHorizon(float waterY, float distanceToCentre, float rim) {
    float height = max(0.,cameraPosition.y-waterY-.52);
    return waterY + height * smoothstep(.19,1.,distanceToCentre/rim);
  }
`;

// The four long-wave bands evolve much more slowly in space than the
// final short swell. Keep the warp in the last two channels, so both
// shader stages displace the short swell the same way.
export const currentsGLSL = /* glsl */ `
  ${seaSpectrumGLSL}
  vec4 longCurrents(vec3 p, float t) {
    vec2 a = waveBand(p.xz,t,vec2(.4472,.8944),.064,vec2(.07,.12));
    vec2 b = waveBand(p.xz,t,vec2(-.387,.922),.242,vec2(.5,.67));
    // Two shorter, intersecting systems disturb the flanks of the
    // longer combers. Warp in world space before footprint filtering
    // so the far sea breaks up without rows that follow the eye.
    vec2 c = waveBand(p.xz,t,vec2(.715,.699),.889,vec2(.34,.32));
    vec2 d = waveBand(p.xz+.53*c,t,vec2(-.225,.974),2.36,vec2(.15,.97));
    return vec4(.22*a+.38*b+.62*c+.56*d,1.3*c+.33*d);
  }
  vec2 shortCurrent(vec3 p, float t, float swell, vec4 flow) {
    vec2 e = waveBand(p.xz+flow.zw,t,vec2(.876,.482),7.30,vec2(.18,.68));
    return (flow.xy+.77*e)*sqrt(swell);
  }
`;

// Gravity-wave dispersion in metres. Different propagation directions, plus
// horizontal compression at the crests, keep the silhouette from looking tiled.
export const oceanVertex = /* glsl */ `
#ifdef CONTACT_SHORE
  ${oceanHorizon}
  uniform float uRadius;
  uniform float uTime, uSwellScale, uHeave;
  varying vec2 vSwellSlope;
  void addWave(inout vec3 p, inout vec2 gradient, vec2 axis, float k, float height, float shift) {
    float resolution = 1.-smoothstep(36.,77., length(position.xz)*k*.39);
    float a = dot(position.xz,axis)*k - sqrt(9.81*k)*uTime + shift;
    float h = uSwellScale * uHeave * height * resolution;
    p.xz += axis*(.68*h*cos(a));
    p.y += h*sin(a);
    gradient += axis*(h*k*cos(a));
  }
  vec3 swellPosition(){
    vec3 p = position;
    vec2 gradient=vec2(0.);
    addWave(p,gradient,vec2(.201,.980),.606,1.13,0.);
    addWave(p,gradient,vec2(-.532,.847),1.146,.65,3.62);
    addWave(p,gradient,vec2(.749,.663),1.69,.38,1.57);
    addWave(p,gradient,vec2(-.086,.996),2.7,.253,.86);
    addWave(p,gradient,vec2(-.829,-.559),3.31,.14,5.2);
    vSwellSlope = (mat3(modelMatrix)*vec3(-gradient.x,0.,-gradient.y)).xz;
    return p;
  }
#endif
`;

// Two staggered impact lattices. Jittered centres stay far enough inside
// their cell for the soft ring to vanish before its radius hits the border.
export const dropsGLSL = /* glsl */ `
  float impactHash(vec2 p) {
    vec3 p3 = fract(p.xyx*.1031);
    p3 += dot(p3,p3.yzx+33.33);
    return fract((p3.x+p3.y)*p3.z);
  }
  vec2 impact(vec2 pos,float clock) {
    vec2 cell = floor(pos);
    float seed = impactHash(cell);
    float life = clock*(.85+.42*seed) + seed*7.;
    vec2 id = cell + floor(life)*vec2(1.45,7.657);
    vec2 delta = fract(pos)-.5-.27*(vec2(impactHash(id),impactHash(id+7.34))-.5);
    float age = fract(life);
    float r = length(delta);
    float x = (r-.297*sqrt(age))/.045;
    float amp = smoothstep(.0,.084,age)*(1.-smoothstep(.13,1.,age));
    amp *= exp(-x*x*.47) * sin(2.9*x);
    return delta * amp / max(r,.001);
  }
  vec2 rainRipples(vec2 p, float footprint, float clock) {
    if (uRain < .001 || footprint > .071) return vec2(.0);
    vec2 perturb = impact(p*1.61,clock*1.83) + impact(p*2.27+.713,clock*2.37);
    return perturb * (.105*uRain) * (1.-smoothstep(.012,.071,footprint));
  }

`;

export const seaSurface = /* glsl */ `
  uniform float uRain, uStorm, uAurora;
  uniform vec3 uMoonLight;
  uniform vec3 uMoonRay;
  ${dropsGLSL}
  #ifdef HAVE_DOME
    uniform sampler2D uReflectedDome;
    uniform float uShowDome;
    uniform vec2 uDomeYaw;
    vec3 skyRadiance(vec3 ray, float blur) {
      vec2 d = mat2(uDomeYaw.x, uDomeYaw.y, -uDomeYaw.y, uDomeYaw.x)*ray.xz;
      float az = .5+atan(d.x,-d.y)*.159154943;
      float el = asin(clamp(ray.y,.009,1.))*.63661977;
      vec3 encoded = textureLod(uReflectedDome,vec2(az,el),blur).rgb;
      return encoded * encoded * 2.5;
    }
  #endif

  // Low-frequency auroral reflection and anisotropic lunar path on individual
  // wave facets. Use the same world-space direction as the visible disk.
  vec3 nightReflection(vec3 ray,vec3 eye,vec3 normal,float t) {
    vec3 shine = vec3(0.);
    if (uMoonRay.y > .001) {
      float h = max(dot(normalize(uMoonRay+eye),normal),0.);
      float rim = pow(max(dot(ray,uMoonRay),0.),10.);
      shine += uMoonLight * (pow(h,455.)*1.23+pow(h,83.)*.084 + rim*.034);
    }
    #ifdef HAVE_DOME
    if(uShowDome>.5 && abs(eye.y)<.93){
      // A pixel at grazing incidence covers many unresolved capillary
      // slopes. Integrate a vertical band of the fire-lit sky. Use the
      // resolved normal for the sharp path, keeping its ripples coherent.
      vec3 path=vec3(mix(-eye.xz,ray.xz,.48),max(.021,ray.y)).xzy;
      float v=dot(normal.xz,-eye.xz);
      float high=clamp(.186+eye.y*.65+.68*v,.04,.79);
      vec3 crisp=skyRadiance(normalize(path),.51);
      path.y=high;
      vec3 spread=skyRadiance(normalize(path),1.38);
      path.y=high+.157;
      spread+=skyRadiance(normalize(path),1.72);
      vec3 dark=vec3(.019,.025,.046);
      float wave=smoothstep(-.03,.163,v);
      shine+=max(vec3(0.),crisp-dark)*mix(.06,.83,wave);
      shine+=max(vec3(0.),spread-dark*2.)*mix(.036,.324,wave)*(.92-.6*eye.y);
    }
    #else
    if (uAurora > .001) {
      float x = ray.x*8.97 - ray.z*4.41;
      float wave = cos(x+t*.038+.7*sin(x*3.+t*.13));
      float m = exp(-abs(ray.y-.29-.1*wave)*6.42);
      shine += vec3(.013,.094,.059)*uAurora*m*(.69+.31*wave);
    }
    #endif
    return shine;
  }

  #if defined(CONTACT_SHORE) || defined(SAND_BAR)
    ${currentsGLSL}

    // From high balconies the footprint of one pixel reaches a dozen
    // wavelengths. Integrate swells in successively coarser bands instead
    // of fading all movement to a single uniform horizon colour.
    vec2 offshoreSlope(vec3 p, float t, float swell) {
      return shortCurrent(p,t,swell,longCurrents(p,t));
    }

    vec3 offshore(vec3 light, vec3 view, float range, vec3 sky, vec2 slope) {
      float face=dot(view.xz,slope);
      // Above-water facets reflect the low, bright sky, while neighbouring
      // back slopes transmit the cool blue from the water column.
      vec3 ocean = mix(vec3(.022,.083,.198),vec3(.071,.18,.306),
                       .78*(1.-smoothstep(.04,.48,view.y)));
      vec3 haze = vec3(.135,.229,.344);
      float rim = 1.-smoothstep(.0,.105,abs(view.y));
      ocean += clamp(face,-.25,.3)*vec3(.253,.43,.448);
      ocean += smoothstep(.128,.238,face)*vec3(.063,.069,.074);
      ocean = mix(ocean,haze,.54*rim);
      return mix(light,ocean*sky,.71*smoothstep(21.,114.,range));
    }
  #endif

  vec3 seaMist(vec3 color, float dist, vec3 skyTint) {
    float level = smoothstep(.004,.46,skyTint.g);
    vec3 haze = vec3(.237,.32,.42)*(.056+.944*level);
    float gray = dot(color,vec3(.21,.67,.12));
    color = mix(color,vec3(.67,.86,1.)*gray,uStorm*.54);
    float fog = 1.-exp(-max(0.,dist-5.)*.016);
    return mix(color,haze,uStorm*fog*.84);
  }
`;

/**
 * Irregular gas pockets in a connected film. Blending the edges of round
 * bubbles avoids straight segments and three-way corners. The field wraps
 * in both directions and each channel survives at a different scale.
 */
export function foamTile(): THREE.DataTexture {
  const size = 512, mask = size-1;
  let seed = 71813;
  const random = () => ((seed = (Math.imul(seed, 1664525)+1013904223) >>> 0) / 4294967296);
  const data = new Uint8Array(size*size*4);
  const border = new Float32Array(size*size);
  const holes = new Float32Array(size*size);
  for (let i=0; i<3200; i++) {
    const cx=random()*size, cy=random()*size;
    const radius=1.35+10.2*random()**3.3;
    const stretch=.68+random()*.58;
    const skew=(random()-.5)*.61;
    const range=Math.ceil(radius*1.65+2);
    const fill=.82+.18*random();
    for (let j=-range; j<=range; j++) for (let k=-range; k<=range; k++) {
      const u=Math.floor(cx)+j, v=Math.floor(cy)+k;
      const x=u-cx, y=v-cy;
      const d=Math.sqrt((x*stretch)**2+((y+x*skew)/stretch)**2);
      const id=(u&mask)+size*(v&mask);
      const pocket=fill*Math.min(1,Math.max(0,(radius-d)*.65));
      const line=Math.max(0,1-Math.abs(radius-d)*.74);
      border[id]=Math.max(border[id],line);
      holes[id]=Math.max(holes[id],pocket);
    }
  }
  for (let i=0; i<size*size; i++) {
    const k=i*4;
    const rim=border[i]*(1.-holes[i]);
    data[k]=Math.min(255,255*(1.-rim));
    data[k+1]=holes[i]*255;
    data[k+2]=random()*256;
    data[k+3]=random()*256;
  }
  const tex = new THREE.DataTexture(data, size,size,THREE.RGBAFormat);
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  tex.generateMipmaps=true;
  tex.magFilter=THREE.LinearFilter;
  tex.minFilter=THREE.LinearMipMapLinearFilter;
  tex.anisotropy=4;
  tex.needsUpdate=true;
  return tex;
}
