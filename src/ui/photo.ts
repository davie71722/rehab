/** 頭盔照片的裁切與縮圖。400×300 足以看清分隊與姓名，每張約 15 KB。 */
const W = 400;
const H = 300;
const QUALITY = 0.6;

function shrink(src: CanvasImageSource, w: number, h: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  // 取中央 4:3
  const scale = Math.max(W / w, H / h);
  const [cw, ch] = [W / scale, H / scale];
  canvas.getContext('2d')!.drawImage(src, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, W, H);
  return canvas.toDataURL('image/jpeg', QUALITY);
}

export const fromVideo = (v: HTMLVideoElement) => shrink(v, v.videoWidth, v.videoHeight);

export function fromFile(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  return new Promise<string>((ok, no) => {
    const img = new Image();
    img.onload = () => ok(shrink(img, img.naturalWidth, img.naturalHeight));
    img.onerror = () => no(new Error('無法讀取照片'));
    img.src = url;
  }).finally(() => URL.revokeObjectURL(url));
}
