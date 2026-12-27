/** 頭盔照片：保存 400×300 縮圖（每張約 15–30 KB），另取較大的畫面供文字辨識，用完即丟。 */
import type { Pixels } from '../ocr/pipeline';

const THUMB = { w: 400, h: 300 };
const READ = { w: 960, h: 720 };
const QUALITY = 0.6;

export interface Shot { thumb: string; pixels: Pixels }

function draw(src: CanvasImageSource, w: number, h: number, size: { w: number; h: number }) {
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  // 取中央 4:3
  const scale = Math.max(size.w / w, size.h / h);
  const [cw, ch] = [size.w / scale, size.h / scale];
  const c = canvas.getContext('2d', { willReadFrequently: true })!;
  c.imageSmoothingQuality = 'high';
  c.drawImage(src, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, size.w, size.h);
  return { canvas, c };
}

function take(src: CanvasImageSource, w: number, h: number): Shot {
  const big = draw(src, w, h, READ);
  const { data, width, height } = big.c.getImageData(0, 0, READ.w, READ.h);
  return { thumb: draw(big.canvas, READ.w, READ.h, THUMB).canvas.toDataURL('image/jpeg', QUALITY), pixels: { data, width, height } };
}

export const fromVideo = (v: HTMLVideoElement) => take(v, v.videoWidth, v.videoHeight);

/** 保存的縮圖放大成辨識用的尺寸 */
export function fromDataUrl(data: string): Promise<Pixels> {
  return new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => ok(take(img, img.naturalWidth, img.naturalHeight).pixels);
    img.onerror = () => no(new Error('無法讀取照片'));
    img.src = data;
  });
}

export function fromFile(file: File): Promise<Shot> {
  const url = URL.createObjectURL(file);
  return new Promise<Shot>((ok, no) => {
    const img = new Image();
    img.onload = () => ok(take(img, img.naturalWidth, img.naturalHeight));
    img.onerror = () => no(new Error('無法讀取照片'));
    img.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}
