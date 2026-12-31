/**
 * High-DPI frosted glass theme, typography, layout metrics, and crisp 24×24
 * stroke Path2D icons for the Locus WebXR spatial UI.
 *
 * Aligns visually with Locus Web (`src/styles.css`) and visionOS spatial glass.
 */

export const LOGICAL_W = 1080;
export const LOGICAL_H = 740;
export const DPR = 2;
export const CANVAS_W = LOGICAL_W * DPR;
export const CANVAS_H = LOGICAL_H * DPR;

export const PANEL_WIDTH = 1.38;
export const PANEL_HEIGHT = (PANEL_WIDTH * LOGICAL_H) / LOGICAL_W;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const LAYOUT = {
  sheet: { x: 38, y: 34, w: 1004, h: 554, r: 28, padX: 26 },
  sheetHeaderH: 68,
  sheetGap: 24,
  dock: { y: 612, h: 76, r: 38, maxW: 1020 },
  entryHint: { y: 554, h: 40, r: 20 },
  dismissHint: { y: 615, h: 58, r: 29, minW: 180, maxW: 680 },
  placesGrid: { x: 64, y: 118, w: 920, h: 454, cols: 3, gap: 16, cardW: 296, cardH: 176, cardR: 16 },
  steps: { x: 76, y: 376, w: 928, h: 316, r: 28 },
} as const;

export const COLORS = {
  // High-contrast frosted-glass palette (crisp typography in Quest & AVP VR)
  glassTop: 'rgba(13, 18, 27, 0.90)',
  glassBottom: 'rgba(9, 13, 20, 0.94)',
  dockTop: 'rgba(15, 21, 31, 0.91)',
  dockBottom: 'rgba(9, 13, 20, 0.95)',
  pillGlassTop: 'rgba(14, 19, 28, 0.90)',
  pillGlassBottom: 'rgba(9, 13, 20, 0.94)',
  // Crisp 1px top specular edge tapering softly at bottom
  borderTop: 'rgba(255, 255, 255, 0.25)',
  borderBottom: 'rgba(255, 255, 255, 0.09)',
  innerHighlight: 'rgba(255, 255, 255, 0.08)',
  divider: 'rgba(255, 255, 255, 0.16)',
  hairline: 'rgba(255, 255, 255, 0.12)',

  accent: '#f5cd89',
  accentBright: '#ffd796',
  accentBg: 'rgba(243, 200, 130, 0.20)',
  accentHoverBg: 'rgba(243, 200, 130, 0.30)',
  accentBorder: 'rgba(243, 200, 130, 0.68)',

  text: '#f7f9fc',
  textSoft: 'rgba(245, 248, 252, 0.92)',
  muted: '#aebbc9',
  dim: 'rgba(174, 187, 201, 0.64)',
  darkInk: '#17110d',

  pillBg: 'rgba(255, 255, 255, 0.07)',
  pillHover: 'rgba(255, 255, 255, 0.15)',
  pillBorder: 'rgba(255, 255, 255, 0.11)',
  pillHoverBorder: 'rgba(255, 255, 255, 0.26)',
  segTrack: 'rgba(255, 255, 255, 0.06)',

  dangerHoverBg: 'rgba(235, 92, 76, 0.24)',
  dangerHoverBorder: 'rgba(245, 118, 102, 0.56)',
  dangerText: '#ffb3a7',
  errorText: '#ffac9e',

  cardBg: 'rgba(255, 255, 255, 0.06)',
  cardHoverOverlay: 'rgba(255, 255, 255, 0.08)',
  ringTrack: 'rgba(255, 255, 255, 0.20)',
} as const;

export const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif';

export function spatialFont(size: number, weight = 550): string {
  // Slightly boost optical size and minimum stroke weight so CanvasTexture UI
  // stays crisp under binocular stereo sampling on Meta Quest and Vision Pro.
  const crispSize = size < 17 ? Math.round((size + 1.2) * 10) / 10 : size;
  const crispWeight = weight < 500 ? 500 : weight;
  return `${crispWeight} ${crispSize}px ${FONT_STACK}`;
}

/** Crisp 24×24 stroke SVG paths matching ViewerUI + AVP SF Symbols. */
export const ICON_PATHS = {
  places: 'M2.5 5.8 9 3l6 2.8L21.5 3v15.2L15 21l-6-2.8L2.5 21zM9 3v15.2M15 5.8V21',
  seat: 'M7 13V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v7M5 13h14v4a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-4ZM7 19v2m10-2v2',
  light:
    'M12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8ZM12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41',
  sky: 'M8 19.5a4 4 0 0 1-.2-8 5.4 5.4 0 0 1 10.55.88 3.61 3.61 0 1 1 .25 7.12zM4.5 10A4.6 4.6 0 0 1 12 6M8 2v1M3 4l.9 1M1 9h1',
  ride: 'M9 2.5h6a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4ZM8 18l-3 4m11-4 3 4M5 11h14M12 3v8M9 15h.1M14.9 15h.1M7 21h10',
  soundOn: 'M11 5 6 9H3v6h3l5 4V5ZM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13',
  soundOff: 'M11 5 6 9H3v6h3l5 4V5ZM22 9l-6 6m0-6 6 6',
  settings:
    'M10 2l-.6 2.2-2.2 1.2L5 5l-2.3 3.7 1.7 1.8v3l-1.7 1.8L5 19l2.2-.4 2.2 1.2L10 22h4l.6-2.2 2.2-1.2 2.2.4 2.3-3.7-1.7-1.8v-3l1.7-1.8L19 5l-2.2.4-2.2-1.2L14 2ZM12 8.7a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 1 0 0-6.6Z',
  help: 'M8.5 8.8a3.6 3.6 0 1 1 5.4 3.1c-1.4.85-1.9 1.45-1.9 2.9M12 18.6h.01',
  // AVP SF Symbol `rectangle.portrait.and.arrow.right`: rounded portrait door frame on left + exiting right arrow.
  exitVR:
    'M13.5 7V5a2 2 0 0 0-2-2h-6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-2M10 12h10.5M17 8.5 20.5 12 17 15.5',
  close: 'M18 6 6 18M6 6l12 12',
  chevronUp: 'M6 15l6-6 6 6',
  chevronDown: 'M6 9l6 6 6-6',
  chevronLeft: 'M15 6l-6 6 6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  // Clear bold pinch gesture icon (converging thumb & index fingertips meeting at top contact point).
  pinch:
    'M8.5 18.5C5.8 16.4 5.5 12.6 7.5 10.2L10.3 7.2M15.5 18.5c2.7-2.1 3-5.9 1-8.3L13.7 7.2M12 5.2a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 1 0 0-4.2Z',
  // Bold 3-bar menu glyph for controller dismiss countdown ring.
  menuKey: 'M5.5 7.5h13M5.5 12h13M5.5 16.5h13',
} as const;

export type IconName = keyof typeof ICON_PATHS;

const pathCache = new Map<IconName, Path2D>();

function getIconPath(name: IconName): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  let path = pathCache.get(name);
  if (!path) {
    path = new Path2D(ICON_PATHS[name]);
    pathCache.set(name, path);
  }
  return path;
}

export function drawGlassPanel(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  variant: 'sheet' | 'dock' | 'pill' = 'sheet',
): void {
  c.save();

  // Subtle ambient drop shadow behind floating glass surfaces
  c.shadowColor = variant === 'dock' ? 'rgba(0, 0, 0, 0.40)' : 'rgba(0, 0, 0, 0.44)';
  c.shadowBlur = variant === 'pill' ? 14 : 22;
  c.shadowOffsetX = 0;
  c.shadowOffsetY = variant === 'pill' ? 4 : 8;

  const fill = c.createLinearGradient(x, y, x, y + h);
  fill.addColorStop(
    0,
    variant === 'dock' ? COLORS.dockTop : variant === 'pill' ? COLORS.pillGlassTop : COLORS.glassTop,
  );
  fill.addColorStop(
    1,
    variant === 'dock' ? COLORS.dockBottom : variant === 'pill' ? COLORS.pillGlassBottom : COLORS.glassBottom,
  );

  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = fill;
  c.fill();

  // Clear shadow before inner highlight and specular hairline border
  c.shadowColor = 'transparent';
  c.shadowBlur = 0;
  c.shadowOffsetY = 0;

  // Soft top inner sheen for luminous visionOS glass depth
  const sheen = c.createLinearGradient(x, y, x, y + Math.min(h * 0.48, 80));
  sheen.addColorStop(0, COLORS.innerHighlight);
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  c.beginPath();
  c.roundRect(x + 1, y + 1, w - 2, Math.max(0, h - 2), Math.max(0, r - 1));
  c.fillStyle = sheen;
  c.fill();

  // Crisp 1px top specular border fading smoothly toward bottom
  const border = c.createLinearGradient(x, y, x, y + h);
  border.addColorStop(0, COLORS.borderTop);
  border.addColorStop(1, COLORS.borderBottom);
  c.beginPath();
  c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r);
  c.strokeStyle = border;
  c.lineWidth = 1;
  c.stroke();

  c.restore();
}

export interface PillStyle {
  active?: boolean;
  hover?: boolean;
  danger?: boolean;
  disabled?: boolean;
  ghost?: boolean;
}

export function drawPill(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  style: PillStyle = {},
): void {
  const { active, hover, danger, disabled, ghost } = style;
  c.save();
  c.beginPath();
  c.roundRect(x, y, w, h, r);

  if (disabled) {
    c.fillStyle = 'rgba(255, 255, 255, 0.04)';
    c.fill();
    c.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    c.lineWidth = 1;
    c.stroke();
    c.restore();
    return;
  }

  let fill: string | null = null;
  let stroke: string | null = null;
  if (danger && hover) {
    fill = COLORS.dangerHoverBg;
    stroke = COLORS.dangerHoverBorder;
  } else if (active) {
    fill = hover ? COLORS.accentHoverBg : COLORS.accentBg;
    stroke = COLORS.accentBorder;
  } else if (hover) {
    fill = COLORS.pillHover;
    stroke = COLORS.pillHoverBorder;
  } else if (!ghost) {
    fill = COLORS.pillBg;
    stroke = COLORS.pillBorder;
  }

  if (fill) {
    c.fillStyle = fill;
    c.fill();
  }
  if (stroke) {
    c.beginPath();
    c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r);
    c.strokeStyle = stroke;
    c.lineWidth = 1;
    c.stroke();
  }
  c.restore();
}

export function drawSegmentedTrack(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  c.save();
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = COLORS.segTrack;
  c.fill();
  c.beginPath();
  c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r);
  c.strokeStyle = COLORS.hairline;
  c.lineWidth = 1;
  c.stroke();
  c.restore();
}

export function drawIcon(
  c: CanvasRenderingContext2D,
  name: IconName,
  cx: number,
  cy: number,
  size: number,
  color: string,
  lineWidth = 1.85,
): void {
  const path = getIconPath(name);
  if (!path) return;
  const scale = size / 24;
  c.save();
  c.translate(cx - size / 2, cy - size / 2);
  c.scale(scale, scale);
  c.strokeStyle = color;
  c.lineWidth = lineWidth;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.stroke(path);
  c.restore();
}

export interface TextOpts {
  size: number;
  weight?: number;
  color?: string;
  align?: CanvasTextAlign;
  maxWidth?: number;
  minSize?: number;
}

export function drawText(
  c: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts: TextOpts,
): void {
  const { size, weight = 500, color = COLORS.text, align = 'center', maxWidth, minSize = 11 } = opts;
  c.save();
  c.fillStyle = color;
  let actualSize = size;
  c.font = spatialFont(actualSize, weight);
  if (maxWidth && maxWidth > 0) {
    const measured = c.measureText(text).width;
    if (measured > maxWidth) {
      actualSize = Math.max(minSize, Math.floor((size * maxWidth) / measured));
      c.font = spatialFont(actualSize, weight);
    }
  }
  c.textAlign = align;
  c.textBaseline = 'middle';
  if (maxWidth && maxWidth > 0) c.fillText(text, x, y, maxWidth);
  else c.fillText(text, x, y);
  c.restore();
}

export function drawCountdownRing(
  c: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  progress: number,
  icon: IconName,
): void {
  const clamped = Math.max(0, Math.min(1, progress));
  c.save();

  // Dim background ring track
  c.beginPath();
  c.arc(cx, cy, radius, 0, Math.PI * 2);
  c.strokeStyle = COLORS.ringTrack;
  c.lineWidth = 2.6;
  c.stroke();

  // Warm gold countdown sweep from 12 o'clock clockwise
  if (clamped > 0.005) {
    const start = -Math.PI / 2;
    const end = start + Math.PI * 2 * clamped;
    c.beginPath();
    c.arc(cx, cy, radius, start, end);
    c.strokeStyle = COLORS.accent;
    c.lineWidth = 2.8;
    c.lineCap = 'round';
    c.stroke();
  }

  drawIcon(c, icon, cx, cy, radius * 1.24, COLORS.text, 2.15);
  c.restore();
}

export function containsRect(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}
