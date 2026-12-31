import type { RoomManifest, SeatPoint, SunPathSpec, Vec3, ViewManifest, WaterRegionSpec } from '../types/catalog';

export interface SeatPose {
  x: number;
  floorY: number;
  eyeY: number;
  z: number;
  yawRadians: number;
}

export interface EvaluatedSunState {
  hour: number;
  azimuthDegrees: number;
  elevationDegrees: number;
  directionToSun: Vec3; // unit vector in View-local +Y-up (-Z forward, +X east) frame
  phaseElevation: number; // sky illumination above the broad, local horizon
  goldenLight: number;
  panoramaGrade: Vec3;
  nightBlend: number; // 0 = day panorama, 1 = night panorama
  nightSkyVisibility: number; // 0 = bright day, 1 = full stars/night sky
  daySkyIntensity: number; // 0 = night, 1 = bright day atmosphere
  sunLightColor: Vec3;
  sunLightLux: number;
  ambientEV: number;
  suggestRoomLightsOn: boolean;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Right-handed rotation of a 3D vector around the +Y axis by `yawRadians`,
 * matching Three.js `Object3D.rotation.y = yawRadians`:
 *   x' =  cos(yaw) * x + sin(yaw) * z
 *   z' = -sin(yaw) * x + cos(yaw) * z
 */
export function rotateYawY(v: Vec3, yawRadians: number): Vec3 {
  const c = Math.cos(yawRadians);
  const s = Math.sin(yawRadians);
  return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
}

/**
 * World-space forward unit vector for a Three.js camera, XR rig, or View root
 * whose local forward is (0, 0, -1) rotated by `rotation.y = yawRadians`.
 */
export function forwardVectorFromYaw(yawRadians: number): Vec3 {
  return rotateYawY([0, 0, -1], yawRadians);
}

/**
 * Three.js PMREM equirectangular IBL places u=0.5 along +X, whereas Locus Package v2
 * equirectangular panoramas place u=0.5 along -Z (+90° around +Y from +X).
 */
export function computeViewEnvironmentRotationY(viewYawRadians: number): number {
  return viewYawRadians + Math.PI / 2;
}

/**
 * Exact Locus Package v2 seat placement from Room visual bounds + teleport point.
 * Coordinates are right-handed metric, +Y up, -Z forward.
 *
 * Per Locus Package v2 (`locusplace-format.md`), `seat.yawRadians` is a Room-model rotation
 * about +Y in the world frame bringing the seat's authored facing to world -Z. Because Locus Web
 * keeps the Room stationary and rotates the viewer/XR rig inside it, the viewer's yaw inside
 * Room coordinates is `-seat.yawRadians`.
 */
export function computeSeatPose(room: RoomManifest, seat: SeatPoint): SeatPose {
  const [minX, minY, minZ] = room.bounds.min;
  const [maxX, , maxZ] = room.bounds.max;
  const x = minX + seat.anchorXZ[0] * (maxX - minX);
  const z = minZ + seat.anchorXZ[1] * (maxZ - minZ);
  const floorY = minY + seat.sourceFloorOffset;
  const eyeY = floorY + seat.eyeHeight;
  return {
    x,
    floorY,
    eyeY,
    z,
    yawRadians: -seat.yawRadians,
  };
}

/**
 * Model-space yaw facing the selected View's straight-ahead direction (-Z in View space).
 * Uses space.json `viewForwardYawRadians` when authored; otherwise defaults to first seat's `yawRadians`.
 */
export function computeRoomViewForwardYaw(room: RoomManifest): number {
  if (typeof room.viewForwardYawRadians === 'number' && Number.isFinite(room.viewForwardYawRadians)) {
    return room.viewForwardYawRadians;
  }
  return room.seats[0]?.yawRadians ?? 0;
}

/**
 * Vertical Y coordinate of the View's ground plane in Room-local coordinates.
 */
export function computeViewGroundY(room: RoomManifest): number {
  const minY = room.bounds.min[1];
  if (typeof room.viewGroundFloorOffsetMeters === 'number' && Number.isFinite(room.viewGroundFloorOffsetMeters)) {
    return minY + room.viewGroundFloorOffsetMeters;
  }
  const firstFloorOffset = room.seats[0]?.sourceFloorOffset ?? 0;
  return minY + firstFloorOffset;
}

/**
 * Keep water out of rooms it could intersect. A horizontal surface entirely
 * below the room is already occluded by real geometry. Cutting a box there
 * would expose a strip of static background around every irregular deck edge.
 */
export function needsWaterCutout(roomMinY: number, groundY: number, region: WaterRegionSpec): boolean {
  if (region.blend?.roomKeepOut === false) return false;
  const q = region.pose?.orientationXYZW;
  const tilted = q && (Math.abs(q[0]) > 1e-6 || Math.abs(q[2]) > 1e-6);
  return !!tilted || groundY + (region.pose?.translationMeters?.[1] ?? 0) >= roomMinY - 0.001;
}

/**
 * Total Y-axis rotation (radians) applied to the View root inside the stationary Room so View
 * forward (-Z, panorama u=0.5) aligns with the Room's View-forward direction (`-roomForward`
 * in Room-local space), plus the View's authored `initialYawDegrees`.
 */
export function computeViewRootYawRadians(room: RoomManifest, view: ViewManifest): number {
  const roomForward = computeRoomViewForwardYaw(room);
  const viewInitialRad = ((view.panorama.initialYawDegrees ?? 0) * Math.PI) / 180;
  // Positive initialYawDegrees shifts panorama eastward (+X), equivalent to rotating the sky around +Y by -viewInitialRad
  return -roomForward - viewInitialRad;
}

/**
 * Convert azimuth (degrees, 0 = forward -Z, +90 = east +X) and elevation (degrees, +90 = zenith +Y)
 * into a right-handed +Y-up unit vector in View-local coordinates.
 */
export function azElToDirection(azimuthDegrees: number, elevationDegrees: number): Vec3 {
  const az = (azimuthDegrees * Math.PI) / 180;
  const el = (elevationDegrees * Math.PI) / 180;
  const cosEl = Math.cos(el);
  return [Math.sin(az) * cosEl, Math.sin(el), -Math.cos(az) * cosEl];
}

/**
 * Planckian blackbody approximation (1800K..12000K) returning linear RGB in [0, 1].
 */
export function kelvinToLinearRGB(kelvin: number): Vec3 {
  const t = clamp(kelvin, 1500, 15000) / 100;
  let r: number;
  let g: number;
  let b: number;

  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }

  const srgbToLin = (v: number) => Math.pow(clamp(v / 255, 0, 1), 2.2);
  return [srgbToLin(r), srgbToLin(g), srgbToLin(b)];
}

function sampleColorStops(stops: Array<{ elevationDegrees: number; color: Vec3 }>, elev: number): Vec3 {
  if (!stops.length) return [1, 1, 1];
  if (elev <= stops[0].elevationDegrees) return [...stops[0].color] as Vec3;
  const last = stops[stops.length - 1];
  if (elev >= last.elevationDegrees) return [...last.color] as Vec3;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (elev >= a.elevationDegrees && elev <= b.elevationDegrees) {
      const span = b.elevationDegrees - a.elevationDegrees || 1e-6;
      const t = (elev - a.elevationDegrees) / span;
      return [
        lerp(a.color[0], b.color[0], t),
        lerp(a.color[1], b.color[1], t),
        lerp(a.color[2], b.color[2], t),
      ];
    }
  }
  return [1, 1, 1];
}

function sampleAmbientEVStops(stops: Array<{ elevationDegrees: number; ambientEV?: number }>, elev: number): number {
  if (!stops.length) return 0;
  if (elev <= stops[0].elevationDegrees) return stops[0].ambientEV ?? 0;
  const last = stops[stops.length - 1];
  if (elev >= last.elevationDegrees) return last.ambientEV ?? 0;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (elev >= a.elevationDegrees && elev <= b.elevationDegrees) {
      const span = b.elevationDegrees - a.elevationDegrees || 1e-6;
      const t = (elev - a.elevationDegrees) / span;
      return lerp(a.ambientEV ?? 0, b.ambientEV ?? 0, t);
    }
  }
  return 0;
}

export const sunArcs = ['summer','equinox','winter','authored'] as const;
export type SunArc = typeof sunArcs[number];

/**
 * Local solar time, not civil time. At northern latitudes the scene faces
 * south. East is on the left. Package v2.0.1 defaults specify latitude
 * 25° and ecliptic longitude 60°. No device location or date needed.
 * https://aa.usno.navy.mil/faq/sun_approx
 * https://gml.noaa.gov/grad/solcalc/solareqns.PDF
 */
export function solarAngles(hour:number, season:number, latitude=25) {
  const rad=Math.PI/180;
  const sinDeclination=Math.sin(23.4393*rad)*Math.sin(season*rad);
  const cosDeclination=Math.sqrt(1-sinDeclination*sinDeclination);
  const h=(hour-12)*Math.PI/12;
  const cosLat=Math.cos(latitude*rad), sinLat=Math.sin(latitude*rad);
  const west=cosDeclination*Math.sin(h);
  const south=sinLat*cosDeclination*Math.cos(h)-cosLat*sinDeclination;
  const up=cosLat*cosDeclination*Math.cos(h)+sinLat*sinDeclination;
  return {
    elevationDegrees:Math.atan2(up,Math.hypot(south,west))/rad,
    azimuthDegrees:Math.atan2(west,south)/rad,
  };
}

export function ridgeHeight(profile:Float32Array|undefined, azimuth:number):number {
  if (!profile?.length) return 0;
  const w=profile.length, u=azimuth/360+.5;
  const i=(u-Math.floor(u))*w-.5;
  const a=Math.floor(i), x=(a+w)%w;
  return lerp(profile[x],profile[(x+1)%w],i-a);
}

// The geographic clock still controls the altitude and the length of day.
// Register the setting ray of each seasonal orbit to the Room's west-southwest
// horizon. This is a constant yaw for the whole orbit, never a camera follow.
const season = {summer:60, equinox:0, winter:270};
function settingAngle(longitude:number) {
  const rad = Math.PI / 180;
  // At elevation zero cos(azimuth from south) = -sin(declination)/cos(latitude).
  return Math.acos(-Math.sin(23.4393*rad)*Math.sin(longitude*rad)/Math.cos(25*rad))/rad;
}
const sunsetAngles = {
  summer:settingAngle(season.summer), equinox:90, winter:settingAngle(season.winter), authored:90,
};

/** View-local azimuth of the Room's principal seat, including the panorama offset. */
export function roomSunsetAzimuth(room:RoomManifest, view:ViewManifest):number {
  return (computeViewRootYawRadians(room,view) + (room.seats[0]?.yawRadians ?? 0))*180/Math.PI;
}

function sunAngles(sunPath:SunPathSpec, hour:number, arc:SunArc, noonElevation?:number, sunsetAzimuth?:number) {
  const maxElev = clamp(noonElevation ?? sunPath.maxElevationDegrees ?? 60, 10, 85);
  const progress = (hour - 6) / 12;
  const angles = arc==='authored' ? {
    elevationDegrees:Math.sin(Math.PI * progress) * maxElev,
    azimuthDegrees:180 * progress - 90,
  } : solarAngles(hour,season[arc]);
  if (sunsetAzimuth !== undefined) {
    const bearing = angles.azimuthDegrees + sunsetAzimuth - sunsetAngles[arc];
    angles.azimuthDegrees = bearing - 360*Math.floor((bearing+180)/360);
  }
  return angles;
}

/** Choose the first camera shot of the sun above the visible ridge, not
 * a fixed time in deep shade. Step out from noon then refine the crossing. */
export function lowSunHour(sunPath:SunPathSpec, arc:SunArc, ridge:Float32Array|undefined, dusk:boolean, sunsetAzimuth?:number):number {
  const sign=dusk ? 1 : -1;
  const visible=(offset:number)=>{
    const {elevationDegrees,azimuthDegrees}=sunAngles(sunPath,12+offset*sign,arc,undefined,sunsetAzimuth);
    return elevationDegrees>ridgeHeight(ridge,azimuthDegrees)+3.5;
  };
  let lo=0;
  while(lo<11.9 && visible(lo+.1)) lo+=.1;
  let hi=lo+.1;
  for(let i=0;i<10;i++){
    const mid=(lo+hi)*.5;
    if(visible(mid)) lo=mid; else hi=mid;
  }
  return 12+sign*lo;
}

/**
 * The disc can be hidden by a single tree. Light reaching the rest of the
 * valley is set by a much wider sector of sky. A symmetric triangular
 * kernel avoids an exposure jump as the sun passes a notch in the ridge.
 * Fade back to the unmodified orbit once clear of the mountains.
 */
export function daylightElevation(profile:Float32Array|undefined, azimuth:number, elevation:number) {
  if (!profile?.length || elevation>=42) return elevation;
  let height=0;
  for (let i=-11; i<=11; i++) {
    height+=ridgeHeight(profile,azimuth+.56*i)*(12-Math.abs(i));
  }
  const broad=clamp(height/144,0,16);
  return elevation - broad*(1-smoothstep(7,26,elevation-broad));
}

export function evaluateSunPath(sunPath: SunPathSpec, rawHour: number, arc:SunArc='authored',
    ridge?:Float32Array, noonElevation?:number, sunsetAzimuth?:number): EvaluatedSunState {
  const hour = Number.isFinite(rawHour) ? ((rawHour % 24) + 24) % 24 : 12;
  const {elevationDegrees,azimuthDegrees}=sunAngles(sunPath,hour,arc,noonElevation,sunsetAzimuth);
  const directionToSun = azElToDirection(azimuthDegrees, elevationDegrees);

  const phaseElevation=daylightElevation(ridge,azimuthDegrees,elevationDegrees);
  const goldenLight=sunPath.daySky ? smoothstep(-5,1,phaseElevation)*(1-smoothstep(2,20,phaseElevation)) : 0;
  const panoramaGrade: Vec3 = sunPath.panoramaGrade?.stops?.length
    ? sampleColorStops(sunPath.panoramaGrade.stops, phaseElevation)
    : (() => {
        const dayFactor = smoothstep(-10, 12, phaseElevation);
        const warmFactor = Math.exp(-Math.pow((phaseElevation - 3) / 9, 2));
        return [
          lerp(0.08, 1.0, dayFactor) + warmFactor * 0.14,
          lerp(0.11, 1.0, dayFactor) + warmFactor * 0.04,
          lerp(0.18, 1.0, dayFactor) - warmFactor * 0.08,
        ] as Vec3;
      })();

  const dayElev = sunPath.panoramaBlend?.dayElevationDegrees ?? -1;
  const nightElev = sunPath.panoramaBlend?.nightElevationDegrees ?? -12;
  const nightBlend = sunPath.panoramaBlend?.url
    ? clamp((dayElev - phaseElevation) / Math.max(0.5, dayElev - nightElev), 0, 1)
    : 0;

  const nightSkyVisibility = 1 - smoothstep(-12, -2, phaseElevation);
  const daySkyIntensity = smoothstep(-10, 5, phaseElevation);

  const sunLightColor: Vec3 = sunPath.light?.stops?.length
    ? sampleColorStops(sunPath.light.stops, phaseElevation)
    : kelvinToLinearRGB(lerp(2400, 5800, smoothstep(-2, 24, phaseElevation)));

  const ambientEV = sunPath.light?.stops?.length
    ? sampleAmbientEVStops(sunPath.light.stops, phaseElevation)
    : lerp(-2.6, 0.0, smoothstep(-12, 18, phaseElevation));

  const peakLux = sunPath.peakIlluminanceLux ?? 6000;
  const nightLux = sunPath.nightIlluminanceLux ?? 0;
  const sunStrength = smoothstep(-2, 14, elevationDegrees);
  const sunLightLux = lerp(nightLux, peakLux, sunStrength);

  return {
    hour,
    azimuthDegrees,
    elevationDegrees,
    directionToSun,
    phaseElevation,
    goldenLight,
    panoramaGrade,
    nightBlend,
    nightSkyVisibility,
    daySkyIntensity,
    sunLightColor,
    sunLightLux,
    ambientEV,
    suggestRoomLightsOn: elevationDegrees < 5,
  };
}
