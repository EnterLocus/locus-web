// A broken coastal cumulus layer for surveyed, sun-free coasts whose
// author enabled fair-weather clouds. The sky and its reflection share
// the same moving field in View space. No eye-relative axes or history.
export const marineClouds = /* glsl */ `
#ifdef MARINE_CLOUDS
  vec4 fairWeather(vec3 dir) {
    float light=smoothstep(.003,.15,uSunDir.y);
    float amount=light*(1.-smoothstep(.0,.63,uStorm))*(1.-uSolar)*(1.-uLunar);
    float y=dir.y;
    if(amount<.001 || y<=.041 || y>.79) return vec4(0.);
    // A cloud base at a fixed height. Earth curvature limits the
    // farthest footprint before the band dissolves into coastal haze.
    vec2 wind=vec2(.00193,.00076)*(uTime*uCloudsSpeed);
    vec2 p=dir.xz/sqrt(.0091+y*y);
    vec2 air=p+wind;
    float anvil=cloudNoise(air*1.03+vec2(25.1,48.8));
    float ridge=cloudNoise(air*2.16+vec2(21.3,157.2)+.61*anvil-.14*wind);
    float wisp=cloudNoise(air*32.1+2.7*ridge-.39*wind);
    float density=.61*anvil+.35*ridge+.16*wisp;
    float high=smoothstep(.21,.74,y);
    float low=smoothstep(.041,.144,y);
    float cloud=smoothstep(.585,.749,density-.158*high);
    float deck=cloud*low*(1.-high);
    float mu=max(.0,dot(dir,uSunDir));
    // A cooler underside, warm shoulder and backlit, ragged contours.
    float depth=smoothstep(.04,.61,y);
    float corona=pow(mu,8.)*(1.-cloud)*.62;
    float bright=clamp(.23+.54*depth+.41*(wisp-.34)+.53*(ridge-.42)-.26*anvil,0.,1.);
    vec3 shade=mix(vec3(.39,.48,.625),vec3(1.54,1.58,1.62),bright);
    shade+=vec3(1.46,1.41,1.32)*corona;
    shade=mix(shade,shade*vec3(1.31,.69,.44),.86*uAmber);
    return vec4(shade,amount*deck*.93);
  }
#endif
`;
