/** 這台裝置的識別碼，只用來分辨是哪一台在量測 */
const KEY = 'rehab.device';
let id = localStorage.getItem(KEY) ?? '';
if (!id) { id = Math.random().toString(36).slice(2, 10); localStorage.setItem(KEY, id); }
export const deviceId = id;
/** 多台同時開始逐一量測時，各台從不同的人開始 */
export const deviceSpread = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7);
