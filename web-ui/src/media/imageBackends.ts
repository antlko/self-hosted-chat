import type { Bitmap, Ctx2D, ImageBackend, Surface } from './image';

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type AnyCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Drawable = CanvasImageSource;

interface ImgBitmap extends Bitmap {
  img?: HTMLImageElement;
}
interface Own extends Surface {
  canvas: AnyCanvas;
}

const drawable = (x: Bitmap | Surface): Drawable => {
  const s = x as Partial<Own> & ImgBitmap;
  return (s.canvas ?? s.img ?? x) as unknown as Drawable;
};

function wrap(canvas: AnyCanvas, ctx: AnyCtx, toBlob: (q: number) => Promise<Blob>): Surface {
  const c2: Ctx2D = {
    setTransform: (a, b, c, d, e, f) => ctx.setTransform(a, b, c, d, e, f),
    drawImage: (src, dx, dy, dw, dh) => (dw === undefined || dh === undefined ? ctx.drawImage(drawable(src), dx, dy) : ctx.drawImage(drawable(src), dx, dy, dw, dh)),
    get fillStyle() {
      return ctx.fillStyle as string;
    },
    set fillStyle(v: string) {
      ctx.fillStyle = v;
    },
    fillRect: (x, y, w, h) => ctx.fillRect(x, y, w, h),
    get imageSmoothingQuality() {
      return ctx.imageSmoothingQuality;
    },
    set imageSmoothingQuality(v) {
      ctx.imageSmoothingQuality = v;
    },
  };
  const s: Own = {
    canvas,
    get width() {
      return canvas.width;
    },
    get height() {
      return canvas.height;
    },
    ctx: c2,
    toJpeg: toBlob,
    rgb() {
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!];
    },
    release() {
      canvas.width = 0; // iOS keeps canvas backing stores alive until resized: shrink explicitly
      canvas.height = 0;
    },
  };
  return s;
}

function decode(file: Blob, orientation: 'from-image' | 'none'): Promise<Bitmap> {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file, { imageOrientation: orientation }).catch(() => createImageBitmap(file)) as Promise<Bitmap>;
  }
  if (typeof document === 'undefined') return Promise.reject(new Error('no decoder'));
  // Very old engines: <img> applies EXIF itself (image-orientation: from-image is the default)
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const b: ImgBitmap = { width: img.naturalWidth, height: img.naturalHeight, close: () => undefined, img };
      resolve(b);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode'));
    };
    img.src = url;
  });
}

/** DOM canvas backend (main thread). */
export function canvasBackend(): ImageBackend {
  return {
    decode,
    surface(w, h) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      return wrap(c, ctx, (q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', q)));
    },
  };
}

/** OffscreenCanvas backend (worker or main thread). */
export function offscreenBackend(): ImageBackend {
  return {
    decode,
    surface(w, h) {
      const c = new OffscreenCanvas(w, h);
      return wrap(c, c.getContext('2d')!, (q) => c.convertToBlob({ type: 'image/jpeg', quality: q }));
    },
  };
}
