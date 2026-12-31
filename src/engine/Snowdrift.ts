// Wind deposition on the mountain turf. Bounds for both the high ridge
// and the near meadow are shared with the stereo visibility survey.
export const snowCrest = 3.2;
export const snowMound = .34;

export const snowHeight = /* glsl */ `
    // Pile snow in the lee of a crest. The two scales are in metres and
    // shared across neighbouring tiles. Grass is buried by the new surface.
    uniform float uSnow, uPower, uRoofOn;
    uniform vec4 uRoofBounds;
    varying float vSnowDepth, vSnowRise;
    centroid varying vec2 vBankXZ;
    float drifting(vec2 ground) {
      float room = 1.;
      if (uRoofOn>.5) {
        vec2 d = abs((ground-uRoofBounds.xy)*uRoofBounds.zw-.5)-.5;
        room=smoothstep(.22,1.8,length(max(d,vec2(0.))/uRoofBounds.zw));
      }
      float mass = smoothstep(.18,.95,uPower)*room;
      vec2 x = mat2(.80,-.60,.60,.80)*ground;
      float zone = smoothstep(17.,82.,length(x));
      float swell = 0., fold = 0.;
      if (zone>.0) {
        float roll = fieldNoise(x*.018-5.) + .26*fieldNoise(x*.06);
        swell = ${snowCrest.toFixed(2)}*smoothstep(.28,1.10,roll);
      }
      if (zone<1.) {
        float g = fieldNoise(.153*x+15.);
        vec2 bank = x * vec2(.165,.313) + g*.7;
        float leeward = fieldNoise(bank+32.) + .23*(fieldNoise(bank*2.18)-.5);
        fold = smoothstep(.21,.88,leeward)*${(snowMound-.05).toFixed(2)} + g*.050;
        vec2 bore = vec2(.126,-.135);
        vSnowRise = mass*(fieldNoise(bank+32.-bore)-fieldNoise(bank+32.+bore))*(1.-zone);
      }
      return mass*mix(fold,swell,zone);
    }
`;

export const snowProjection = /* glsl */ `
      #include <project_vertex>
      vSnowRise = vSnowDepth = 0.;
      vBankXZ=vec2(0.);
      if (uSnow>.5) vBankXZ=(modelMatrix*vec4(transformed,1.)).xz;
      if (uSnow>.5 && uPower>.18) {
        vSnowDepth = drifting(vBankXZ);
        mvPosition.xyz += mat3(viewMatrix)[1]*vSnowDepth;
        gl_Position = projectionMatrix*mvPosition;
      }
`;

export const powderLight = /* glsl */ `
      mat3 toGround = transpose(mat3(viewMatrix));
      vec3 normalUp = toGround*nonPerturbedNormal;
      // Wind scours the windward side of each drift. Long dunes turn
      // gradually across the hillside. The finer ribs are irregular.
      vec2 x = mat2(.916,-.4,.4,.916)*vBankXZ;
      float farHill = smoothstep(10.,92.,length(vViewPosition));
      float exposure = smoothstep(.28,.93,normalUp.y);
      float swale = fieldNoise(x*.103);
      float width = grainWidth;
      vec2 w = x*vec2(.136,.35) + 1.25*swale;
      float ribs = fieldNoise(w+.21);
      float edge = fieldNoise(w-vec2(-.093,.18)) - fieldNoise(w+vec2(-.093,.18));
      float hill = fieldNoise(x*.017)+.31*fieldNoise(x*.054);
      float sunlight = clamp(groundGrade.g*2.04,0.,1.);
      float depth = smoothstep(.015,.206,vSnowDepth);
      float streak = .11*(ribs-.5)+.198*edge+.76*vSnowRise;
      // Short striations run together as the slope falls away.
      if(width<.41) {
        float curl = fieldNoise(x*vec2(.41,.61)+ribs+swale);
        vec2 wake = x*vec2(.85,1.64)+vec2(.7,1.9)*(ribs+.87*curl+.42*swale);
        float up = fieldNoise(wake+vec2(.15,-.29));
        float lee = fieldNoise(wake+vec2(-.15,.29));
        float lip = smoothstep(.21,.81,up) - smoothstep(.26,.81,lee);
        lip *= (.018+.066*curl+.135*curl*curl*curl)*(.19+.81*smoothstep(.05,.55,ribs));
        vec2 fine = wake*vec2(3.17,4.36) + 1.91*up;
        float rib = fieldNoise(fine)-.5;
        float f=1.-smoothstep(.01,.067,width);
        // Independent grain directions in surface space. Taper before
        // a crystal spans less than two fragments in either eye.
        float dust=fieldNoise(x*51.+rib)-.5;
        float sugar=fieldNoise(mat2(106.,-88.,88.,106.)*x)-.5;
        float grain=.047*dust*(1.-smoothstep(.002,.017,width))
                   +.066*sugar*(1.-smoothstep(.001,.007,width));
        streak += (lip+.084*rib*f+grain)*(1.-smoothstep(.032,.32,width));
      }
      float shape = dot(normalUp.xz,vec2(.87,.5))*.52;
      float relief = .913+.14*(swale-.5) + .148*(depth-.42) + streak + shape;
      relief=mix(relief,.92+.49*(hill-.65)+1.47*shape,farHill);
      vec3 ice = mix(vec3(.36,.50,.83),vec3(.962,.994,1.),smoothstep(.49,1.19,relief));
      vec3 late = vec3(.038,.049,.074);
      vec3 powder = (ice*sunlight*.57 + late)*clamp(relief,.336,1.54);
      vec3 shaded = mix(outgoingLight,vec3(dot(outgoingLight,vec3(.24,.68,.08))),.52);
      vec3 snow = mix(shaded*(.29+.49*sunlight),powder,.93*exposure);
      outgoingLight=mix(outgoingLight,snow,pow(min(1.,.98*frost+.12*depth*frost),.63));
`;
