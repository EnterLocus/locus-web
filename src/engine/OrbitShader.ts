// Directions and orbital phases follow the published Locus Package v2
// convention. Both eyes see the same infinitely distant geodesic field.
export const orbitFragment = /* glsl */ `
  precision highp float;
  varying vec3 vLocalDir;
  uniform highp sampler2D uLens, uHits, uTurbulence, uHalo, uSpectrum, uPanoDay;
  uniform vec3 uHole, uRight, uUp, uAxis;
  uniform vec4 uCone, uDisc, uEmission;
  uniform vec2 uDrift, uFlare;
  uniform float uDoppler, uDetail;
  uniform vec4 uStreams[2];
  uniform vec3 uSparks[3];
  const float PI = 3.14159265359, TAU = 6.28318530718;

  vec3 film(vec3 v) {
    return clamp(v*(2.51*v+.03)/(v*(2.43*v+.59)+.14),0.,1.);
  }

  // Ignore the longitude seam when choosing mip levels. The horizon
  // contracts the sky through many wraps within a single screen pixel.
  vec2 wrapped(vec2 g) {
    return vec2(g.x-floor(g.x+.5),g.y);
  }
  vec3 starfield(float alpha, vec3 tangent) {
    float distanceToEdge = alpha-uCone.x;
    float x = 1.+log(max(1.e-7,distanceToEdge)/(PI-uCone.x))*uCone.y;
    float f = clamp(x,0.,1.)*uCone.w;
    int i = min(int(f),int(uCone.w)-1);
    float a = texelFetch(uLens,ivec2(i,0),0).r;
    float b = texelFetch(uLens,ivec2(i+1,0),0).r;
    float phi = mix(a,b,f-float(i));
    vec3 ray = sin(phi)*tangent-cos(phi)*uHole;
    ray = uDrift.x*ray + uDrift.y*cross(uAxis,ray) + (1.-uDrift.x)*dot(uAxis,ray)*uAxis;
    vec2 uv = .5 + vec2(atan(ray.x,-ray.z)/TAU,asin(clamp(ray.y,-1.,1.))/PI);
    vec3 sky = textureGrad(uPanoDay,uv,wrapped(dFdx(uv)),wrapped(dFdy(uv))).rgb;
    return pow(sky,vec3(2.2))*smoothstep(0.,max(1.e-7,fwidth(alpha)*.5),distanceToEdge);
  }

  float flow(vec4 cycle, vec2 offset, float speed) {
    vec2 uv = offset + cycle.xy + vec2(cycle.z*speed,0.);
    // Larger eddies move with the same parcel as the fine filaments.
    // Use an integral azimuth multiplier to close the seam on every orbit.
    vec2 eddy = vec2(3.*uv.x-.43*offset.y,.031*offset.y+cycle.y);
    float curl = textureGrad(uTurbulence,eddy,wrapped(dFdx(eddy)),wrapped(dFdy(eddy))).r-.5;
    vec2 plume = vec2(uv.x-.24*offset.y,.009*offset.y+cycle.y);
    float pulse = textureGrad(uTurbulence,plume,wrapped(dFdx(plume)),wrapped(dFdy(plume))).r-.5;
    uv.y += .044*curl+.065*pulse;
    float strands = textureGrad(uTurbulence,uv,wrapped(dFdx(uv)),wrapped(dFdy(uv))).r-.5;
    return cycle.w*8.*(.75*strands+.53*curl+.54*pulse);
  }

  vec3 gas(vec4 hit, float unresolved) {
    float r = mix(uDisc.x,uDisc.y,hit.x);
    float inner = uDisc.x/r;
    float speed = inner*sqrt(inner);
    float angle = atan(hit.b,hit.g)/TAU;
    vec2 offset = vec2(angle,-uDetail*log(inner));
    float turbulence = (flow(uStreams[0],offset,speed)+flow(uStreams[1],offset,speed))*(1.-unresolved);
    float hot = 1.;
    for(int j=0;j<3;++j) {
      vec3 spark = uSparks[j];
      float delta = fract(.5+angle-spark.y)-.5;
      vec2 d = vec2(r-spark.x,delta*spark.x)*uFlare;
      hot *= 1.+spark.z*exp(-dot(d,d));
    }
    float shift = pow(max(hit.a,1.e-5),uDoppler);
    float profile = pow(inner,uDisc.z)*(1.-sqrt(inner))*uDisc.w;
    float flux = exp(uEmission.x*(turbulence-.5*uEmission.x))*hot*profile*uEmission.y;
    float temperature = uEmission.z*shift*sqrt(sqrt(max(profile,1.e-4)*hot))*exp(.057*turbulence);
    vec3 color = textureLod(uSpectrum,vec2(temperature,.5),0.).rgb;
    // Keep small variations on the hot approaching side before adding
    // the surrounding glow. Otherwise those strands clip to flat white.
    vec3 beam = color*flux*(shift*shift)*(shift*shift);
    return film(beam*.86);
  }

  void main() {
    #ifdef SKY_PROBE
      float az = (vLocalDir.x-.5)*TAU;
      float el = vLocalDir.y*PI*.5;
      vec3 d = vec3(sin(az)*cos(el),sin(el),-cos(az)*cos(el));
    #else
      vec3 d = normalize(vLocalDir);
    #endif
    float mu = dot(d,uHole);
    vec2 xy = vec2(dot(d,uRight),dot(d,uUp));
    float s = length(xy);
    vec3 tangent = (xy.x*uRight+xy.y*uUp)/max(s,1.e-8);
    float alpha = atan(s,mu);
    vec3 color = starfield(alpha,tangent);
    float footprint = length(vec2(dFdx(alpha),dFdy(alpha)));
    if (alpha < uCone.z) {
      vec2 uv = vec2(.5+atan(xy.x,xy.y)/TAU,sqrt(alpha/uCone.z));
      vec4 hit = textureLod(uHits,uv,0.);
      float coverage = min(1.,length(hit.gb));
      // The second and third images can be narrower than a pixel. Integrate
      // along the radial footprint without cancelling opposite orbital phases.
      float ring = 1.-smoothstep(.004,.012,abs(alpha-uCone.x));
      float unresolved = 0.;
      if (ring>0.) {
        vec2 span = vec2(0.,.17*footprint/(uv.y*uCone.z));
        vec4 a = textureLod(uHits,uv-span,0.), b = textureLod(uHits,uv+span,0.);
        float ca = length(a.gb), cb = length(b.gb);
        unresolved = ring*smoothstep(.018,.084,abs(a.x-b.x)+abs(ca-cb));
        if (max(ca,cb)>coverage+.01) hit = ca>cb ? a : b;
        coverage = mix(coverage,min(1.,(ca+cb+coverage)*.3333333),ring);
      }
      // The first disc crossing may be IN FRONT of a captured ray.
      if (coverage>.0001) color = mix(color,gas(hit,unresolved*.72),coverage);
      vec3 halo = textureLod(uHalo,uv,0.).rgb;
      // The supplied glow was baked without beaming. Match its falloff
      // to the disc's approaching and receding sides.
      float beam = exp(-uDoppler*1.65*xy.x);
      color += film(4.*uEmission.w*beam*halo*halo);
      float peak = max(color.r,max(color.g,color.b));
      float excess = max(peak-.77,0.);
      color *= (peak-excess+excess/(1.+excess*4.35))/max(peak,1.e-6);
    }
    #ifdef SKY_PROBE
      gl_FragColor = vec4(sqrt(clamp(color*.4,0.,1.)),1.);
    #else
      gl_FragColor = vec4(color,1.);
      #include <colorspace_fragment>
    #endif
  }
`;
