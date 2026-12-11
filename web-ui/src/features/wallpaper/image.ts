/**
 * Custom wallpaper photo, processed on this device: decode (EXIF applied; a big picture is resized AT DECODE, never held at full size) ->
 * longest side <= 1280 px -> JPEG <= 300 KB, metadata stripped. Used for "for me" and for the shared photo (the app, not the peer, sets the size).
 */
import { AvatarError, MAX_FILE_BYTES, MAX_PIXELS, decodeImage, exifOrientation, sniffSize, stripJpegMetadata } from '../profile/avatarImage';
import { encodeUnder, fitLongSide, PHOTO_MAX_SIDE } from './model';

export type PhotoErrorCode = 'not-image' | 'too-large' | 'decode' | 'encode';

export async function processPhoto(file: Blob): Promise<Uint8Array> {
  let bmp: ImageBitmap;
  try {
    if (file.size === 0 || file.size > MAX_FILE_BYTES) throw new AvatarError(file.size ? 'too-large' : 'not-image');
    const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    const sz = sniffSize(head);
    if (sz && sz.w * sz.h > MAX_PIXELS) throw new AvatarError('too-large');
    if (file.type && !file.type.startsWith('image/')) throw new AvatarError('not-image');
    // already small (longest side <= 1280): decoded as is (the avatar helper would shrink it to a 512 px short side, too little for a background)
    if (sz && Math.max(sz.w, sz.h) <= PHOTO_MAX_SIDE) bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    // a plain decode when the orientation is rotated or the size unknown (browsers differ on resize + rotation); the avatar helper has the guards
    else if (!sz || exifOrientation(head) >= 5) bmp = await decodeImage(file);
    else {
      const f = fitLongSide(sz.w, sz.h);
      bmp = await createImageBitmap(file, { imageOrientation: 'from-image', resizeWidth: f.w, resizeHeight: f.h, resizeQuality: 'medium' });
    }
  } catch (e) {
    throw e instanceof AvatarError ? e : new AvatarError('decode');
  }
  const canvas = document.createElement('canvas');
  try {
    const out = fitLongSide(bmp.width, bmp.height);
    const jpeg = await encodeUnder(
      (q, scale) =>
        new Promise<Uint8Array>((res, rej) => {
          canvas.width = Math.max(1, Math.round(out.w * scale));
          canvas.height = Math.max(1, Math.round(out.h * scale));
          const g = canvas.getContext('2d');
          if (!g) return rej(new AvatarError('encode', 'no canvas'));
          g.fillStyle = '#fff';
          g.fillRect(0, 0, canvas.width, canvas.height);
          g.imageSmoothingQuality = 'high';
          g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((b) => (b && b.type === 'image/jpeg' ? void b.arrayBuffer().then((a) => res(new Uint8Array(a)), rej) : rej(new AvatarError('encode', 'no jpeg'))), 'image/jpeg', q);
        }),
    ).catch(() => {
      throw new AvatarError('encode');
    });
    return stripJpegMetadata(jpeg);
  } finally {
    canvas.width = canvas.height = 0;
    bmp.close();
  }
}
