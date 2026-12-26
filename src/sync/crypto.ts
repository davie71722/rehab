/** 端對端加密：後端只看得到密文。金鑰只存在分享連結（# 之後，瀏覽器不會送給伺服器）與各裝置。 */
const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64 = (t: string) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export const newSecret = () => b64(crypto.getRandomValues(new Uint8Array(32)));

const importKey = (secret: string) => crypto.subtle.importKey('raw', unb64(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);

async function pipe(data: Uint8Array<ArrayBuffer>, t: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(t)).arrayBuffer());
}

export interface Sealed { v: 1; z: 0 | 1; iv: string; c: string }

export async function seal(value: unknown, secret: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  let data = new TextEncoder().encode(JSON.stringify(value));
  const z = typeof CompressionStream === 'undefined' ? 0 : 1;
  if (z) data = await pipe(data, new CompressionStream('gzip'));
  const c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(secret), data);
  return { v: 1, z, iv: b64(iv), c: b64(new Uint8Array(c)) };
}

export async function open<T>(s: Sealed, secret: string): Promise<T> {
  let data = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv) }, await importKey(secret), unb64(s.c)));
  if (s.z) data = await pipe(data, new DecompressionStream('gzip'));
  return JSON.parse(new TextDecoder().decode(data)) as T;
}
