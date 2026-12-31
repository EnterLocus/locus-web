// Produce bottom-up raw channels without decoding a large image on the
// presentation thread. 8K uses a short canvas instead of a second 128 MiB
// backing store. The complete texture crosses the worker boundary by transfer.
self.onmessage = async ({ data }: { data: { blob: Blob; mono: boolean } }) => {
  const { blob, mono } = data;
  let source: ImageBitmap | VideoFrame | undefined;
  let decoder: ImageDecoder | undefined;
  try {
    let width: number, height: number;
    if (typeof ImageDecoder !== 'undefined' && await ImageDecoder.isTypeSupported(blob.type)) {
      decoder = new ImageDecoder({
        data: blob.stream(), type: blob.type, colorSpaceConversion: 'none', preferAnimation: false,
      });
      source = (await decoder.decode()).image;
      width = source.displayWidth;
      height = source.displayHeight;
    } else {
      source = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      width = source.width;
      height = source.height;
    }
    const step = Math.min(height, 512);
    const canvas = new OffscreenCanvas(width, step);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas is unavailable');
    const bytes = new Uint8Array(width * height * (mono ? 1 : 4));
    for (let row = 0; row < height; row += step) {
      const rows = Math.min(height - row, step);
      ctx.setTransform(1, 0, 0, -1, 0, rows);
      // Clip the full image to the backing store. The nine-argument
      // drawImage with a source crop can read a different band in
      // WebKit when the bitmap is flipped into a short worker canvas.
      ctx.drawImage(source, 0, row + rows - height);
      const rgba = ctx.getImageData(0, 0, width, rows).data;
      if (mono) {
        for (let i = 0; i < width * rows; i++) bytes[width * row + i] = rgba[4 * i];
      } else {
        bytes.set(rgba, 4 * width * row);
      }
    }
    self.postMessage({ width, height, bytes }, { transfer: [bytes.buffer] });
  } catch {
    self.postMessage(null);
  } finally {
    source?.close();
    decoder?.close();
  }
};
