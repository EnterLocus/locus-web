import { cdnUrl } from '../core/assets';

/** Lazy two-page working set. A bad preview must never disable travel. */
export class PlaceThumbnails {
  private readonly entries = new Map<string, HTMLImageElement>();
  constructor(private readonly redraw: () => void) {}

  draw(c: CanvasRenderingContext2D, url: string, x: number, y: number, w: number, h: number): boolean {
    let img = this.entries.get(url);
    if (!img) {
      if (this.entries.size >= 12) {
        const [key, oldest] = this.entries.entries().next().value!;
        oldest.onload = null;
        this.entries.delete(key);
      }
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = this.redraw;
      img.src = url.startsWith('./places/') || url.startsWith('data:image/') ? url : cdnUrl(url);
    } else this.entries.delete(url);
    this.entries.set(url, img);
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) return false;

    const scale = Math.min(img.naturalWidth / w, img.naturalHeight / h);
    const sw = w * scale, sh = h * scale;
    c.save();
    c.beginPath();
    c.roundRect(x, y, w, h, 12);
    c.clip();
    c.drawImage(img, (img.naturalWidth-sw)/2, (img.naturalHeight-sh)/2, sw, sh, x, y, w, h);
    c.restore();
    return true;
  }

  clear(): void {
    for (const img of this.entries.values()) img.onload = null;
    this.entries.clear();
  }
}
