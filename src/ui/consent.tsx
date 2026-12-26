/** 進入系統前：保密暨資通安全使用聲明。條文沿用大傷後送小幫手，改成消防人員健康資料與本系統實際的紀錄方式。 */
import { useEffect, useState, type ReactNode } from 'react';
import { setOperator } from '../db/commit';
import { SizeButton } from './header';

const NAME_KEY = 'rehab.operator';
const AGREED_KEY = 'rehab.agreed';
const LEAVE_URL = 'https://www.hcfd.gov.tw/';

/** 2–20 字，中文或英文，不可純數字或符號 */
export const validName = (name: string) => /^[\p{Script=Han}A-Za-z·．\s]{2,20}$/u.test(name.trim());

export function ConsentGate({ children }: { children: ReactNode }) {
  // 同一次開啟內已同意就不再詢問；重新開啟 App 需再次同意
  const [name, setName] = useState(() => {
    const saved = sessionStorage.getItem(AGREED_KEY) ?? '';
    if (validName(saved)) setOperator(saved);
    return validName(saved) ? saved : '';
  });
  if (name) return <>{children}</>;
  return (
    <Consent onAgree={(n) => {
      localStorage.setItem(NAME_KEY, n);
      sessionStorage.setItem(AGREED_KEY, n);
      setOperator(n);
      setName(n);
    }} />
  );
}

function Consent({ onAgree }: { onAgree: (name: string) => void }) {
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [checked, setChecked] = useState(false);
  const ok = validName(name);
  return (
    <div className="consent-bg">
      <main className="consent">
        <div className="consent-size"><SizeButton label /></div>
        <h1>新竹縣政府消防局 Rehab 後勤照護系統：保密暨資通安全使用聲明</h1>
        <div className="consent-body">
          <p>歡迎使用本系統。為保護消防人員的健康隱私、落實後勤照護，並符合國家資通安全與公務保密規範，進入及操作本系統前，請詳閱並同意以下事項：</p>
          <ol>
            <li><b>法令遵循與健康個資保護</b>
              <p>本系統登錄、顯示及產出之資訊，包括消防人員姓名、頭盔照片、生命徵象、健康評估、處置及後送等內容，屬《個人資料保護法》保護之個人資料，其中醫療及健康檢查資料為第 6 條之特種個資，並受《醫療法》第 72 條及《緊急醫療救護法》第 35 條保密規定之保護。使用者僅限於執行公務、救護演練及醫療交接之必要範圍內查閱與操作，嚴禁為職務以外之目的蒐集、處理或利用。</p>
            </li>
            <li><b>嚴禁對外洩漏予媒體及透過第三方通訊軟體轉傳</b>
              <p>非經本局權責長官正式核准，嚴禁以任何形式對外揭露本系統之內容，尤其嚴禁提供或洩漏予新聞媒體、記者或無關第三人；亦嚴禁透過 LINE、Messenger、WhatsApp、Telegram、WeChat 等通訊軟體、電子郵件或社群平台轉傳螢幕截圖、翻拍照片、頭盔照片或健康資料。</p>
              <p className="consent-except"><b>例外：</b>本系統內建之 LINE 分享（耗材需求、站點位置、回報指揮官）不含姓名、照片與生命徵象，僅限傳送至本局指揮或補給群組，嚴禁轉傳其他對象。多人同步的 QR Code 與連結可看到健康資料，僅限當面交給本案工作人員。</p>
            </li>
            <li><b>違規之刑事、民事及行政責任</b>
              <p>違反本聲明者，除依《公務人員考績法》、《公務員懲戒法》及消防人員獎懲標準追究行政責任外，並依法追究：</p>
              <ul>
                <li>刑事責任：《刑法》第 132 條（公務員洩漏國防以外秘密罪）、第 318 條之 1（洩漏因利用電腦設備知悉之他人秘密罪），以及《個人資料保護法》第 41 條。</li>
                <li>民事責任：《個人資料保護法》第 28 條及《民法》侵權行為規定。</li>
                <li>行政罰鍰：違反《緊急醫療救護法》第 35 條保密義務者，依同法第 45 條處罰。</li>
              </ul>
            </li>
            <li><b>操作者實名登記、防翻拍浮水印與操作紀錄</b>
              <p>使用者進入系統前須填寫真實姓名。系統在所有畫面顯示「案件名稱、操作者姓名及當下時間」浮水印，並把操作者姓名、時間與動作記在事件紀錄；開啟多人同步時，紀錄會加密傳到加入的裝置。</p>
            </li>
            <li><b>判定僅供參考，勤務與演練嚴格區隔</b>
              <p>入室判定之數值尚未經醫療指導醫師核定，僅供參考，最終決定以指揮體系與醫療指導為準。進入後應立即確認為真實事件或演練，嚴禁將演練畫面外流造成誤解。</p>
            </li>
          </ol>
        </div>
        <label className="consent-field">
          <span>操作人員真實姓名（必填，將顯示於畫面浮水印）</span>
          <input value={name} placeholder="請輸入中文全名" maxLength={20} autoComplete="off" onChange={(e) => setName(e.target.value)} />
          {name && !ok && <small>請輸入真實姓名（2–20 字，不可為純數字或特殊符號）</small>}
        </label>
        <label className="consent-check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>我已詳閱上述健康個資保護、嚴禁洩漏媒體與通訊軟體轉傳之規範，並同意記錄本人姓名與操作紀錄，願負相關法律與行政責任。</span>
        </label>
        <div className="consent-actions">
          <a className="btn" href={LEAVE_URL} target="_top" rel="noreferrer">不同意（離開）</a>
          <button type="button" className="btn go" disabled={!ok || !checked} onClick={() => onAgree(name.trim())}>同意並進入系統</button>
        </div>
      </main>
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
/** 防翻拍浮水印：斜向鋪滿畫面，不影響操作 */
export function Watermark({ caseName, drill }: { caseName: string; drill: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const d = new Date(now);
  const at = `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const text = `${drill ? '【演練】' : ''}${caseName ? `${caseName} ` : ''}${sessionStorage.getItem(AGREED_KEY) ?? ''} ${at}`;
  const esc = text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="330"><text x="20" y="190" transform="rotate(-25 200 165)" font-family="sans-serif" font-size="15" font-weight="700" fill="rgba(128,128,128,0.17)">${esc}</text></svg>`;
  return <div className="watermark" aria-hidden style={{ backgroundImage: `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")` }} />;
}
