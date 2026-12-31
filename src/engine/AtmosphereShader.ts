import { curveGLSL, skyNoiseGLSL } from './Aurora';

// Sky rays in the View's authored coordinate frame. Angular features use tangent
// discs and derivative-based edge widths so their silhouettes survive XR render scales.
export const atmosphereGLSL = /* glsl */ `
  uniform sampler2D uNoise, uStars, uLuna, uMilkyMap;
  uniform float uSurvey, uTerrainMix, uNightDetail;
  uniform sampler2D uDiscDetail;
  uniform mat3 uGalaxy;
  uniform float uSidereal, uPhase, uSolar, uLunar, uTransit;
  uniform vec3 uArcHeight, uArcBrightness;
  uniform float uStorm, uSnow;

  ${skyNoiseGLSL}
  // This sampler is unused when there is no painted cloud mask.
  // The wave reflection and both stereo views share the density field.
  float cloudNoise(vec2 p) {
    #ifdef PACKED_WEATHER
      return texture2D(uCloudsMask,(p+48.)/256.).r;
    #else
      return skyFbm(p);
    #endif
  }
  #ifdef POLAR_FIELD
    uniform highp sampler2D uFlux;
  #else
    ${curveGLSL}
  #endif

  vec3 galaxy(vec3 dir) {
    // Cartesian coordinates prevent the ±180° discontinuity of longitudinal noise.
    vec3 g = uGalaxy * dir;
    float latitude = abs(g.y);
    if(latitude > .78) return vec3(0.);
    float centre = smoothstep(.16,1.,g.z);
    vec2 p = vec2(g.x + .35*g.z, g.y);
    p += .075*(texture2D(uNoise,p*.041).rg-.5);
    float broad = skyFbm(p*vec2(8.,11.)+5.);
    float warp = .075*(broad-.5) + .06*g.x + .033*sin(g.x*7.);
    float lat = g.y + warp;
    float haze = exp(-abs(lat)*5.9);
    float nucleus = exp(-abs(lat)*11.-1.3*g.x*g.x)*centre;
    float dust = skyFbm(p*vec2(17.,40.)+19.);
    float filaments = skyFbm(p*vec2(89.,155.) + dust*2.);
    float split = abs(lat-.11*(dust-.48) + .046*sin(g.x*9.3));
    float rift = exp(-split*(17.+16.*centre))*(.53+.63*filaments);
    float lanes = clamp(1.-rift - .36*smoothstep(.5,.77,dust),.06,1.);
    float clouds = smoothstep(.2,.8,.42*filaments+.44*broad+.14*dust);
    float flecks = skyNoise(p*726.);
    vec3 glow = mix(vec3(.032,.061,.124),vec3(.112,.092,.089),centre*.91);
    glow *= haze * (.18+.88*clouds);
    glow += vec3(.26,.154,.09) * nucleus * (.26+1.36*clouds) * (.48+filaments);
    glow += vec3(.065,.084,.162)*exp(-abs(lat+.09)*10.)*smoothstep(.39,.72,filaments);
    return glow*lanes*(.66+flecks*.48)*uMilkyWayBrightness*(1.-smoothstep(.55,.78,latitude));
  }

  // At close zoom a bright star spans several pixels and bilinear plate
  // filtering turns it into a rhombus. Resolve a round core, centred on
  // the local flux in the original survey. Use an apodised neighbourhood
  // so the apparent position stays fixed across texel boundaries.
  float starlight(float flux, vec2 st, vec2 dx, vec2 dy) {
    vec2 size = vec2(textureSize(uStars,0));
    float pitch = max(length(dx*size),length(dy*size));
    float blend = (1.-smoothstep(.43,1.,pitch))*smoothstep(.0008,.007,flux);
    if(blend<=.0) return flux;
    vec2 uv=st*size-.5;
    vec2 base=floor(uv);
    vec3 total=vec3(0.);
    for(int y=-1;y<=2;y++) for(int x=-1;x<=2;x++){
      vec2 pixel=base+vec2(x,y);
      vec2 d=pixel-uv;
      float r2=dot(d,d);
      float gain=textureLod(uStars,(pixel+.5)/size,0.).r;
      float kernel=exp2(-1.14*r2)*(1.-smoothstep(2.,4.,r2));
      total+=vec3(d,1.)*gain*kernel;
    }
    vec2 delta=total.xy/max(total.z,.0001);
    float bright=smoothstep(.16,1.34,total.z);
    float r=dot(delta,delta)/(.022-.011*bright+.16*pitch*pitch);
    float core=exp(-r)*1.03+.24*exp(-.16*r);
    return mix(flux,.106*flux+total.z*core,blend);
  }

  vec3 nightStars(vec3 dir) {
    float a = uSidereal + uTime*.00078;
    vec3 sd = vec3(dir.x*cos(a)+dir.z*sin(a),dir.y,dir.z*cos(a)-dir.x*sin(a));
    // The sky plates use Galactic coordinates. Rotate both through the
    // same basis and unwrap the longitude derivative across the seam.
    vec3 g = uSurvey>.5 ? uGalaxy * sd : vec3(sd.xy,-sd.z);
    vec2 st = vec2(atan(g.x,g.z)/TWO_PI+.5, asin(clamp(g.y,-1.,1.))/PI+.5);
    vec2 dx = dFdx(st), dy = dFdy(st);
    dx.x -= floor(dx.x+.5); dy.x -= floor(dy.x+.5);
    vec4 plate = textureGrad(uStars, st, dx, dy);
    float shimmer = skyNoise(sd.xz * 97. + sd.y*76. + uTime * vec2(.81,-.53));
    float twinkle = 1. + (shimmer-.5)*.66*uStarTwinkle;
    vec3 star;
    if(uSurvey>.5){
      vec3 raw = textureGrad(uMilkyMap,st,dx,dy).rgb;
      vec3 flux = pow(max(raw-.021,vec3(0.)),vec3(2.2));
      vec3 grad = mix(vec3(.45,.72,1.43),vec3(1.11,1.02,.92),smoothstep(.024,.24,flux.g));
      vec3 band = min(flux*grad*1.62,vec3(.74))*uMilkyWayBrightness;
      float point = starlight(max(0.,plate.r-.0024),st,dx,dy);
      vec3 tint = mix(vec3(.67,.85,1.21),vec3(1.08,.96,.8),smoothstep(.07,.51,point));
      star = point*tint*twinkle*uStarBrightness*.88 + band;
    } else {
      star = plate.rgb * (.93+plate.a*.57)*twinkle*uStarBrightness;
      if (uMilkyWayBrightness>.001) star += galaxy(sd);
    }
    return star * smoothstep(-.07,.22,dir.y);
  }

  vec3 curtains(vec3 dir, float longitude) {
    float a = uAuroraNorthRad;
    vec3 d = vec3(cos(a)*dir.x+sin(a)*dir.z,dir.y,-sin(a)*dir.x+cos(a)*dir.z);
    vec2 ring = d.xz / max(.001,length(d.xz));
    float el = asin(clamp(d.y,0.,1.));
    float t = uTime * .14;
    float surge = .82+.18*sin(.23*t) + .45*pow(.5+.5*sin(.31*t+2.),6.);
    vec3 lowCol = vec3(.043,.84,.36);
    vec3 highCol = vec3(.319,.079,.46);
    if (uAuroraPalette > 1.5) {
      lowCol = vec3(.64,.078,.127); highCol = vec3(.18,.53,.39);
    } else if (uAuroraPalette > .5) {
      lowCol = vec3(.039,.83,.59); highCol = vec3(.61,.11,.49);
    }
    vec3 light = vec3(0.);
    for(int i=0;i<3;i++) {
      float k = float(i);
      float bearing = uArcHeight[i] > PI*.5 ? PI-uArcHeight[i] : uArcHeight[i];
      vec2 az = uArcHeight[i] > PI*.5 ? -ring : ring;
      #ifdef POLAR_FIELD
        float y = k+(el*(2./PI)*23.+.5)/24.;
        vec4 shape = textureLod(uFlux,vec2(longitude-a/TWO_PI,y/3.),0.);
      #else
        vec4 shape = polarArc(az,k,t,bearing,el);
      #endif
      float h = (el-bearing-shape.x)/(.29+.068*k);
      float falloff = smoothstep(-.11,.14,h)*exp(-2.53*max(0.,h));
      vec2 along = az*vec2(1.,.8)+shape.y+.035*h;
      float flux = shape.z;
      float weight = shape.w;
      float rays = skyNoise(along*79.+k*31.+t*vec2(2.1,-.42));
      float hair = skyNoise(along*252.+t*vec2(4.8,-1.2));
      float fold = smoothstep(.27,.68,flux)*(.29+1.55*rays*rays+.49*hair*hair);
      vec3 hue = mix(lowCol,highCol,smoothstep(.11,.8,h));
      vec3 fringe = vec3(.25,.038,.094)*exp(-abs(h)*41.);
      float veil = .055*exp(-abs(h)*1.87);
      light += ((hue*falloff+fringe)*fold+lowCol*veil)*(.28+.72*weight)*uArcBrightness[i];
    }
    return light * (.56*surge*uAuroraIntensity) * smoothstep(0.,.11,d.y)*(1.-smoothstep(.97,1.,d.y));
  }

  vec2 discXY(vec3 ray, vec3 axis, float radius) {
    vec3 x = normalize(cross(axis,vec3(0,1,0)));
    vec3 y = cross(x,axis);
    return vec2(dot(x,ray),dot(y,ray))/max(.0001,sin(radius));
  }

  // The simulated orbit lies in the horizontal plane of the disc. On a
  // sphere sunlight crosses each latitude along increasing longitude.
  // Resolve the local horizon against LOLA heights in km. The quadratic
  // term drops remote peaks below the tangent of the reference sphere.
  float lunarLight(vec3 N, float sunSide, float sunZ, vec2 st, float incidence, float edge) {
    float smoothLight = (.42+.58*pow(max(0.,incidence),.49)) * smoothstep(-.018,.023,incidence);
    if (sunSide < .01 || uTerrainMix < .001) return smoothLight;
    float latitude = max(.28,length(N.xz));
    float east = (sunSide*N.z-sunZ*N.x)/latitude;
    float tangent = max(.05,east);
    // Increase the sample footprint for the smaller projections in VR.
    float stepU = clamp(edge * .96, .00082, .009);
    float lod = log2(stepU*1536.);
    float span = (1737.4*PI)*stepU*latitude;
    float level = textureLod(uDiscDetail,st,lod).r;
    float horizon = -.8;
    float eastSlope = 0.;
    for (int i=0;i<7;i++){
      float scale = exp2(float(i));
      float dx = scale*span;
      float h = textureLod(uDiscDetail,st+vec2(stepU*scale,0.),lod+float(i)*.20).r;
      float rise = (h-level)*16.384/dx;
      if (i==0) eastSlope = rise;
      horizon = max(horizon,rise - dx*(.5/1737.4));
    }
    float west = textureLod(uDiscDetail,st-vec2(stepU,0.),lod).r;
    float gradient = .5*(eastSlope+(level-west)*16.384/span);
    float direct = max(0.,incidence-east*gradient);
    float scatter = direct/(direct+max(.06,N.z));
    float spread = .042 + min(.026, edge*3.);
    float visible = smoothstep(-spread,.74*spread,incidence-tangent*horizon);
    float rugged = (.038+.962*pow(scatter,.62))*visible;
    float w = uTerrainMix*smoothstep(.01,.32,sunSide)*smoothstep(.03,.19,N.z);
    return mix(smoothLight,rugged,w);
  }

  vec3 moon(vec3 col, vec3 dir) {
    vec3 m = normalize(uMoonDir);
    if (dot(dir,m) < .54) return col;
    vec2 p = discXY(dir,m,uMoonRad);
    float r = length(p);
    float aa = clamp(fwidth(r)*.6,.007,.45);
    float shadow = length(p-vec2(uTransit*1.34,.22*uTransit+.1));
    float umbra = uLunar*(1.-smoothstep(1.39,1.73,shadow));
    float penumbra = uLunar*(1.-smoothstep(1.6,2.37,shadow));
    float glow = exp(-r*.54)*.068+exp(-r*.16)*.013;
    col += vec3(.69,.83,1.) * glow * min(uMoonBrightness,1.) * uPhase *
      (1.-uLunar*.97*(1.-smoothstep(.1,1.8,abs(uTransit)))) * smoothstep(.54,.87,dot(dir,m));
    if (r > 1.+aa) return col;
    vec3 N = vec3(p,sqrt(max(0.,1.-dot(p,p))));
    float s = 2.*uPhase-1.;
    float sunSide = sqrt(max(0.,1.-s*s));
    float incidence = dot(N,vec3(sunSide,0,s));
    vec2 uv = uSurvey>.5 ? vec2(.5+atan(N.x,max(.0001,N.z))/TWO_PI,.5+asin(clamp(N.y,-1.,1.))/PI) : p*.5+.5;
    vec3 albedo = texture2D(uLuna,uv).rgb;
    albedo = uSurvey>.5 ? pow(albedo,vec3(2.37))*1.12 : albedo.rrr;
    vec2 elevationUV = vec2(2.*uv.x-.5,uv.y);
    float pixelSize = max(length(dFdx(elevationUV)), length(dFdy(elevationUV)));
    albedo = mix(vec3(.54),albedo,uNightDetail);
    float flux = lunarLight(N,sunSide,s,elevationUV,incidence,pixelSize);
    vec3 lit = vec3(1.07,1.015,.95)*flux;
    lit *= 1.-penumbra*.56;
    vec3 copper = mix(vec3(.16,.021,.009),vec3(.56,.125,.034),smoothstep(.15,1.54,shadow));
    vec3 sphere = albedo * (vec3(.012,.017,.027)+mix(lit,copper,umbra)*1.06*min(1.2,uMoonBrightness));
    return mix(col,sphere,1.-smoothstep(1.-aa,1.+aa,r));
  }

  vec3 proceduralNightSky(vec3 dir, float longitude) {
    float h = smoothstep(0.,.78,max(dir.y,0.));
    vec3 col = mix(vec3(.017,.031,.061),vec3(.0026,.006,.017),h);
    if(uHasStars>.5 && uNightDetail>0.) col += uNightDetail*nightStars(dir);
    if(uHasAurora>.5 && dir.y>.0) col += curtains(dir, longitude);
    if(uHasMoon>.5 && uMoonDir.y>-.04) col = moon(col,dir);
    return col;
  }

  vec3 earthshine(vec2 p, float r) {
    float z = sqrt(max(.0001,1.-dot(p,p)));
    vec2 st = vec2(.5+atan(p.x,z)/TWO_PI,.5+asin(clamp(p.y,-1.,1.))/PI);
    float soil = uSurvey>.5 ? mix(.57,texture2D(uLuna,st).r,uNightDetail) : .57;
    float fringe = exp(-max(0.,1.-r)*10.);
    return vec3(.54,.68,.9) * (.0031+.015*soil*soil+fringe*.022);
  }

  vec3 solarDisc(vec3 col, vec3 dir, float discTrans, float glowTrans) {
    vec3 sun = normalize(uSunDir);
    if(dot(dir,sun)<.77) return col;
    vec2 p = discXY(dir,sun,uSunDiscRad);
    float r = length(p);
    float aa = clamp(fwidth(r)*.58,.006,.48);
    float disc = 1.-smoothstep(1.-aa,1.+aa,r);
    vec3 tint = mix(vec3(2.3,.66,.17),vec3(3.5,3.19,2.83),smoothstep(.01,.26,sun.y));
    float baseGain = smoothstep(.77,.95,dot(dir,sun))*uSunDiscIntensity*smoothstep(-.03,.04,sun.y);
    float glow = .126*exp(-r*.16)+.49*exp(-r*1.1);
    if(uSolar<.5) {
      vec3 scattering = mix(tint,vec3(3.53,1.24,.22),uLowSun);
      return col + tint*disc*4.4*(baseGain*discTrans) + scattering*glow*(1.+1.45*uLowSun)*(baseGain*glowTrans);
    }
    float trans = discTrans;
    float gain = baseGain * trans;
    vec2 offset = vec2(uTransit,uTransit*.19);
    float separation = length(offset);
    float limb = length(p-offset);
    float foot = clamp(.53*length(vec2(dFdx(r),dFdy(r))),.001,.38);
    float angular = atan(p.y-offset.y,p.x-offset.x+1e-7);
    float relief = (.0023*sin(35.*angular)+.0019*sin(72.*angular-.59)
      + .0009*sin(149.*angular+1.6))*(1.-smoothstep(.006,.03,foot))*(1.-smoothstep(.05,.08,separation));
    float moonGap = limb-1.04+relief;
    float shadow = 1.-smoothstep(-foot,foot,moonGap);

    // Joint radial coverage: two separately blurred discs leave a spurious
    // luminous ring when the last sliver is narrower than one pixel.
    float coverage = clamp(.5+.5*min(1.-r,moonGap)/foot,0.,1.);
    if(separation < .28) {
      float strip = min(1.-r,foot)+min(moonGap,foot);
      coverage = clamp(strip/(2.*foot),0.,1.);
    }
    float mu = sqrt(max(0.,1.-min(1.,r)*min(1.,r)));
    float rim = .38+.62*mu;
    vec3 photosphere = tint*gain*coverage*rim*4.6;
    float total = 1.-smoothstep(.039,.19,separation);
    float light = 1.-uObscurity;
    // The centre of scattered light follows the uncovered crescent.
    vec2 point = p + sign(uTransit)*vec2(.98242,.18666);
    float d = length(point);
    float crescent = 1.-smoothstep(.08,1.99,separation);
    float angularGlow = mix(glow,.063*exp(-.46*d)+.68*exp(-d*2.),crescent);
    vec3 result = col+gain*tint*angularGlow*light;
    if (total>.0 && shadow>.0) {
      vec3 surface = earthshine((p-offset)/1.04,limb/1.04);
      result = mix(result,surface,shadow*total*trans);
    }

    if(separation<.52 && r<9.) {
      // Unwrap the azimuth gradient across the seam of the polar map.
      vec2 st = vec2(atan(p.y,p.x)/TWO_PI+.5,log(max(1.,r))/log(9.));
      vec2 dx = dFdx(st), dy = dFdy(st);
      dx.x -= floor(dx.x+.5); dy.x -= floor(dy.x+.5);
      vec3 flux = textureGrad(uDiscDetail,st,dx,dy).rgb;
      vec3 corona = 2.*flux*flux;
      float outside = smoothstep(-foot,foot,min(r-1.,moonGap));
      float aperture = (1.-smoothstep(.044,.5,separation))*(.12+.88*total);
      result += corona*outside*aperture*trans*(1.-smoothstep(6.5,9.,r));
    }
    // Diffuse glare follows the bright arc around the limb. Its final
    // compact knot crosses a pair of valleys at second and third contact.
    float lens = smoothstep(.035,.042,separation)*(1.-smoothstep(.046,.061,separation));
    // The surviving slivers are separated by lunar relief. Integrate the
    // width of each sliver at its own position along the solar limb, then
    // spread its radiance just over the footprint of a display pixel.
    float last = smoothstep(.034,.037,separation)*(1.-smoothstep(.043,.052,separation));
    if(last>.0 && abs(r-1.)<.15) {
      float gapAtLimb=length(p/max(.001,r)-offset)-1.04+relief;
      float blur=.0035+foot*1.2;
      float pointLight=max(0.,gapAtLimb)/(blur+.001);
      photosphere+=tint*gain*last*exp(-pow(abs(1.-r)/blur,2.))*min(1.,pointLight)*3.3;
    }
    float glowSize = .00084+foot*foot*1.3;
    float highlight = 1.27*exp(-d*d/glowSize)+.084*exp(-d*8.47);
    float glowArc = exp(-6.4*abs(r-1.))*smoothstep(-.02,.21,moonGap)
        *smoothstep(.037,.17,separation)*(1.-smoothstep(.2,1.87,separation));
    float spill = total*exp(-abs(moonGap)*65.)*.038;
    return result+photosphere+gain*vec3(1.13,1.12,1.16)*(lens*highlight*4.8+glowArc*.66+spill);
  }

  vec3 weatherSky(vec3 col,vec3 dir,float skyMask,vec3 albedo) {
    if(uStorm <= .001) return col;
    float day = mix(.066,1.,1.-uNightSkyVis);
    vec2 p = dir.xz / (.14+max(0.,dir.y));
    vec2 drift = vec2(.031,.009)*uTime;
    float roll = cloudNoise(1.48*p+drift);
    float pattern = cloudNoise(3.7*p+roll*1.5+drift*1.6);
    float value = (.19+.52*roll+.19*pattern-.135*max(dir.y,0.))*(1.-uStorm*.54);
    vec3 cloud = mix(vec3(.42,.54,.69),vec3(.7,.78,.86),uSnow) * value*day;
    float mist = .1 + .32*(1.-smoothstep(.0,.42,abs(dir.y)));
    // Daytime cumulus and distant terrain share an authored mask. Lift the
    // foreground into the same mist, leaving its silhouette legible.
    vec3 haze = mix(vec3(.24,.32,.416),vec3(.38,.45,.52),uSnow)*day;
    haze *= .88+.12*roll;
    cloud = mix(haze,cloud,smoothstep(-.09,.23,dir.y));
    float coverage = mix(mist,.912,skyMask);
    coverage = mix(coverage, .82, (1.-skyMask) * smoothstep(.08,.55,dir.y));
    float gray = dot(col,vec3(.22,.69,.09));
    col = mix(col,vec3(.78,.92,1.08)*gray,.52*uStorm);
    #ifdef RIDGE_SKIRT
      // Carry the frost beyond the grass to the exposed shoulders of the
      // photographed rock. Dark crevices hold less snow than light faces.
      float stone=smoothstep(-.045,.26,-dir.y)*(1.-skyMask);
      float dust=smoothstep(.12,.92,uStorm)*uSnow*stone;
      col+=vec3(.044,.061,.092)*dust*(.3+.7*smoothstep(.001,.024,gray));
    #endif
    #ifdef ALPINE_TURF
      if (uSnow>.5 && skyMask<.999) {
        // Measure exposure on the ungraded landscape, so snow sticks to
        // the same ledges at noon, dusk and under moonlight.
        float value=dot(albedo,vec3(.22,.68,.10));
        float grass=smoothstep(.014,.125,min(albedo.r,albedo.g)-albedo.b)
                    *(1.-smoothstep(.085,.23,albedo.r-albedo.g));
        float lip=smoothstep(.24,.69,value);
        float fall=smoothstep(.42,.995,uStorm);
        float ground=1.-smoothstep(-.36,.065,dir.y);
        float mass=clamp(.87*lip+.92*grass+.21*ground,0.,1.);
        float snow=fall*mass*(1.-skyMask);
        float grain=min(1.,value);
        vec3 daylight=vec3(.85,.94,1.06)*(.112+.592*pow(grain,1.78));
        daylight+=vec3(.13,.135,.15)*grass*lip;
        vec3 fill=vec3(.87,.99,1.21)*(.026+.081*value*value);
        vec3 pack=mix(fill,daylight,clamp(1.76*(uPanoramaGrade.g-.009),0.,1.));
        col=mix(col,pack,snow);
        float shelf=smoothstep(.10,.34,value)*(1.-skyMask)*fall;
        col+=vec3(.006,.009,.013)*shelf;
        coverage*=1.-.23*snow;
      }
    #endif
    return mix(col,cloud,uStorm*coverage);
  }
`;
