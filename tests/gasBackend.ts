/** 在 Node 執行真正的 gas/Code.gs，只替換 Google 的服務物件 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function gasBackend() {
  const store = new Map<string, string>();
  const cache = {
    get: (k: string) => store.get(k) ?? null,
    getAll: (keys: string[]) => Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)])),
    putAll: (o: Record<string, string>) => {
      for (const [k, v] of Object.entries(o)) {
        if (Buffer.byteLength(v) > 100 * 1024) throw new Error('Argument too large: value');
        store.set(k, v);
      }
    },
  };
  const scope = {
    CacheService: { getScriptCache: () => cache },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
      computeDigest: (alg: string, t: string) => createHash(alg).update(t, 'utf8').digest(),
      base64Encode: (b: Buffer) => b.toString('base64'),
    },
    UrlFetchApp: { fetch: () => ({ getHeaders: () => ({ Location: 'https://www.google.com/maps/place/X/@24.8,121.1,15z/data=!3d24.9012!4d121.0345' }) }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty() {} }) },
    ContentService: {}, Logger: { log() {} },
  };
  const api = new Function(...Object.keys(scope), `${readFileSync(process.env.GAS_FILE ?? 'gas/Code.gs', 'utf8')}\nreturn api;`)(...Object.values(scope)) as (t: string) => string;
  return { api, store };
}
