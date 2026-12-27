/**
 * 相機共用一個串流。每拍一張就重開相機，50 人要開上百次：每次都要等，
 * iPhone 還可能每次重問權限。離開取景畫面後保留一小段時間，切到背景立即關閉。
 */
const KEEP_MS = 45_000;
let current: Promise<MediaStream> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const usable = (s: MediaStream) => s.getVideoTracks().some((t) => t.readyState === 'live');

export async function openCamera(): Promise<MediaStream> {
  clearTimeout(timer);
  const kept = await current?.catch(() => undefined);
  if (kept && usable(kept)) return kept;
  current = navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } });
  current.catch(() => { current = undefined; });
  return current;
}
export function stopCamera() {
  clearTimeout(timer);
  void current?.then((s) => s.getTracks().forEach((t) => t.stop()), () => undefined);
  current = undefined;
}
export function restCamera() {
  clearTimeout(timer);
  timer = setTimeout(stopCamera, KEEP_MS);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopCamera(); });
