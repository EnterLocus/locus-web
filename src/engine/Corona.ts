import * as THREE from 'three';

// Procedural white-light eclipse, evaluated once in log polar coordinates.
// The innermost streamer and the scarlet limb get most of the texels. Head
// motion, stereo, the occulting disc and the phase of the eclipse all sample
// the same solar atmosphere. There is no recorded sky or remote input.
const fragment = /* glsl */ `
  varying vec2 vUv;
  uniform sampler2D uNoise;
  float skyNoise(vec2 p) { return texture2D(uNoise, (p+.5)/256.).x; }

  // A closed loop near the photosphere opens into two filaments at its cusp.
  // Work in tangent space so that neither end has an angular seam.
  float helmet(vec2 n, float h, vec2 axis, float lean, float width) {
    float s = dot(n, vec2(-axis.y,axis.x));
    float a = s + lean/(h+.72) + .041*axis.x*h/(1.+h);
    float height = h*(1.21+.45*axis.x+.29*axis.y);
    float side = abs(a/width)*(1.+height*1.06);
    float loop = mix(length(vec2(side,min(height,1.))), side+.74*min(1.,height), .66);
    float cusp = side+.17*(1.-exp(-height));
    float brightness = exp(-2.85*abs(loop-1.)) + .42*exp(-1.6*cusp);
    float strands = skyNoise(vec2(loop*15.+s*2.,height*1.58));
    float fine = skyNoise(vec2(cusp*46.,height*2.));
    return smoothstep(.55,.78,dot(n,axis)) * brightness*(.12+.7*strands*strands+fine*fine)*exp(-h*.87);
  }

  // Warm plasma caught in a small arch above the limb.
  float prominence(vec2 n, float h, vec2 foot, vec2 radii, float tilt) {
    float offset = dot(n,vec2(-foot.y,foot.x)) + tilt*h;
    vec2 arc = vec2(offset,h-.025)/radii;
    float hot = exp(-abs(length(arc)-1.)*5.) + .4*exp(-dot(arc,arc)*1.7);
    float knot = skyNoise(arc*2.4);
    return hot*smoothstep(.88,1.,dot(n,foot))*(.26+knot+knot*knot);
  }

  // A broad fan with a dark lane along its separating field sheet. Intersect
  // a family of projected loops, rather than extruding a straight radial ray.
  float fanLight(vec2 n, float h, vec2 axis, float width, float shear, float reach) {
    float a = dot(n,vec2(-axis.y,axis.x));
    float lift = 1.-exp(-1.16*h);
    float t = (a + shear*lift*1.52 + .089*h/(1.+h))/width;
    float g = t*(1.+lift*.99);
    vec2 field = vec2(g*5.2,1.8*h+axis.y*51.);
    float warp = .24*(skyNoise(field*.31)-.5);
    warp += (.11*axis.y+.075*axis.x)*h*exp(-.63*h)*sin(h*2.4+axis.x*4.8);
    float lane = (g+warp)*(1.+.36*exp(-h*2.7));
    float fine = skyNoise(vec2(lane*35.,h*1.48+axis.x*19.));
    float wisp = skyNoise(vec2(lane*19.,h*.42+axis.y*93.));
    float plume = .63+.48*skyNoise(field*.72)+.44*wisp*wisp+.43*fine*fine;
    float brush = exp(-g*g)*(.70+.37*wisp);
    float rim = exp(-12.*abs(abs(g)-.44))*exp(-.24*h);
    return smoothstep(.45,.9,dot(n,axis)) * (brush+rim*.34) * plume
      * exp(-h*(reach+.37))/(1.+.89*h);
  }

  vec3 solarCorona(vec2 p, vec2 n, float h) {
    float bend = (1.-exp(-1.28*h));
    vec2 tangent = vec2(-n.y,n.x);
    vec2 field = normalize(n+.19*bend*tangent*(3.*n.y-4.*n.y*n.y*n.y));
    vec2 curls = normalize(n-tangent*.14*bend*(n.x*n.y*2.+n.y));
    // A dim, warm F-corona behind the bluish Thomson-scattered component.
    float granule = skyNoise(field*40.);
    float strand = skyNoise(curls*141.+h*.42);
    float stream = skyNoise(field*116.+strand*.6);
    float root = skyNoise(p*17.);
    float background = (.345+.125*granule+.054*strand+.052*stream)/(1.+h*(2.28+3.1*h))*exp(-h*.52);
    float fans = .36*fanLight(n,h,vec2(-.77,.638),.52,-.12,.38)
               + .47*fanLight(n,h,vec2(.976,.218),.48,-.07,.28)
               + .24*fanLight(n,h,vec2(-.998,-.062),.44,-.2,.6)
               + .32*fanLight(n,h,vec2(-.11,-.994),.58,.018,.53)
               + .26*fanLight(n,h,vec2(.336,.942),.34,-.138,.35)
               + .21*fanLight(n,h,vec2(.72,-.694),.35,-.025,.67);
    float loops = .24*helmet(n,h,vec2(-.72,.694),.119,.53)
                 +.27*helmet(n,h,vec2(.972,.234),.153,.38)
                 +.25*helmet(n,h,vec2(.14,-.99),-.122,.41)
                 +.15*helmet(n,h,vec2(-.98,-.2),.044,.35)
                 +.18*helmet(n,h,vec2(.245,.97),-.084,.26);
    float polar = exp(-h*1.82)*(.013+.073*granule*granule)*(.52+strand*stream*1.55);
    float threads = skyNoise(vec2(46.*dot(n,vec2(-.87,.49))*(1.+.42*bend)+h*8., h*4.));
    loops *= .97+threads*.52;
    float edge = .78*exp(-h*8.3)*(.78+.34*root+.24*stream);
    vec3 corona = vec3(.82,.893,.998)*(background+fans+.61*loops+polar) + vec3(.98,1.,1.)*edge;
    float plumes = prominence(n,h,vec2(-.72,-.694),vec2(.045,.103),.47)
                 + .57*prominence(n,h,vec2(-.789,-.614),vec2(.034,.068),.12)
                 + .88*prominence(n,h,vec2(.233,.972),vec2(.033,.071),-.31)
                 + .73*prominence(n,h,vec2(.789,-.615),vec2(.05,.053),-.26)
                 + .61*prominence(n,h,vec2(.886,.463),vec2(.032,.048),.3);
    // Store emission separately: a red arch shouldn't desaturate to white
    // when the far brighter inner ring is tone mapped.
    float chroma = smoothstep(.015,.7,plumes+(.30+.45*root)*exp(-h*98.));
    return mix(corona, vec3(1.95,.027,.147),chroma);
  }

  void main() {
    float angle = (vUv.x-.5)*6.28318530718;
    vec2 n = vec2(cos(angle),sin(angle));
    float r = pow(9.,vUv.y);
    vec3 flux = solarCorona(n*r,n,r-1.);
    gl_FragColor = vec4(sqrt(.5*flux),1.);
  }
`;

export function renderCorona(renderer: THREE.WebGLRenderer, noise: THREE.Texture) {
  const output = new THREE.WebGLRenderTarget(2048, 512, {
    depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
    wrapS: THREE.RepeatWrapping,
  });
  output.texture.name = 'Solar corona';
  const material = new THREE.ShaderMaterial({
    uniforms: {uNoise: {value:noise}},
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy,0.,1.);
      }`,
    fragmentShader: fragment,
    depthTest:false, depthWrite:false, toneMapped:false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);
  quad.frustumCulled = false;
  const saved = renderer.getRenderTarget(), xr = renderer.xr.enabled;
  try {
    renderer.xr.enabled = false;
    renderer.setRenderTarget(output);
    renderer.render(quad,new THREE.Camera());
  } finally {
    renderer.setRenderTarget(saved);
    renderer.xr.enabled = xr;
    quad.geometry.dispose();
    material.dispose();
  }
  return output;
}
