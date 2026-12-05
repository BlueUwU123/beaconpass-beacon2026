import './style.css'
import QRCode from 'qrcode'
import { BUILD, CONTRACT, DEMO, NET, WINDOW_SECONDS, isSeededEvent, isSeededSeries, toMec, toUmec } from './config'
import {
  Badge,
  BeaconEvent,
  chainClock,
  chainTimeSeconds,
  exportDevMnemonic,
  devAddressOf,
  importDevSecret,
  isPrivateKey,
  mainnetFootprint,
  listDevWallets,
  switchDevWallet,
  forgetDevWallet,
  setSignConfirm,
  SIGN_CANCELLED,
  type Series,
  type SignRequest,
  type Ticket,
  getBadges,
  getBalance,
  getAttendees,
  getEvent,
  getMeId,
  getTicket,
  getSeries,
  getSeriesProgress,
  getWallet,
  listEvents,
  listSeries,
  checkInRecords,
  Wallet,
} from './chain'
import {
  checkinUrl,
  currentWindow,
  exportDoorKey,
  fromB64url,
  hasDoorKey,
  importDoorKey,
  newDoorKey,
  signLinked,
  signWindow,
  verifyWindowCode,
  helloText,
  newChallenge,
  ticketText,
  verifyProof,
} from './door'
import { scanQr, scanQrLoop } from './scanner'
import { rewardsLeft } from './rewards'
import { NODE_UNREACHABLE } from './http'
import { attendanceRate, isTxStillPending, pendingTxHash, seriesReachable, staffShare } from './status'
import {
  ANSWER_PREFIX,
  DoorOffer,
  MAX_MEDIAN_RTT_MS,
  ParsedOffer,
  answerOffer,
  autoPong,
  expand,
  makeOffer,
  measureRtt,
  median,
  nextMessage,
  opened,
  parseOffer,
  send,
} from './rtc'
import { renderPoster, savePoster } from './poster'
import { inMePass, shareLink } from './bridge'
import { txLink } from './txlink'
import { beacon, icon } from './icons'

const app = document.getElementById('app')!
let cleanup: (() => void) | null = null

// ---------- utils ----------

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const fmtTime = (t: number) =>
  new Date(t * 1000).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' })

/**
 * Shown before anyone registers for a ME ID-only event. Every address on that event's public
 * attendee list belongs to a verified person, and the record can never be removed.
 */
const PUBLIC_RECORD_NOTE =
  '這場活動限 ME ID 用戶。報名與出席紀錄會公開寫在 ME Network 上，任何人都查得到，也無法刪除；紀錄上是你的錢包地址，不是姓名，但這個地址綁著你的 ME ID。'

/** Weekday and time only, for rows that already show the date as a tile. */
const fmtClock = (t: number) =>
  new Date(t * 1000).toLocaleString('zh-TW', { weekday: 'short', hour: '2-digit', minute: '2-digit' })

/** Month and day the way a wall calendar shows them. Decorative: the full date is always in text nearby. */
function dateTile(t: number): string {
  const d = new Date(t * 1000)
  return `<span class="cal" aria-hidden="true"><span>${d.getMonth() + 1}月</span><b>${d.getDate()}</b></span>`
}

const short = (a: string) => (a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a)

/** `txHash`: adds a link to that transaction on the block explorer and keeps the toast up longer. */
function toast(msg: string, kind: 'ok' | 'err' = 'ok', txHash?: string) {
  const el = document.createElement('div')
  el.className = `toast ${kind}`
  el.textContent = msg
  const link = txLink(txHash, '查看這筆交易')
  if (link) {
    // Plain toasts are click-through; one with a link must be tappable, so tapping elsewhere on it closes it.
    el.classList.add('has-link')
    el.insertAdjacentHTML('beforeend', ` ${link}`)
    el.addEventListener('click', (ev) => (ev.target as HTMLElement).closest('a') || el.remove())
  }
  document.body.appendChild(el)
  setTimeout(() => el.remove(), link ? 12_000 : 4000)
}

function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  const known: [RegExp, string][] = [
    [/sold out/, '票已售完'],
    [/requires an on-site link/, '這場活動是嚴格模式：請連上門口的 Wi-Fi，並用「掃碼簽到」掃門口的 QR'],
    [/door never read the answer code/, '門口沒有讀到你的回應碼：請確認門口畫面顯示「鏡頭運作中」，把手機亮度調高、對準門口鏡頭，再掃一次'],
    [/link timeout/, '連不上門口：請確認手機和門口連在同一個 Wi-Fi，再掃一次'],
    [/ticket sales are closed/, '活動已結束，無法報名或簽到'],
    [/event is not open/, '活動已取消或已結算'],
    [/already holds a ticket/, '你已經有這場活動的票'],
    [/no ticket/, '你沒有這場活動的票，請先報名'],
    [/already checked in/, '你已經簽到過了'],
    [/expired/, 'QR 已過期，請重新掃描門口最新的 QR'],
    [/invalid check-in signature/, '簽到碼無效'],
    [/check-in window is not open/, '目前不在簽到時間（活動開始前 1 小時至結束）'],
    [/insufficient funds/, 'MEC 餘額不足：到「我的」→「開啟水龍頭領 MEC」領測試幣'],
    [/attended (\d+) of (\d+) required/, '出席場數還不夠，加油！'],
    [/series bonus already claimed/, '你已經領過這個系列的加碼'],
    [/series bonus pool is empty/, '系列獎勵池已發完'],
    [/does not exist on chain/, '這個錢包還沒有 MEC：到首頁第 1 步或「我的」→「開啟水龍頭領 MEC」領測試幣'],
    [/state::Event;|event \S+ not found/, '找不到這場活動（編號不存在，或連結打錯了）'],
    [/state::Series;|series \S+ not found/, '找不到這個系列活動（編號不存在，或連結打錯了）'],
    [/title must be 1-80 characters/, '活動名稱需要 1–80 個字'],
    [/ends_at must be after starts_at/, '結束時間必須晚於開始時間'],
    [/event has not ended yet/, '活動還沒結束，結束後才能結算'],
    [/refund not allowed/, '活動已開始，無法退款'],
    [/series is still running/, '還沒到系列的收回時間'],
    [/unauthorized/, '只有主辦方可以做這個操作'],
  ]
  if (m === SIGN_CANCELLED) return '已取消簽名，沒有送出交易'
  if (m === NODE_UNREACHABLE) return '連不上 ME Network 節點，請確認網路後重試'
  // Not a failure: the transaction may still land, and sending it again could do the action twice.
  if (isTxStillPending(m)) return '交易已送出，還在等待鏈上確認。請稍後重新整理查看結果'
  // ME ID refusal: say whether the wallet has none or a level that is too low.
  const kyc = m.match(/KYC level (\d)\+ \(yours: (\d)\)/)
  if (kyc) {
    const need = Number(kyc[1])
    const have = Number(kyc[2])
    const where =
      NET.chainId === 'mechain_400-1'
        ? '測試網 ME ID 請到官方水龍頭頁的「測試網 ME ID」分頁，替「我的」頁面上的地址申請'
        : '請先在 ME Pass 完成 ME ID 認證'
    return have === 0
      ? `這場活動限有 ME ID 的錢包報名，這個錢包還沒有。${where}`
      : `這場活動需要 ME ID ${need} 級以上，這個錢包是 ${have} 級。${where}`
  }
  for (const [re, zh] of known) if (re.test(m)) return zh
  // Unknown contract error: keep only the contract's own message, not the whole RPC dump.
  const inner = m.match(/message index: \d+: (.+?): execute wasm contract failed/)
  if (inner) return `鏈上拒絕：${inner[1]}`
  return m.length > 160 ? `${m.slice(0, 160)}…` : m
}

/** Error toast; a sign-in the user cancelled on purpose is not shown as an error. */
const toastErr = (e: unknown) =>
  toast(
    errMsg(e),
    e instanceof Error && e.message === SIGN_CANCELLED ? 'ok' : 'err',
    // A broadcast that timed out still has a hash: link it so the user can see whether it landed.
    e instanceof Error ? pendingTxHash(e.message) ?? undefined : undefined,
  )

/** Shown on pages built from `npm run seed-demo` data, so demo numbers are never read as real attendance. */
const SEEDED_NOTE =
  '<p class="muted small seeded"><span class="chip">示範資料</span> 由團隊的測試錢包在測試網上產生</p>'

// ---------- test-wallet sign confirmation (ME Pass shows its own prompt) ----------

const ACTIONS: Record<string, string> = {
  buy_ticket: '報名活動',
  refund_ticket: '取消報名並退款',
  check_in: '門口簽到',
  check_in_linked: '門口簽到（嚴格模式）',
  staff_check_in: '工作人員替參加者簽到',
  create_event: '建立活動',
  top_up_rewards: '加碼獎勵池',
  cancel_event: '取消活動',
  settle: '結算領取票款',
  create_series: '建立系列活動',
  add_to_series: '加入系列',
  claim_series_bonus: '領取系列加碼',
  close_series: '關閉系列並收回獎勵池',
}

/**
 * What the next signing screen should add: a request only lists what the wallet pays, so a
 * caller that knows what comes back (settle, refund, cancel…) says it here. See withNote().
 */
let signNote: { title?: string; receive?: string } | null = null

/** Runs one wallet action with a note for its signing screen. */
async function withNote<T>(note: { title?: string; receive?: string }, fn: () => Promise<T>): Promise<T> {
  signNote = note
  try {
    return await fn()
  } finally {
    signNote = null
  }
}

/** Check-in signing note: the reward this check-in pays, while the pool can still pay one. */
function rewardNote(e: BeaconEvent): { receive?: string } {
  return (rewardsLeft(e.reward_pool, e.reward_per_attendee) ?? 0) > 0
    ? { receive: `<b>${toMec(e.reward_per_attendee)} MEC</b> 出席獎勵` }
    : {}
}

function confirmSheet(r: SignRequest): Promise<boolean> {
  const note = signNote
  const [action, body] = Object.entries(r.msg)[0] ?? ['', {}]
  const args = (body ?? {}) as Record<string, unknown>
  const target =
    args.event_id != null ? `活動 #${args.event_id}` : args.series_id != null ? `系列 #${args.series_id}` : typeof args.title === 'string' ? args.title : ''
  const pay = r.funds.filter((f) => f.denom === NET.denom).reduce((s, f) => s + BigInt(f.amount), 0n)
  const wrap = document.createElement('div')
  wrap.className = 'sheet-wrap'
  wrap.innerHTML = `
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">
      <p class="muted small">測試錢包・請確認簽名</p>
      <h3 id="sheetTitle">${esc(note?.title ?? ACTIONS[action] ?? action)}</h3>
      <dl>
        ${target ? `<dt>對象</dt><dd>${esc(target)}</dd>` : ''}
        ${note?.receive ? `<dt>收到</dt><dd>${note.receive}</dd>` : ''}
        <dt>支付</dt><dd>${pay > 0n ? `<b>${toMec(pay.toString())} MEC</b>` : '0 MEC'}</dd>
        <dt>手續費</dt><dd>約 ${toMec(r.fee)} MEC</dd>
        <dt>錢包</dt><dd class="mono">${esc(short(r.from))}</dd>
        <dt>網路</dt><dd>${esc(NET.name)}</dd>
      </dl>
      <div class="row">
        <button class="btn ghost" data-ok="0">取消</button>
        <button class="btn" data-ok="1">確認簽名</button>
      </div>
    </div>`
  document.body.appendChild(wrap)
  ;(wrap.querySelector('[data-ok="1"]') as HTMLButtonElement).focus()
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      wrap.remove()
      window.removeEventListener('hashchange', onLeave)
      resolve(ok)
    }
    const onLeave = () => done(false)
    window.addEventListener('hashchange', onLeave)
    wrap.addEventListener('click', (ev) => {
      const t = (ev.target as HTMLElement).closest('[data-ok]') as HTMLElement | null
      if (t) done(t.dataset.ok === '1')
      else if (ev.target === wrap) done(false)
    })
  })
}
setSignConfirm(confirmSheet)

/** Bottom sheet whose buttons carry `data-v`; resolves with that value, or null when dismissed. */
function sheetChoice(html: string): Promise<string | null> {
  const wrap = document.createElement('div')
  wrap.className = 'sheet-wrap'
  wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`
  document.body.appendChild(wrap)
  return new Promise((resolve) => {
    const done = (v: string | null) => {
      wrap.remove()
      window.removeEventListener('hashchange', onLeave)
      resolve(v)
    }
    const onLeave = () => done(null)
    window.addEventListener('hashchange', onLeave)
    wrap.addEventListener('click', (ev) => {
      const t = (ev.target as HTMLElement).closest('[data-v]') as HTMLButtonElement | null
      if (t && !t.disabled) done(t.dataset.v || null)
      else if (ev.target === wrap) done(null)
    })
  })
}

/**
 * Removes a saved (not current) test wallet from this browser's list. Shows its balance first;
 * a wallet that still holds MEC needs a second confirmation, and its mnemonic can be copied.
 */
async function removeWalletFlow(current: string) {
  const others = listDevWallets().filter((w) => w.address !== current)
  const pick = await sheetChoice(`
    <p class="muted small">測試錢包・僅限測試網</p>
    <h3>要從清單移除哪個錢包？</h3>
    <div class="stack">${others.map((w, i) => `<button class="btn ghost block mono" data-v="${i}">${esc(short(w.address))}</button>`).join('')}</div>
    <div class="row"><button class="btn ghost" data-v="">取消</button></div>`)
  if (pick == null) return
  const target = others[Number(pick)]
  const bal = await getBalance(target.address).catch(() => null)
  const rich = bal == null || BigInt(bal) > 0n
  const warn = `<p>移除 <b class="mono">${esc(short(target.address))}</b>（餘額 ${bal == null ? '查不到' : `${toMec(bal)} MEC`}）</p>
    <p class="muted small">移除後這個瀏覽器不再保存它的助記詞。鏈上的 MEC、ME ID、徽章不會消失，但沒有助記詞就再也用不到這個錢包。</p>`
  for (;;) {
    const v = await sheetChoice(`
      <p class="muted small">${rich ? '確認 1／2' : '確認'}</p>
      <h3>從清單移除錢包</h3>
      ${warn}
      <div class="stack"><button class="btn ghost block" data-v="copy">先複製這個錢包的${secretName(target.mnemonic)}</button></div>
      <div class="row"><button class="btn ghost" data-v="">取消</button><button class="btn" data-v="1">${rich ? '下一步' : '確認移除'}</button></div>`)
    if (v == null) return
    if (v === 'copy') {
      try {
        await navigator.clipboard.writeText(target.mnemonic)
        toast(`已複製這個錢包的${secretName(target.mnemonic)}`)
      } catch {
        toast('無法自動複製，請改用該錢包登入後到「我的」頁複製', 'err')
      }
      continue
    }
    break
  }
  if (rich) {
    const second = await sheetChoice(`
      <p class="muted small">確認 2／2</p>
      <h3>這個錢包裡還有 MEC</h3>
      <p>確定要移除 <b class="mono">${esc(short(target.address))}</b>？沒有備份助記詞的話，裡面的 ${bal == null ? '' : `${toMec(bal)} `}MEC 就拿不回來了。</p>
      <div class="row"><button class="btn ghost" data-v="">取消</button><button class="btn" data-v="1">確認移除</button></div>`)
    if (!second) return
  }
  forgetDevWallet(target.address)
  toast(`已從清單移除 ${short(target.address)}`)
}

const HIDDEN_SECRET = '•••• •••• •••• （已隱藏，避免截圖或錄影外流）'
const secretName = (secret: string) => (isPrivateKey(secret) ? '私鑰' : '助記詞')

/** Asked before a wallet's secret is shown on screen or copied. */
function confirmReveal(name: string, action: '顯示' | '複製'): Promise<boolean> {
  return sheetChoice(`
    <p class="muted small">測試錢包・僅限測試網</p>
    <h3>要${action}${name}嗎？</h3>
    <p>拿到${name}的人就能完全控制這個錢包（轉走 MEC、用你的 ME ID 報名）。</p>
    <p class="muted small">請先確認：旁邊沒有人在看、沒有在錄影、直播或分享螢幕。${action === '顯示' ? '30 秒後會自動隱藏。' : '貼到安全的地方後，記得清掉剪貼簿。'}</p>
    <div class="row"><button class="btn ghost" data-v="">取消</button><button class="btn" data-v="1">確認${action}</button></div>`).then(Boolean)
}

/**
 * Imports a mnemonic or private key as this browser's test wallet. A key works on every network,
 * so mainnet is checked first: an address already used there is a real wallet and is refused.
 */
async function importWalletFlow(secret: string, current: string, btn: HTMLButtonElement) {
  const next = await devAddressOf(secret)
  if (next === current) return toast('這就是目前的錢包')
  const name = secretName(secret)
  const label = btn.textContent
  btn.disabled = true
  btn.textContent = '檢查錢包中…'
  const [main, bal, meid] = await Promise.all([
    mainnetFootprint(next),
    getBalance(next).catch(() => null),
    getMeId(next),
  ]).finally(() => {
    btn.disabled = false
    btn.textContent = label
  })
  if (main.used) {
    await sheetChoice(`
      <p class="muted small">已拒絕匯入</p>
      <h3>這是主網上的真錢包</h3>
      <p><b class="mono">${esc(short(next))}</b> 在 ME 主網有紀錄${main.balance && BigInt(main.balance) > 0n ? `（${toMec(main.balance)} MEC）` : ''}${main.meId ? '，也綁定了 ME ID' : ''}。</p>
      <p class="muted small">測試錢包把${name}存在瀏覽器裡，只能放測試網專用的錢包。請不要把 ME Pass 或其他真錢包的${name}貼到任何網頁上；如果已經貼過，建議把資產轉到新錢包。</p>
      <div class="row"><button class="btn" data-v="1">知道了</button></div>`)
    return
  }
  const testnet = `測試網：${bal == null ? '餘額查不到' : `${toMec(bal)} MEC`}・${meid.unknown ? 'ME ID 狀態查不到' : meid.hasMeId ? `ME ID 認證等級 ${meid.level ?? 0}` : '沒有 ME ID'}`
  const ok = await sheetChoice(`
    <p class="muted small">測試錢包・僅限測試網</p>
    <h3>匯入這個錢包？</h3>
    <p>${name}對應的地址：<br><b class="mono">${esc(next)}</b></p>
    <p class="muted small">${esc(testnet)}</p>
    ${
      main.checked
        ? '<p class="ok small">✔ 已確認這個地址在 ME 主網沒有任何紀錄</p>'
        : '<p class="small">⚠ 這個網址無法連到主網檢查（只有本機 npm run dev／lab 可以）。請自己確認這不是 ME Pass 或其他真錢包。</p>'
    }
    <p class="muted small">目前的錢包 ${esc(short(current))} 會留在「切換錢包」清單，之後可以換回來。${name === '私鑰' ? '私鑰換算出的地址若和你預期的不同，代表它來自不同的金鑰格式，請取消。' : ''}</p>
    <div class="row"><button class="btn ghost" data-v="">取消</button><button class="btn" data-v="1">${main.checked ? '確認匯入' : '我確定是測試網錢包，匯入'}</button></div>`)
  if (!ok) return
  await importDevSecret(secret)
  location.reload()
}

/** Test wallet switcher: pick a saved / new wallet, then confirm twice before replacing it. */
async function switchWalletFlow(current: string) {
  const saved = listDevWallets()
  const pick = await sheetChoice(`
    <p class="muted small">測試錢包・僅限測試網</p>
    <h3>切換錢包</h3>
    <div class="stack">
      ${saved
        .map((w, i) =>
          w.address === current
            ? `<button class="btn ghost block mono" disabled>${esc(short(w.address))}（使用中）</button>`
            : `<button class="btn ghost block mono" data-v="${i}">${esc(short(w.address))}</button>`,
        )
        .join('')}
      <button class="btn ghost block" data-v="new">＋ 建立全新錢包</button>
    </div>
    <div class="row">
      <button class="btn ghost" data-v="">取消</button>
      ${saved.some((w) => w.address !== current) ? '<button class="btn ghost" data-v="remove">從清單移除…</button>' : ''}
    </div>`)
  if (pick == null) return
  if (pick === 'remove') return removeWalletFlow(current)
  const target = pick === 'new' ? null : saved[Number(pick)]
  const toLabel = target ? `<b class="mono">${esc(short(target.address))}</b>` : '<b>全新的錢包</b>（0 MEC、沒有 ME ID，要先到水龍頭領測試幣）'
  const first = await sheetChoice(`
    <p class="muted small">確認 1／2</p>
    <h3>要切換錢包嗎？</h3>
    <p>從 <b class="mono">${esc(short(current))}</b><br>換成 ${toLabel}</p>
    <div class="row"><button class="btn ghost" data-v="">取消</button><button class="btn" data-v="1">下一步</button></div>`)
  if (!first) return
  const second = await sheetChoice(`
    <p class="muted small">確認 2／2</p>
    <h3>最後確認</h3>
    <p>目前錢包會留在這台裝置的「切換錢包」清單，之後可以換回來。</p>
    <p class="muted small">清單只存在這個網址（${esc(location.host)}）的瀏覽器資料裡；清除瀏覽器資料就會消失，重要的錢包請先「複製助記詞」另外備份。</p>
    <div class="row"><button class="btn ghost" data-v="">取消</button><button class="btn" data-v="1">確認切換</button></div>`)
  if (!second) return
  await switchDevWallet(target?.mnemonic ?? null)
  location.reload()
}

async function withBusy(btn: HTMLButtonElement, fn: () => Promise<void>) {
  const label = btn.textContent
  btn.disabled = true
  btn.textContent = '處理中…'
  let stillPending = false
  try {
    await fn()
  } catch (e) {
    toastErr(e)
    stillPending = e instanceof Error && isTxStillPending(e.message)
  } finally {
    if (stillPending) {
      // Leave the button off: pressing it again could create a second event or top up twice.
      btn.textContent = '已送出，等待確認'
    } else {
      btn.disabled = false
      btn.textContent = label
    }
  }
}

function statusChip(e: BeaconEvent, now: number) {
  if (e.status === 'cancelled') return '<span class="status ended">已取消</span>'
  if (e.status === 'settled' || now > e.ends_at) return '<span class="status ended">已結束</span>'
  if (now >= e.starts_at) return '<span class="status live">進行中</span>'
  if (e.sold >= e.capacity) return '<span class="status full">額滿</span>'
  return '<span class="status open">報名中</span>'
}

const priceLabel = (e: BeaconEvent) => (BigInt(e.ticket_price) === 0n ? '免費' : `${toMec(e.ticket_price)} MEC`)

/**
 * The contract stores a minimum ME ID KYC level (1–5); attendees are shown what they need to have
 * instead of the number. Level 2 is what the create form already calls 進階認證.
 */
const meIdRequirement = (level: number) =>
  level <= 1 ? '需要 ME ID' : level === 2 ? '需要 ME ID 進階認證' : `需要 ME ID 認證等級 ${level}`

/**
 * How many pages deep into the app this history entry is (kept in history.state, so it survives
 * the browser's own back/forward). ‹ goes back one page while there is one; on the first page
 * (opened from a shared link) it goes to the home page instead of leaving the app.
 */
let navDepth = 0
let navStarted = false
let navReplacing = false
function trackDepth() {
  const s = history.state as { bpDepth?: number } | null
  if (typeof s?.bpDepth === 'number') navDepth = s.bpDepth
  else {
    if (navStarted && !navReplacing) navDepth++
    history.replaceState({ ...(s ?? {}), bpDepth: navDepth }, '')
  }
  navStarted = true
  navReplacing = false
}
/** Redirects that follow an action (form sent, QR scanned) replace the page, so ‹ skips it. */
function redirect(hash: string) {
  navReplacing = true
  location.replace(hash)
}
document.addEventListener('click', (ev) => {
  const a = (ev.target as HTMLElement).closest('a.back')
  if (!a || navDepth <= 0) return
  ev.preventDefault()
  history.back()
})

/** `page` names the layout of this view (e.g. `page-event` is two columns on wide screens). */
function shell(title: string, body: string, back = true, page = '') {
  app.innerHTML = `
    <header class="bar">
      <div class="bar-in">
        ${back ? `<a href="#/" class="back" aria-label="返回">${icon('back')}</a>` : `<span class="logo">${beacon(22)}</span>`}
        <h1>${esc(title)}</h1>
        <a href="#/me" class="me${location.hash.startsWith('#/me') ? ' here' : ''}" aria-label="我的">我的</a>
      </div>
    </header>
    <main${page ? ` class="${page}"` : ''}>${body}</main>`
}

async function shareEvent(title: string, text: string, url: string) {
  if (inMePass() && (await shareLink(url, title, text))) return
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url })
      return
    } catch {
      /* user cancelled or unsupported: fall back to copy */
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${url}`)
    toast('已複製活動連結')
  } catch {
    // Clipboard blocked (no focus / insecure page): show the link so it can be copied by hand.
    window.prompt('請手動複製活動連結', url)
  }
}

/** Paid tickets on events the organizer cancelled: the money waits in the contract until claimed. */
async function pendingRefunds(events: BeaconEvent[], address: string) {
  const cancelled = events.filter((e) => e.status === 'cancelled')
  const tickets = await Promise.all(cancelled.map((e) => getTicket(e.id, address).catch(() => null)))
  return cancelled
    .map((e, i) => ({ e, t: tickets[i] }))
    .filter((x): x is { e: BeaconEvent; t: Ticket } => !!x.t && BigInt(x.t.paid) > 0n)
}

const sumPaid = (xs: { t: Ticket }[]) => toMec(xs.reduce((s, x) => s + BigInt(x.t.paid), 0n).toString())

// ---------- first-time guide (test wallets only) ----------

const FAUCET = 'https://www.mec.me/zh-TW/faucet'
const GUIDE_CLOSED = 'beaconpass.guideClosed'

/**
 * First-time card on the home page, so a visitor never has to read the README. It leads with the
 * one next step for this wallet (get test MEC, or create an event) and folds the full
 * two-device walkthrough below it.
 */
async function showGuide(gen: number) {
  const box = document.getElementById('guide')
  if (!box || NET.chainId === 'me-chain') return
  const w = await getWallet().catch(() => null)
  if (!w || w.kind !== 'dev' || leftPage(gen)) return
  const bal = await getBalance(w.address).catch(() => null)
  if (leftPage(gen)) return
  const funded = bal != null && BigInt(bal) > 0n
  let closed = false
  try {
    closed = localStorage.getItem(GUIDE_CLOSED) === '1'
  } catch {
    /* storage blocked: just show it open */
  }
  // Address + faucet buttons sit in the next step while the wallet is empty, and move into
  // step 1 of the walkthrough once it is funded (a second device still needs them).
  const faucetBox = `<span class="guide-addr mono">${esc(w.address)}</span>
    <span class="row wrap"><button id="copyAddr" class="btn ghost small" type="button">複製地址</button><a class="btn ghost small" href="${FAUCET}" target="_blank" rel="noopener">開啟水龍頭（僅測試專案保留）</a></span>`
  const next = funded
    ? `<p class="next balance ok"><b>✔ 這個錢包有 ${toMec(bal!)} MEC，可以開始了。</b></p>
       <p class="row wrap"><a class="btn small" href="#/create">＋ 建立一場活動</a></p>
       <p class="muted small">只有一台電腦也能走完：填上活動名稱、其餘用預設值建立後，在活動頁按「顯示門口簽到 QR」進入門口頁，展開下方的「手邊沒有手機？用這台裝置模擬參加者」，會在新分頁完成報名與簽到。建立、報名、簽到共確認三次簽名；建立時會先從錢包存入 0.5 MEC 獎勵池，活動結算或取消後，剩下的會退回。</p>`
    : `${bal == null ? '' : '<p class="next balance zero"><b>✘ 這個錢包目前 0 MEC，要先領測試幣才能開始。</b></p>'}
       <p class="next muted small">建立活動、報名、簽到都是鏈上交易，各要付約 0.0004 MEC 的手續費。複製這個錢包的地址，到水龍頭選 Hub、貼上地址，再填 Email 並輸入寄到信箱的驗證碼；領完切回這一頁，餘額會自動更新。</p>
       ${faucetBox}
       <p class="muted small">${bal == null ? '目前查不到這個錢包的餘額。' : ''}還不想領幣，或水龍頭暫時領不到？上面「先看結果」的連結都能直接打開。</p>`
  box.innerHTML = `<details class="box guide"${closed ? '' : ' open'}>
    <summary><b>第一次使用？${funded ? '下一步：建立活動' : '下一步：領測試 MEC'}</b></summary>
    ${next}
    <details>
      <summary>完整流程：電腦當主辦、手機當參加者，5 步走完</summary>
      <ol class="steps">
        <li><b>領測試 MEC</b>（電腦、手機各領一次）：複製該裝置的地址，到水龍頭選 Hub、貼上地址，再填 Email 收驗證碼。${funded ? faucetBox : ''}</li>
        <li><b>建立活動</b>（電腦）：按「＋ 建立活動」，填上活動名稱，其餘用預設值（每人獎勵 0.01 MEC、報名資格不限；會先從錢包存入 0.5 MEC 獎勵池，結算或取消後剩下的退回）。</li>
        <li><b>報名</b>（手機）：電腦在活動頁按「產生海報」，手機按這個網頁上方的「掃碼簽到」掃海報上的 QR →「免費報名」（請用網頁裡的掃碼，不要用手機相機，相機可能開到別的瀏覽器、變成沒有 MEC 的新錢包）。</li>
        <li><b>開門口</b>（電腦）：活動頁按「顯示門口簽到 QR」，進入門口頁。只有一台電腦的話，展開門口頁下方的「手邊沒有手機？用這台裝置模擬參加者」。</li>
        <li><b>簽到</b>（手機）：按「掃碼簽到」掃電腦螢幕上的 QR → 簽到成功、收到 MEC，「我的」多一枚徽章。</li>
      </ol>
      <p class="muted small">每個上鏈操作都會先跳出「確認簽名」。電腦和手機要開同一個網址（只有嚴格模式需要連同一個網路）。</p>
    </details>
  </details>`
  const details = box.querySelector('details')!
  details.addEventListener('toggle', (ev) => {
    if (ev.target !== details) return // the walkthrough inside toggles too
    try {
      localStorage.setItem(GUIDE_CLOSED, details.open ? '0' : '1')
    } catch {
      /* ignore */
    }
  })
  document.getElementById('copyAddr')!.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(w.address)
      toast('已複製地址，貼到水龍頭的地址欄')
    } catch {
      window.prompt('請手動複製地址', w.address)
    }
  })
  // Back from the faucet tab: read the balance again instead of asking for a manual refresh.
  if (!funded) {
    const onBack = () => {
      if (document.visibilityState !== 'visible') return
      document.removeEventListener('visibilitychange', onBack)
      window.removeEventListener('focus', onBack)
      if (!leftPage(gen)) void showGuide(gen)
    }
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('focus', onBack)
  }
}

/**
 * Real on-chain results a first visitor can open before owning any MEC: without them the first
 * thing to do on this site was to leave it for the faucet. Default testnet contract only.
 */
function resultsCard(): string {
  if (!DEMO) return ''
  return `<section class="results">
    <b>先看結果，不用領幣</b>
    <p class="muted small">以下都是 ME Hub 測試網上的真實紀錄；示範活動的報名與簽到由團隊的測試錢包產生。</p>
    <div class="result-links">
      <a href="#/dash/${DEMO.dashboardEvent}"><b>主辦看到的數據面板 ›</b><span>報名數、簽到數、出席率與名單</span></a>
      <a href="#/event/${DEMO.meIdEvent}"><b>限 ME ID 的活動 ›</b><span>沒有 ME ID 的錢包無法報名，由合約在鏈上檢查</span></a>
      <a href="${NET.explorer}/zh-TW/transactions/${DEMO.checkInTx}" target="_blank" rel="noopener"><b>一筆真實的簽到交易 ↗</b><span>手機掃門口 QR 簽到，同一筆交易收到 0.01 MEC</span></a>
      <a href="#/proof/${DEMO.proof.event}/${DEMO.proof.address}"><b>這筆簽到的出席證明 ›</b><span>不需要錢包就能開啟</span></a>
    </div>
  </section>`
}

// ---------- views ----------

async function viewHome() {
  shell(
    '燈塔通 BeaconPass',
    `<div class="hero"><p><span>ME ID 實名活動票券・</span><span>防代簽簽到・</span><span>出席領 MEC</span></p><div class="row"><a class="btn" href="#/scan">掃碼簽到</a><a class="btn ghost" href="#/create">＋ 建立活動</a></div></div>${resultsCard()}<div id="guide"></div><div id="notice"></div><div id="series"></div><div id="list" class="list"><p class="muted">載入活動中…</p></div>`,
    false,
    'page-home',
  )
  const list = document.getElementById('list')!
  if (!CONTRACT) {
    list.innerHTML = '<p class="muted">尚未設定合約地址（VITE_CONTRACT）。</p>'
    return
  }
  const gen = routeGen
  void showGuide(gen)
  const [events, series, clock] = await Promise.all([listEvents(), listSeries().catch(() => []), chainClock()])
  const now = clock()
  if (leftPage(gen)) return
  // Tell the attendee about cancelled events with money to claim (doesn't hold up the list).
  void getWallet()
    .then((w) => pendingRefunds(events, w.address))
    .then((refunds) => {
      if (!refunds.length || leftPage(gen)) return
      document.getElementById('notice')!.innerHTML = `<a class="box notice" href="#/me">
        <b>${icon('alert')}你報名的 ${refunds.length} 場活動已被主辦方取消</b>
        <span>可領回 ${sumPaid(refunds)} MEC 票款 ›</span></a>`
    })
    .catch(() => {})
  const active = series.filter((s) => s.closes_at > now)
  // Events of a series someone new can still check in to: fewer than the threshold means the
  // bonus is out of reach for a newcomer, so the card must not promise it.
  const openIn = (s: Series) =>
    events.filter((e) => s.event_ids.includes(e.id) && e.status === 'open' && now <= e.ends_at).length
  if (active.length) {
    document.getElementById('series')!.innerHTML = `<h3>系列活動・集點加碼</h3><div class="hscroll">${active
      .map((s) => ({ s, open: openIn(s) }))
      .sort((a, b) => Number(b.open >= b.s.threshold) - Number(a.open >= a.s.threshold))
      .map(
        ({ s, open }) => `<a class="card series-card" href="#/series/${s.id}"><b>${esc(s.title)}</b>
          <span class="muted small">共 ${s.event_ids.length} 場，出席 ${s.threshold} 場即可</span>
          ${
            open >= s.threshold
              ? `<span class="reward">再領 ${toMec(s.bonus)} MEC</span>`
              : `<span class="muted small">${open ? `只剩 ${open} 場可參加，新加入集不滿` : '場次都已結束'}・可看集點紀錄 ›</span>`
          }</a>`,
      )
      .join('')}</div>`
  }
  const card = (e: BeaconEvent, demo = false) => `
      <a class="event" href="#/event/${e.id}">
        ${dateTile(e.starts_at)}
        <div class="event-body">
          <div class="event-top">${statusChip(e, now)}<span class="muted"><span class="sr">${fmtTime(e.starts_at)} </span><span aria-hidden="true">${fmtClock(e.starts_at)}</span></span></div>
          <h2>${esc(e.title)}</h2>
          ${e.venue ? `<p class="muted event-venue">${icon('pin')}<span>${esc(e.venue)}</span></p>` : ''}
          <div class="event-meta">
          <span>${priceLabel(e)}</span>
          <span>${e.sold}/${e.capacity} 人</span>
          ${demo ? '<span class="chip">示範</span>' : ''}
          ${e.min_kyc_level ? '<span class="chip">ME ID 實名</span>' : ''}
          ${BigInt(e.reward_per_attendee) > 0n ? (e.status === 'open' && now <= e.ends_at && rewardsLeft(e.reward_pool, e.reward_per_attendee) === 0 ? '<span class="muted">獎勵已發完</span>' : `<span class="reward">出席領 ${toMec(e.reward_per_attendee)} MEC</span>`) : ''}
          </div>
        </div>
      </a>`
  const isPast = (e: BeaconEvent) => e.status !== 'open' || now > e.ends_at
  const current = events.filter((e) => !isPast(e)).sort((a, b) => a.starts_at - b.starts_at)
  const past = events.filter(isPast)
  const featuredIds = new Set<number>(DEMO?.featuredEvents ?? [])
  const group = (title: string, items: BeaconEvent[], demo = false) =>
    items.length ? `<h3>${title}</h3>${items.map((e) => card(e, demo)).join('')}` : ''
  const fold = (title: string, items: BeaconEvent[], cls: string) =>
    items.length
      ? `<details class="${cls}"><summary>${title}（${items.length}）</summary><div class="list">${items.map((e) => card(e)).join('')}</div></details>`
      : ''
  // The visitor's own events first, then the team's demo events. On the shared demo contract
  // anyone can create events, so other people's (mostly test) events and ended ones are folded
  // away instead of filling the first screen.
  const paint = (me?: string) => {
    const mine = current.filter((e) => e.organizer === me)
    const featured = current.filter((e) => featuredIds.has(e.id) && e.organizer !== me)
    const others = current.filter((e) => !featuredIds.has(e.id) && e.organizer !== me)
    list.innerHTML = events.length
      ? group('你主辦的活動', mine) +
        group('示範活動', featured, true) +
        (DEMO ? fold('其他人建立的活動', others, 'fold') : group('活動', others)) +
        (current.length ? '' : '<p class="muted">目前沒有進行中或即將開始的活動。</p>') +
        fold('已結束的活動', past, 'past')
      : '<p class="muted">還沒有活動，建立第一場吧！</p>'
  }
  paint()
  // The wallet (and the CosmJS bundle behind it) loads after the list: regroup once we know who this is.
  void getWallet()
    .then((w) => {
      if (!leftPage(gen)) paint(w.address)
    })
    .catch(() => {})
}

async function viewEvent(id: number, soft = false) {
  if (!soft) shell('活動', '<p class="muted">載入中…</p>')
  const gen = routeGen
  const [e, wallet, clock] = await Promise.all([getEvent(id), getWallet(), chainClock()])
  const [ticket, meid] = await Promise.all([
    getTicket(id, wallet.address),
    e.min_kyc_level ? getMeId(wallet.address) : Promise.resolve(null),
  ])
  if (leftPage(gen)) return // user navigated away while this was loading
  const kycShort = !!e.min_kyc_level && (meid?.level ?? 0) < e.min_kyc_level
  const now = clock()
  const isOrg = e.organizer === wallet.address
  const open = e.status === 'open'

  let ticketBox = ''
  if (ticket?.checked_in_at) {
    ticketBox = `<div class="box ok-box"><b>${icon('check')}已簽到</b>・${fmtTime(ticket.checked_in_at)}${BigInt(ticket.reward_paid) > 0n ? `<br>已獲得 ${toMec(ticket.reward_paid)} MEC 出席獎勵` : ''}<div id="proof" class="small"></div></div>${
      e.status === 'cancelled' && BigInt(ticket.paid) > 0n ? '<button id="refund" class="btn small">活動已取消，申請退還票款</button>' : ''
    }`
  } else if (ticket && e.status !== 'cancelled' && (e.status === 'settled' || now > e.ends_at)) {
    ticketBox = `<div class="box"><b>活動已結束・未簽到</b><p class="muted">你有報名，但鏈上沒有這場的簽到紀錄，所以沒有出席徽章與獎勵。</p></div>`
  } else if (ticket && e.status === 'cancelled') {
    ticketBox = `<div class="box"><b>活動已被主辦方取消</b>${
      BigInt(ticket.paid) > 0n
        ? `<p class="muted">票款 ${toMec(ticket.paid)} MEC 由合約保管，按下方按鈕領回。</p><button id="refund" class="btn small">申請退還票款</button>`
        : '<p class="muted">這是免費票，不需要退款。</p>'
    }</div>`
  } else if (ticket) {
    // Strict mode can only be checked in via the on-site link, so the static ticket QR (staff
    // check-in) is not offered there: the door camera only reads answer codes.
    const howTo = e.require_link
      ? `<p class="muted">嚴格模式的簽到步驟：</p>
         <ol class="steps"><li>到現場連上門口的 Wi-Fi</li><li>按下方「掃碼簽到」，掃門口螢幕左邊的 QR</li><li>手機會出現一個回應碼，把手機畫面朝向門口的鏡頭，其餘自動完成</li></ol>`
      : '<p class="muted">到場後按「掃碼簽到」掃門口的動態 QR，就會自動簽到並領取獎勵。</p>'
    ticketBox = `
      <div class="box">
        <b>${icon('ticket')}你已報名</b>
        ${howTo}
        ${open && now < e.ends_at ? '<a class="btn block" href="#/scan">掃碼簽到</a>' : ''}
        ${
          e.require_link
            ? ''
            : `<details><summary>沒辦法掃碼？出示票券 QR 給工作人員</summary>
                 <p class="muted small">由主辦方的裝置在門口頁按「掃描參加者 QR」替你簽到。這個 QR 由你的錢包簽章、每 30 秒更新，截圖傳給別人也很快失效。</p>
                 <canvas id="myqr"></canvas>
                 <p><button id="copyTicket" class="btn ghost small" type="button">複製票券碼（工作人員沒有相機時）</button></p></details>`
        }
        ${open && now < e.starts_at ? '<button id="refund" class="btn ghost small">取消報名並退款</button>' : ''}
      </div>`
  } else if (open && now < e.ends_at && e.sold < e.capacity && kycShort) {
    ticketBox = meid?.unknown
      ? `<div class="box"><b>這場活動${meIdRequirement(e.min_kyc_level ?? 0)}</b><p class="muted">暫時查不到這個錢包的 ME ID 狀態。</p><button id="recheck" class="btn ghost small">重新查詢</button></div>`
      : `<div class="box"><b>這場活動${meIdRequirement(e.min_kyc_level ?? 0)}</b><p class="muted">${meid?.hasMeId ? '這個錢包的 ME ID 認證等級還不夠。' : '這個錢包還沒有 ME ID。'}${
      NET.chainId === 'me-chain'
        ? '請先在 ME Pass App 完成 ME ID 進階認證後再回來報名。'
        : '測試網可到 <a href="https://www.mec.me/zh-TW/faucet" target="_blank" rel="noopener">官方水龍頭</a> 的「測試網 ME ID」分頁，替「我的」頁面上的錢包地址申請。'
    }</p></div>`
  } else if (open && now < e.ends_at && e.sold < e.capacity) {
    // ME Pass can't sign the strict-mode address proof yet: say so before anyone pays for a ticket.
    const mePassStrict = e.require_link && wallet.kind === 'mepass'
    ticketBox = `<div class="box buy"><p class="buy-price"><b>${priceLabel(e)}</b><span class="muted">${e.sold}/${e.capacity} 人</span></p>${
      mePassStrict
        ? '<p class="err small">這場是嚴格模式，需要用錢包簽章證明地址；ME Pass 目前只提供交易簽名，報名後將無法在 ME Pass 內簽到。請改用瀏覽器測試錢包，或請主辦改成一般模式。</p>'
        : ''
    }${e.min_kyc_level ? `<p class="muted small">報名前請知道：${PUBLIC_RECORD_NOTE}</p>` : ''}<button id="buy" class="btn block">${BigInt(e.ticket_price) === 0n ? '免費報名' : `支付 ${toMec(e.ticket_price)} MEC 報名`}</button></div>`
  }

  // Settling pays the organizer everything the contract still holds for the event.
  const settlePayout = (BigInt(e.escrow) + BigInt(e.reward_pool)).toString()
  const orgBox = isOrg
    ? `<div class="box">
        <b>主辦方工具</b>
        <p class="muted">票款託管 ${toMec(e.escrow)} MEC・獎勵池 ${toMec(e.reward_pool)} MEC</p>
        <div class="row wrap">
          ${open && now < e.ends_at ? `<a class="btn small" href="#/door/${e.id}">顯示門口簽到 QR</a>` : ''}
          <a class="btn ghost small" href="#/dash/${e.id}">數據面板</a>
          ${open && now > e.ends_at ? `<button id="settle" class="btn small">結算：領回 ${toMec(settlePayout)} MEC</button>` : ''}
          ${open && now < e.ends_at ? '<button id="cancel" class="btn ghost small">取消活動</button>' : ''}
        </div>
      </div>`
    : ''

  // This page promises a reward per attendee. Once the pool can't pay one more, the contract still
  // checks people in but with a reward of 0, so say it before they walk up to the door.
  const rewardsGone = rewardsLeft(e.reward_pool, e.reward_per_attendee) === 0
  const rewardNote =
    rewardsGone && open && now < e.ends_at && !ticket?.checked_in_at
      ? `<div class="box notice"><b>出席獎勵已發完</b>
          <span class="muted small">獎勵池裡的 MEC 不夠再發一份。現在簽到仍會留下出席紀錄，但不會有獎勵；主辦或贊助者加碼後會恢復。</span></div>`
      : ''

  // Three blocks: what and when, then what this visitor can do about it, then the fine print.
  // On a phone they stack in that order; on a wide screen the action panel sits beside the other two.
  const side = [
    rewardNote,
    ticketBox,
    open && now < e.ends_at && BigInt(e.reward_per_attendee) > 0n
      ? `<details class="box"><summary>贊助加碼獎勵池</summary>
            <p class="muted small">任何人（例如贊助商）都能把 MEC 加進這場活動的獎勵池，由合約在簽到時發給出席者；活動結束結算時，剩餘的退回主辦。</p>
            <div class="row"><input id="topAmt" inputmode="decimal" value="0.05" aria-label="加碼金額 (MEC)"><button id="topup" class="btn small">加碼</button></div>
          </details>`
      : '',
    orgBox,
    // Staff setting up a second door device still need a way in; attendees can ignore one quiet line.
    open && now < e.ends_at && !isOrg && !hasDoorKey(e.checkin_pubkey)
      ? `<p class="muted small staff-link">工作人員？<a href="#/door/${e.id}">把這台裝置設為門口裝置</a>（需要主辦提供的門口金鑰）</p>`
      : '',
  ].join('')
  shell(
    e.title,
    `
    <section class="ev-head">
      <div class="ev-status">${statusChip(e, now)}<span class="muted">#${e.id}</span></div>
      <h2 class="ev-title">${esc(e.title)}</h2>
      <div class="ev-when">${dateTile(e.starts_at)}<div><span class="sr">時間</span><b>${fmtTime(e.starts_at)}</b><span class="muted">至 ${fmtTime(e.ends_at)}</span></div></div>
      <div class="ev-when"><span class="tile">${icon('pin')}</span><div><span class="sr">地點</span><b>${esc(e.venue) || '—'}</b></div></div>
    </section>
    <aside class="ev-side">${side}</aside>
    <section class="ev-facts">
      ${isSeededEvent(e.id) ? SEEDED_NOTE : ''}
      <dl class="facts">
        <div><dt>票價</dt><dd>${priceLabel(e)}</dd></div>
        <div><dt>名額</dt><dd>${
          // After a cancellation every refund removes a registration but an earlier check-in stays
          // counted, so "0/2（已簽到 1）" would read as a contradiction.
          e.status === 'cancelled' ? `已取消${e.attended ? `（取消前簽到 ${e.attended}）` : ''}` : `${e.sold}/${e.capacity}（已簽到 ${e.attended}）`
        }</dd></div>
        <div><dt>出席獎勵</dt><dd>${BigInt(e.reward_per_attendee) > 0n ? `${toMec(e.reward_per_attendee)} MEC／人（池中剩 ${toMec(e.reward_pool)}）` : '—'}</dd></div>
        <div><dt>報名資格</dt><dd>${e.min_kyc_level ? meIdRequirement(e.min_kyc_level) : '不限'}</dd></div>
        <div><dt>簽到方式</dt><dd>${e.require_link ? '<span class="chip warn">嚴格模式・需連門口 Wi-Fi</span>' : '掃門口動態 QR'}</dd></div>
        <div><dt>主辦</dt><dd>${isOrg ? '你（這個錢包）' : `<span class="mono">${short(e.organizer)}</span>`}</dd></div>
      </dl>
      <div class="row wrap share">
        <button id="share" class="btn ghost small">分享活動</button>
        <button id="poster" class="btn ghost small">產生海報</button>
        ${open && now < e.ends_at && !isOrg && hasDoorKey(e.checkin_pubkey)
          ? `<a class="btn ghost small" href="#/door/${e.id}">顯示門口簽到 QR</a>`
          : ''}
      </div>
      <img id="posterImg" class="poster" alt="活動海報" hidden>
      <p id="posterNote" class="muted small" hidden>這張海報的 QR 指向本機網址（${esc(location.host)}），只有這台電腦打得開。要給手機掃，請改用線上版網址，或 <code>npm run lab</code> 印出的區網網址開啟後再產生海報。</p>
      <button id="savePoster" class="btn ghost small" hidden>儲存海報</button>
    </section>`,
    true,
    'page-event',
  )

  const timers: number[] = []
  cleanup = () => timers.forEach((t) => clearTimeout(t)) // clearTimeout also clears intervals
  // A checked-in ticket shows its check-in transaction, found in the node's tx index.
  if (ticket?.checked_in_at) {
    void checkInRecords(id, wallet.address).then((records) => {
      const el = document.getElementById('proof')
      const record = records?.get(wallet.address)
      if (el && record && !leftPage(gen)) el.innerHTML = txLink(record.hash, '在區塊瀏覽器查看這筆簽到')
    })
  }
  // Re-render when the event starts or ends while this page stays open (status chip, buttons).
  const next = [e.starts_at, e.ends_at].find((t) => t > now)
  if (open && next && next - now < 6 * 3600) {
    timers.push(window.setTimeout(() => !leftPage(gen) && refresh(), (next - now) * 1000 + 3000))
  }
  // While the attendee holds an unused ticket (e.g. showing its QR to staff), watch the chain so
  // the page flips to "checked in" as soon as the staff device signs it.
  if (ticket && !ticket.checked_in_at && open && now < e.ends_at) {
    timers.push(
      window.setInterval(async () => {
        const t = await getTicket(id, wallet.address).catch(() => null)
        if (t?.checked_in_at && !leftPage(gen)) {
          // Staff signed it on their device: the proof link appears on the refreshed page.
          toast(BigInt(t.reward_paid) > 0n ? `✔ 已簽到，獲得 ${toMec(t.reward_paid)} MEC` : '✔ 已簽到')
          refresh()
        }
      }, 4000),
    )
  }

  const myqr = document.getElementById('myqr') as HTMLCanvasElement | null
  if (myqr) {
    // Signed by the attendee's own key and tied to the current 30 s window, so staff can't be
    // shown a ticket QR made up from someone else's (public) address, nor an old screenshot.
    const prove = wallet.prove?.bind(wallet)
    const say = (text: string) => myqr.replaceWith(Object.assign(document.createElement('p'), { className: 'muted small', textContent: text }))
    // Chain time, like the door: a phone with a wrong clock would otherwise show "expired" codes.
    const offset = chainTimeSeconds().then((t) => t - Date.now() / 1000).catch(() => 0)
    let failed = false
    let code = ''
    document.getElementById('copyTicket')?.addEventListener('click', async () => {
      if (!code) return toast('票券碼還沒產生好，請稍候', 'err')
      try {
        await navigator.clipboard.writeText(code)
        toast('已複製票券碼，約 1 分鐘內有效；請工作人員貼到門口頁的「手動輸入票券碼」')
      } catch {
        window.prompt('請手動複製票券碼', code)
      }
    })
    const drawTicket = async () => {
      if (!prove) {
        document.getElementById('copyTicket')?.remove()
        return say('ME Pass 目前無法產生簽章票券，請改用「掃碼簽到」。')
      }
      try {
        const w = currentWindow(Date.now() / 1000 + (await offset))
        const p = await prove(ticketText(e.id, w, wallet.address))
        if (leftPage(gen)) return
        code = `bpattendee:${e.id}:${wallet.address}:${w}:${p.pub}:${p.sig}`
        await QRCode.toCanvas(myqr, code, { width: 280, margin: 2, errorCorrectionLevel: 'L' })
      } catch {
        if (!failed) toast('票券 QR 產生失敗，請重新整理頁面', 'err')
        failed = true
      }
    }
    void drawTicket()
    timers.push(window.setInterval(() => void drawTicket(), 10_000))
  }

  const on = (sel: string, fn: () => Promise<void>) => {
    const b = document.getElementById(sel) as HTMLButtonElement | null
    b?.addEventListener('click', () => withBusy(b, fn))
  }
  on('share', async () => {
    const url = `${location.href.split('#')[0]}#/event/${e.id}`
    const text = `${e.title}｜${fmtTime(e.starts_at)}｜${priceLabel(e)}${BigInt(e.reward_per_attendee) > 0n && !rewardsGone ? `，出席領 ${toMec(e.reward_per_attendee)} MEC` : ''}`
    await shareEvent(e.title, text, url)
  })
  document.getElementById('recheck')?.addEventListener('click', () => void route())
  on('poster', async () => {
    const url = `${location.href.split('#')[0]}#/event/${e.id}`
    const dataUrl = await renderPoster({
      title: e.title,
      when: `${fmtTime(e.starts_at)} – ${fmtTime(e.ends_at)}`,
      venue: e.venue,
      price: priceLabel(e),
      reward: BigInt(e.reward_per_attendee) > 0n && !rewardsGone ? `${toMec(e.reward_per_attendee)} MEC` : undefined,
      kyc: !!e.min_kyc_level,
      url,
    })
    const img = document.getElementById('posterImg') as HTMLImageElement
    img.src = dataUrl
    img.hidden = false
    // `npm run dev` binds to 127.0.0.1, so a phone scanning this poster can't reach it.
    document.getElementById('posterNote')!.hidden = !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
    // Only show it; saving is a separate, explicit tap (no surprise downloads).
    document.getElementById('savePoster')!.hidden = false
    img.scrollIntoView({ behavior: 'smooth', block: 'center' })
  })
  on('savePoster', async () => {
    const img = document.getElementById('posterImg') as HTMLImageElement
    const where = await savePoster(img.src, `beaconpass-event-${e.id}.png`)
    toast(where === 'app' ? '海報已存到相簿' : '海報已下載')
  })
  on('topup', async () => {
    const amount = toUmec((document.getElementById('topAmt') as HTMLInputElement).value)
    if (BigInt(amount) <= 0n) throw new Error('請輸入加碼金額')
    const tx = await wallet.execute({ top_up_rewards: { event_id: e.id } }, [{ denom: NET.denom, amount }])
    toast(`已加碼 ${toMec(amount)} MEC，謝謝贊助！`, 'ok', tx)
    route()
  })
  on('buy', async () => {
    const funds = BigInt(e.ticket_price) > 0n ? [{ denom: NET.denom, amount: e.ticket_price }] : []
    const tx = await wallet.execute({ buy_ticket: { event_id: e.id } }, funds)
    toast('報名成功！', 'ok', tx)
    route()
  })
  on('refund', async () => {
    const back = ticket?.paid ?? '0'
    const tx = await withNote(
      { title: e.status === 'cancelled' ? '領回票款（活動已取消）' : '取消報名並退款', receive: `<b>${toMec(back)} MEC</b> 票款退回你的錢包` },
      () => wallet.execute({ refund_ticket: { event_id: e.id } }),
    )
    toast(`已退回 ${toMec(back)} MEC 票款`, 'ok', tx)
    route()
  })
  on('settle', async () => {
    const tx = await withNote(
      { receive: `<b>${toMec(settlePayout)} MEC</b>（票款 ${toMec(e.escrow)}＋剩餘獎勵池 ${toMec(e.reward_pool)}）` },
      () => wallet.execute({ settle: { event_id: e.id } }),
    )
    toast(`結算完成：${toMec(settlePayout)} MEC（票款 ${toMec(e.escrow)}＋剩餘獎勵池 ${toMec(e.reward_pool)}）已轉入你的錢包`, 'ok', tx)
    route()
  })
  on('cancel', async () => {
    if (!confirm('確定取消活動？獎勵池會退回給你，報名者可自行退款。')) return
    const tx = await withNote(
      { receive: `<b>${toMec(e.reward_pool)} MEC</b> 獎勵池退回你的錢包；報名者可自行領回票款` },
      () => wallet.execute({ cancel_event: { event_id: e.id } }),
    )
    toast(`活動已取消，${toMec(e.reward_pool)} MEC 獎勵池已退回`, 'ok', tx)
    route()
  })
}

function viewCreate() {
  const pad = (n: number) => String(n).padStart(2, '0')
  const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  const start = new Date(Date.now() + 3600_000)
  start.setMinutes(0)
  const end = new Date(start.getTime() + 2 * 3600_000)
  shell(
    '建立活動',
    `
    <form id="f" class="form">
      <label>活動名稱<input name="title" maxlength="80" required placeholder="例：期末成果分享會"></label>
      <label>地點<input name="venue" maxlength="120" placeholder="例：圖書館 2 樓討論室"></label>
      <div>
        <label>開始<input type="datetime-local" name="start" value="${local(start)}" required></label>
        <label>結束<input type="datetime-local" name="end" value="${local(end)}" required></label>
        <p id="timeHint" class="muted small" hidden></p>
      </div>
      <div class="row">
        <label>名額<input type="number" name="capacity" min="1" value="50" required></label>
        <label>票價 (MEC)<input name="price" inputmode="decimal" value="0"></label>
      </div>
      <div class="row">
        <label>每人出席獎勵 (MEC)<input name="reward" inputmode="decimal" value="0.01"></label>
        <label>存入獎勵池 (MEC)<input name="pool" inputmode="decimal" value="0.5"></label>
      </div>
      <p id="poolHint" class="muted small" hidden></p>
      <label>報名資格
        <select name="kyc">
          <option value="0" selected>不限</option>
          <option value="1">需要 ME ID</option>
          <option value="2">需要 ME ID 進階認證・防分身刷獎勵</option>
        </select>
      </label>
      <p id="kycHint" class="muted small" hidden>⚠ 只有綁定 ME ID 的錢包能報名，合約會在鏈上檢查。新建立的測試錢包沒有 ME ID，會被拒絕；測試網 ME ID 可在<a href="${FAUCET}" target="_blank" rel="noopener">水龍頭頁</a>的「測試網 ME ID」分頁申請。</p>
      <label class="check"><input type="checkbox" name="strict"> 嚴格模式：參加者必須連上門口的 Wi-Fi，簽到碼只發給本人（防遠端代簽）</label>
      <p class="muted small">票款由合約託管，活動結束後你才能領取；開始前報名者可全額退款。獎勵池在簽到時自動發給出席者，剩餘的結算時退回。</p>
      <button class="btn block" id="submit">建立活動</button>
    </form>`,
  )
  const form = document.getElementById('f') as HTMLFormElement
  const hint = document.getElementById('timeHint')!
  const checkTimes = () => {
    const s = new Date((form.elements.namedItem('start') as HTMLInputElement).value).getTime()
    const en = new Date((form.elements.namedItem('end') as HTMLInputElement).value).getTime()
    hint.textContent =
      en <= s ? '⚠ 結束時間要晚於開始時間' : s < Date.now() ? '開始時間已過：活動建立後會立即開始，可以馬上簽到。' : ''
    hint.hidden = !hint.textContent
  }
  form.addEventListener('input', checkTimes)
  const kyc = form.elements.namedItem('kyc') as HTMLSelectElement
  kyc.addEventListener('change', () => (document.getElementById('kycHint')!.hidden = kyc.value === '0'))
  // The pool pays one reward per check-in until it runs out; after that people check in for 0.
  // Keep it at "enough for every seat" until the organizer types their own amount, and always
  // say how many people it covers.
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement
  const poolHint = document.getElementById('poolHint')!
  let poolEdited = false
  field('pool').addEventListener('input', () => (poolEdited = true))
  const showCoverage = () => {
    const seats = Math.max(0, Math.floor(Number(field('capacity').value) || 0))
    let text = ''
    let lacking = false
    try {
      const reward = BigInt(toUmec(field('reward').value))
      if (!poolEdited) field('pool').value = toMec(reward * BigInt(seats)).replace(/,/g, '')
      const pool = BigInt(toUmec(field('pool').value))
      const covered = rewardsLeft(pool, reward)
      if (covered === null) text = pool > 0n ? '每人獎勵是 0：獎勵池不會發出去，結算時全數退回給你。' : ''
      else if (covered >= seats) text = `獎勵池可發給 ${covered.toLocaleString('en-US')} 人，${seats.toLocaleString('en-US')} 個名額都領得到。`
      else {
        lacking = true
        text = `⚠ 獎勵池只夠發給前 ${covered} 人（名額 ${seats.toLocaleString('en-US')} 人），第 ${covered + 1} 位起簽到不會有獎勵。要讓每個人都領到，請存入 ${toMec(reward * BigInt(seats))} MEC。`
      }
    } catch {
      /* not a valid amount yet: the submit handler explains */
    }
    poolHint.textContent = text
    poolHint.className = lacking ? 'err small' : 'muted small'
    poolHint.hidden = !text
  }
  form.addEventListener('input', showCoverage)
  showCoverage()
  form.addEventListener('submit', (ev) => {
    ev.preventDefault()
    const btn = document.getElementById('submit') as HTMLButtonElement
    withBusy(btn, async () => {
      const d = new FormData(form)
      const wallet = await getWallet()
      const pool = toUmec(String(d.get('pool') || '0'))
      const reward = toUmec(String(d.get('reward') || '0'))
      const startsAt = Math.floor(new Date(String(d.get('start'))).getTime() / 1000)
      const endsAt = Math.floor(new Date(String(d.get('end'))).getTime() / 1000)
      const title = String(d.get('title') || '').trim()
      if (!title) throw new Error('請填寫活動名稱')
      if (!startsAt || !endsAt) throw new Error('請填寫開始與結束時間')
      if (endsAt <= startsAt) throw new Error('結束時間必須晚於開始時間')
      if (endsAt <= Date.now() / 1000) throw new Error('結束時間已經過了，請選未來的時間')
      // Fewer rewards than seats is allowed (a sponsor may top up later), but never by accident.
      const seats = Number(d.get('capacity'))
      const covered = rewardsLeft(pool, reward)
      if (covered !== null && covered >= 1 && covered < seats) {
        const go = await sheetChoice(`
          <p class="muted small">請確認</p>
          <h3>獎勵池只夠發給前 ${covered} 人</h3>
          <p>名額是 ${esc(seats)} 人，每人 ${toMec(reward)} MEC，但獎勵池只有 ${toMec(pool)} MEC。第 ${covered + 1} 位起簽到不會有獎勵。</p>
          <p class="muted small">要讓每個人都領到，請存入 ${toMec(BigInt(reward) * BigInt(seats))} MEC；之後也可以在活動頁「贊助加碼獎勵池」補足。</p>
          <div class="row"><button class="btn ghost" data-v="">回去修改</button><button class="btn" data-v="1">照這樣建立</button></div>`)
        if (!go) return
      }
      if (BigInt(reward) > 0n && BigInt(pool) < BigInt(reward)) {
        throw new Error(`每人出席獎勵 ${toMec(reward)} MEC，但獎勵池只有 ${toMec(pool)} MEC，出席者會領不到。請存入至少 ${toMec(reward)} MEC，或把每人獎勵設為 0。`)
      }
      const pubkey = newDoorKey() // stays on this device; only the pubkey goes on chain
      const tx = await wallet.execute(
        {
          create_event: {
            title,
            venue: String(d.get('venue') || '').trim(),
            starts_at: startsAt,
            ends_at: endsAt,
            capacity: Number(d.get('capacity')),
            ticket_price: toUmec(String(d.get('price') || '0')),
            checkin_pubkey: pubkey,
            reward_per_attendee: reward,
            min_kyc_level: Number(d.get('kyc') || 0),
            require_link: d.get('strict') === 'on',
          },
        },
        BigInt(pool) > 0n ? [{ denom: NET.denom, amount: pool }] : [],
      )
      toast('活動已建立！這台裝置可開啟門口簽到 QR', 'ok', tx)
      // Go straight to the new event (organizer tools + door QR), not back to the list.
      const created = (await listEvents())
        .filter((e) => e.organizer === wallet.address && e.title === title)
        .sort((a, b) => b.id - a.id)[0]
      redirect(created ? `#/event/${created.id}` : '#/')
    })
  })
}

async function viewDoor(id: number) {
  const gen = routeGen
  // Chain time, so a door computer with a fast clock does not close the door early.
  const [e, wallet, chainNow] = await Promise.all([getEvent(id), getWallet(), chainTimeSeconds()])
  if (leftPage(gen)) return
  if (e.status !== 'open' || chainNow > e.ends_at) {
    shell('門口簽到', `<div class="center-box"><p class="err">這場活動${e.status === 'open' ? '已經結束' : '已取消或已結算'}，不能再簽到。</p><a class="btn" href="#/event/${e.id}">回活動頁</a></div>`)
    return
  }
  if (!hasDoorKey(e.checkin_pubkey)) {
    shell(
      '門口簽到',
      `<div class="box"><b>這台裝置沒有門口金鑰</b><p class="muted">請在建立活動的裝置上開啟，或從那台裝置匯出金鑰後貼到這裡。</p>
       <textarea id="imp" rows="3" placeholder="bpdoor:…"></textarea><button id="doimp" class="btn small">匯入</button></div>`,
    )
    document.getElementById('doimp')!.addEventListener('click', () => {
      let pub: string
      try {
        pub = importDoorKey((document.getElementById('imp') as HTMLTextAreaElement).value)
      } catch {
        return toast('格式不正確：請貼上從建立活動那台裝置匯出的門口金鑰（bpdoor: 開頭）', 'err')
      }
      if (pub !== e.checkin_pubkey) toast('金鑰不屬於這場活動', 'err')
      else route()
    })
    return
  }

  if (e.require_link) return strictDoor(e)
  // Staff check-in is an organizer-signed tx; a borrowed door key alone can't send it.
  const isOrg = wallet.address === e.organizer

  shell(
    `門口簽到・${e.title}`,
    `
    <section class="door">
      <div id="doorTop" class="door-top">
        <div><canvas id="qr"></canvas></div>
        <div id="camCol" hidden>
          <div id="cam" class="door-cam"></div>
          <p class="muted small">對準參加者手機上的票券 QR（活動頁「沒辦法掃碼？」裡），可以一個接一個掃</p>
        </div>
      </div>
      <div class="meter"><div id="bar"></div></div>
      <p class="big"><span id="att">${e.attended}</span> / <span id="sold">${e.sold}</span> 已簽到</p>
      <p class="muted">請參加者用 BeaconPass 的「掃碼簽到」掃這個 QR・每 ${WINDOW_SECONDS} 秒更新，截圖無效</p>
      <div class="row wrap center">
        ${isOrg ? '<button id="staff" class="btn small">掃描參加者 QR（工作人員簽到）</button>' : ''}
        <button id="export" class="btn ghost small">匯出門口金鑰</button>
      </div>
      ${
        isOrg
          ? `<details class="box"><summary>沒有相機？手動輸入票券碼（工作人員簽到）</summary>
               <p class="muted small">參加者在活動頁展開「沒辦法掃碼？」，按「複製票券碼」傳給你；約 1 分鐘內有效。</p>
               <div class="row"><input id="staffPaste" placeholder="bpattendee:…" autocomplete="off" spellcheck="false"><button id="staffGo" class="btn small">替他簽到</button></div></details>`
          : ''
      }
      ${
        NET.chainId !== 'me-chain'
          ? `<details class="box"><summary>手邊沒有手機？用這台裝置模擬參加者（僅測試網）</summary>
               <p class="muted small">在新分頁打開「掃到這個 QR」的結果，用這台裝置的測試錢包報名並簽到，等同手機掃碼。正式活動不會有這個按鈕。</p>
               <button id="selfTest" class="btn small">在新分頁模擬掃碼簽到</button></details>`
          : ''
      }
      ${
        isOrg
          ? ''
          : '<p class="muted small">這台裝置用門口金鑰顯示自助簽到 QR。「掃描參加者 QR（工作人員簽到）」要由主辦方錢包送出，請在主辦方的裝置上使用。</p>'
      }
    </section>`,
  )

  // Align with chain time so codes are not rejected when the device clock drifts.
  const offset = (await chainTimeSeconds()) - Date.now() / 1000
  if (leftPage(gen)) return
  const canvas = document.getElementById('qr') as HTMLCanvasElement
  const bar = document.getElementById('bar')!
  let lastWindow = -1
  const draw = () => {
    const now = Date.now() / 1000 + offset
    const w = currentWindow(now)
    bar.style.width = `${100 - ((now % WINDOW_SECONDS) / WINDOW_SECONDS) * 100}%`
    if (w !== lastWindow) {
      lastWindow = w
      const url = checkinUrl(e.id, w, signWindow(e.checkin_pubkey, e.id, w))
      QRCode.toCanvas(canvas, url, { width: Math.min(400, window.innerWidth - 64), margin: 1, errorCorrectionLevel: 'M' })
    }
  }
  draw()
  const t1 = setInterval(draw, 250)
  // Testnet demo for a judge with one computer: open exactly what a phone would get from the QR.
  document.getElementById('selfTest')?.addEventListener('click', () => {
    const w = currentWindow(Date.now() / 1000 + offset)
    window.open(checkinUrl(e.id, w, signWindow(e.checkin_pubkey, e.id, w)), '_blank')
  })
  const t2 = setInterval(async () => {
    try {
      const fresh = await getEvent(id)
      if (leftPage(gen)) return
      if (fresh.status !== 'open' || Date.now() / 1000 + offset > fresh.ends_at) return void route()
      document.getElementById('att')!.textContent = String(fresh.attended)
      // Walk-ins register at the door, so the number of tickets grows too.
      document.getElementById('sold')!.textContent = String(fresh.sold)
    } catch {}
  }, 5000)
  let scanner: { stop: () => void } | null = null
  cleanup = () => {
    clearInterval(t1)
    clearInterval(t2)
    scanner?.stop()
  }

  document.getElementById('export')!.addEventListener('click', () => {
    const k = exportDoorKey(e.checkin_pubkey)!
    navigator.clipboard?.writeText(k)
    toast('已複製門口金鑰，請只分享給工作人員')
  })
  // Staff check-in keeps the camera open: scan one attendee after another until "停止掃描".
  const staffBtn = document.getElementById('staff') as HTMLButtonElement | null
  const staffLabel = staffBtn?.textContent ?? ''
  // bpattendee:{event}:{address}:{window}:{pubkey}:{signature}, signed by the attendee's wallet.
  const ticketOf = (data: string) => {
    const m = /^bpattendee:(\d+):(me1[0-9a-z]+):(\d+):([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/.exec(data)
    return m && Number(m[1]) === e.id ? m : null
  }
  const checkedIn = new Set<string>()
  const refused = new Map<string, number>()
  let busy = false
  const onTicket = async (data: string) => {
    const m = ticketOf(data)
    if (!m) {
      return toast(data.startsWith('bpattendee:') ? '這張票不是這場活動的（或是舊版票券 QR），請參加者重新打開這場活動的頁面' : '這不是參加者的票券 QR，請對準「我的票」上的 QR', 'err')
    }
    const who = m[2]
    if (checkedIn.has(who)) return toast(`${short(who)} 已經簽到過了`)
    // Both devices sign/check against chain time (not their own clocks), so a phone whose clock is
    // off doesn't look like a screenshot. One window of slack either way covers the 10 s redraw.
    if (Math.abs(Number(m[3]) - currentWindow(Date.now() / 1000 + offset)) > 1) {
      return toast('這張票券 QR 已過期（可能是截圖），請參加者重新整理活動頁，出示最新的 QR', 'err')
    }
    if (!verifyProof(who, ticketText(e.id, Number(m[3]), who), { pub: m[4], sig: m[5] })) {
      return toast('票券 QR 的簽章不正確，可能是偽造的，請參加者改用「掃碼簽到」', 'err')
    }
    if (busy) return // one signature at a time; the code is seen again a few seconds later
    if (Date.now() - (refused.get(who) ?? 0) < 10_000) return // just told staff why; don't repeat
    busy = true
    try {
      const tx = await wallet.execute({ staff_check_in: { event_id: e.id, attendee: who } })
      checkedIn.add(who)
      toast(`✔ ${short(who)} 簽到完成`, 'ok', tx)
    } catch (err) {
      // Staff are reading this, not the attendee: say who it is about.
      const msg = String((err as Error)?.message)
      if (/already checked in/.test(msg)) {
        checkedIn.add(who)
        toast(`${short(who)} 已經簽到過了`)
      } else if (/no ticket/.test(msg)) {
        refused.set(who, Date.now())
        toast(`${short(who)} 沒有報名這場活動`, 'err')
      } else {
        refused.set(who, Date.now())
        toastErr(err)
      }
    } finally {
      busy = false
    }
  }
  if (staffBtn) staffBtn.addEventListener('click', () => {
    const cam = document.getElementById('cam')!
    const camCol = document.getElementById('camCol')!
    const top = document.getElementById('doorTop')!
    if (scanner) {
      scanner.stop()
      scanner = null
      cam.replaceChildren()
      camCol.hidden = true
      top.classList.remove('door-grid')
      staffBtn.textContent = staffLabel
      return
    }
    // Camera beside the door QR (as on the strict door), so neither scrolls out of view.
    camCol.hidden = false
    top.classList.add('door-grid')
    scanner = scanQrLoop(cam, (d) => void onTicket(d), (err) => toast(err.message, 'err'), { facing: 'environment' })
    staffBtn.textContent = '停止掃描'
  })
  const paste = document.getElementById('staffPaste') as HTMLInputElement | null
  document.getElementById('staffGo')?.addEventListener('click', () => {
    if (!paste?.value.trim()) return toast('請先貼上參加者的票券碼', 'err')
    refused.clear() // a deliberate retry by staff is not the camera seeing the same code again
    void onTicket(paste.value.trim()).then(() => (paste.value = ''))
  })
}

/**
 * Strict-mode door: shows a link QR (a fresh one every 15 s and after each attendee), keeps the
 * camera on, and for each phone that shows its answer code: opens a LAN-only link, measures the
 * round trip, then sends that phone a check-in code bound to its own address.
 */
async function strictDoor(e: BeaconEvent) {
  shell(
    `門口簽到・${e.title}`,
    `
    <section class="door">
      <p class="chip warn">嚴格模式</p>
      <div class="door-grid">
        <div>
          <canvas id="qr"></canvas>
          <p class="muted small">① 參加者連上這裡的 Wi-Fi，用「掃碼簽到」掃這個 QR</p>
        </div>
        <div>
          <div id="cam" class="door-cam"></div>
          <p class="muted small">② 把手機畫面朝向這個鏡頭，其餘自動完成</p>
          <p id="camState" class="small"></p>
          <button id="camRestart" class="btn ghost small" hidden>重新開啟鏡頭</button>
        </div>
      </div>
      <p class="big"><span id="att">${e.attended}</span> / <span id="sold">${e.sold}</span> 已簽到</p>
      <ul id="feed" class="feed"></ul>
    </section>`,
  )
  // Taken before the first await, so leaving the page during it is noticed.
  const gen = routeGen
  const offset = (await chainTimeSeconds()) - Date.now() / 1000
  if (leftPage(gen)) return
  const canvas = document.getElementById('qr') as HTMLCanvasElement
  const feed = document.getElementById('feed')!
  // A code left in front of the camera is read again every few seconds: log a repeated
  // message once instead of flooding the feed.
  let lastNote = { text: '', at: 0 }
  const note = (text: string, kind: 'ok' | 'err' | '' = '') => {
    if (text === lastNote.text && Date.now() - lastNote.at < 15_000) return
    lastNote = { text, at: Date.now() }
    const li = document.createElement('li')
    li.className = kind
    li.textContent = `${new Date().toLocaleTimeString('zh-TW')}  ${text}`
    feed.prepend(li)
    while (feed.children.length > 8) feed.lastElementChild!.remove()
  }

  const pool = new Map<string, DoorOffer>()
  const inflight = new Set<RTCPeerConnection>()
  let rotating = false
  const rotate = async () => {
    if (rotating) return
    rotating = true
    try {
      const o = await makeOffer(e.id)
      pool.set(o.id, o)
      for (const [id, old] of pool) {
        if (Date.now() - old.createdAt > 90_000) {
          old.pc.close()
          pool.delete(id)
        }
      }
      await QRCode.toCanvas(canvas, o.payload, { width: Math.min(340, window.innerWidth - 48), margin: 1, errorCorrectionLevel: 'L' })
    } finally {
      rotating = false
    }
  }
  await rotate()
  const t1 = setInterval(rotate, 15_000)
  const t2 = setInterval(async () => {
    try {
      const fresh = await getEvent(e.id)
      if (leftPage(gen)) return
      // Cancelled elsewhere or past its end: re-render, which shows why check-in stopped.
      if (fresh.status !== 'open' || Date.now() / 1000 + offset > fresh.ends_at) return void route()
      document.getElementById('att')!.textContent = String(fresh.attended)
      // Walk-ins register at the door, so the number of tickets grows too.
      document.getElementById('sold')!.textContent = String(fresh.sold)
    } catch {}
  }, 5000)

  // Answer codes already handled: the phone keeps showing its code for a moment after the
  // link opens, so seeing it again is expected, not an error.
  const handled = new Set<string>()
  const handle = async (data: string) => {
    if (handled.has(data)) return
    if (data.startsWith('bpattendee:')) {
      return note('這是報名票券 QR，嚴格模式不能用：請參加者按「掃碼簽到」掃左邊的 QR，再把手機出現的回應碼朝向鏡頭', 'err')
    }
    if (data.includes('#/checkin?')) return note('這是一般簽到碼，嚴格模式要用「掃碼簽到」掃左邊的 QR，再出示回應碼', 'err')
    if (!data.startsWith(ANSWER_PREFIX)) return note('看不懂這個 QR：請出示「掃碼簽到」後手機上出現的回應碼', 'err')
    let ans: any
    try {
      ans = JSON.parse(data.slice(ANSWER_PREFIX.length))
    } catch {
      return
    }
    const offer = pool.get(ans.i)
    if (!offer) return note('這個回應碼已失效（可能有人先用了同一個連線碼），請參加者重新掃門口最新的 QR', 'err')
    handled.add(data)
    pool.delete(ans.i)
    inflight.add(offer.pc)
    void rotate() // next attendee gets a fresh code right away
    try {
      await offer.pc.setRemoteDescription(expand(ans, 'answer'))
      await opened(offer.ch, 10_000)
      const addr = await nextMessage(offer.ch, (m) => (typeof m.hello === 'string' ? m.hello : undefined), 5000)
      // Don't take the phone's word for its address: it must sign a one-time challenge with
      // that address's key, or someone on site could fetch a code for an absent friend.
      const challenge = newChallenge()
      const answer = nextMessage(offer.ch, (m) => (m.proof !== undefined || m.fail !== undefined ? m : undefined), 15_000)
      send(offer.ch, { challenge })
      const proved = await answer
      if (proved.fail) return note(`${short(addr)}：${proved.fail}`, 'err')
      if (!verifyProof(addr, helloText(e.id, challenge, addr), proved.proof)) {
        send(offer.ch, { reject: '無法證明這個地址屬於這支手機' })
        return note(`${short(addr)} 無法證明是本人地址，已拒絕`, 'err')
      }
      const rtt = median(await measureRtt(offer.ch, 10))
      if (rtt > MAX_MEDIAN_RTT_MS) {
        send(offer.ch, { reject: `延遲 ${rtt.toFixed(0)} ms，不像在現場` })
        return note(`${short(addr)} 延遲 ${rtt.toFixed(0)} ms，已拒絕`, 'err')
      }
      if (leftPage(gen)) return
      const w = currentWindow(Date.now() / 1000 + offset)
      send(offer.ch, { code: { w, s: signLinked(e.checkin_pubkey, e.id, w, addr) }, rtt })
      note(`${short(addr)} 已連上（${rtt.toFixed(0)} ms），簽到碼已發送`)
      const done = await nextMessage(offer.ch, (m) => (m.done !== undefined || m.fail !== undefined ? m : undefined), 120_000).catch(() => null)
      if (done?.done !== undefined) note(`✔ ${short(addr)} 簽到完成`, 'ok')
      else if (done?.fail) note(`${short(addr)}：${done.fail}`, 'err')
    } catch {
      note('沒有連上：參加者可能不在這個 Wi-Fi，或網路開了用戶端隔離', 'err')
    } finally {
      setTimeout(() => {
        offer.pc.close()
        inflight.delete(offer.pc)
      }, 2000)
    }
  }
  const startCam = () => scanQrLoop(document.getElementById('cam')!, (d) => void handle(d), (err) => note(err.message, 'err'))
  let cam = startCam()
  // Show whether the camera is actually delivering frames, so a dead camera isn't mistaken for
  // "the phone's code doesn't work".
  const camState = document.getElementById('camState')!
  const camRestart = document.getElementById('camRestart') as HTMLButtonElement
  const t3 = setInterval(() => {
    const h = cam.health()
    camState.className = `small ${h.state === 'live' ? 'ok' : h.state === 'starting' ? 'muted' : 'err'}`
    camState.textContent =
      h.state === 'live' ? '● 鏡頭運作中' : h.state === 'starting' ? '鏡頭啟動中…' : h.state === 'ended' ? '⚠ 鏡頭已中斷' : `⚠ 鏡頭 ${Math.round(h.idleMs / 1000)} 秒沒有畫面`
    camRestart.hidden = h.state === 'live' || h.state === 'starting'
  }, 1000)
  camRestart.addEventListener('click', () => {
    cam.stop()
    cam = startCam()
    note('已重新開啟鏡頭')
  })
  cleanup = () => {
    clearInterval(t1)
    clearInterval(t2)
    clearInterval(t3)
    cam.stop()
    pool.forEach((o) => o.pc.close())
    inflight.forEach((pc) => pc.close())
  }
}

function histogramSvg(times: number[], from: number, to: number): string {
  if (!times.length) return '<p class="muted">還沒有人簽到</p>'
  // Zoom to the actual check-ins (at least a 10-minute window) so short bursts are readable.
  let lo = Math.min(...times)
  let hi = Math.max(...times)
  if (hi - lo < 600) {
    const mid = (lo + hi) / 2
    lo = mid - 300
    hi = mid + 300
  }
  lo = Math.max(lo, from - 3600)
  hi = Math.min(Math.max(hi, lo + 60), to + 3600)
  const buckets = 12
  const size = Math.max(60, Math.ceil((hi - lo) / buckets))
  hi = lo + size * buckets // the right-hand label must match the last bucket
  const counts = new Array(buckets).fill(0)
  for (const t of times) counts[Math.min(buckets - 1, Math.floor((t - lo) / size))]++
  const max = Math.max(...counts)
  const w = 300
  const h = 90
  const bw = w / buckets
  const bars = counts
    .map((c, i) => {
      const bh = max ? (c / max) * (h - 16) : 0
      return `<rect x="${i * bw + 2}" y="${h - bh}" width="${bw - 4}" height="${bh}" rx="3"><title>${c} 人</title></rect>${c ? `<text x="${i * bw + bw / 2}" y="${h - bh - 3}">${c}</text>` : ''}`
    })
    .join('')
  const label = (t: number) => new Date(t * 1000).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false })
  return `<svg class="hist" viewBox="0 0 ${w} ${h + 16}" role="img" aria-label="簽到時間分布"><line class="base" x1="0" y1="${h}" x2="${w}" y2="${h}"/>${bars}
    <text class="axis l" x="0" y="${h + 14}">${label(lo)}</text>
    <text class="axis r" x="${w}" y="${h + 14}">${label(hi)}</text></svg>`
}

function downloadCsv(name: string, rows: (string | number)[][]) {
  // Cells starting with = + - @ would run as formulas in Excel; prefix them with an apostrophe.
  const cell = (c: string | number) => {
    const t = String(c)
    return `"${(/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`
  }
  const csv = '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

async function viewDashboard(id: number) {
  shell('數據面板', '<p class="muted">載入中…</p>')
  const gen = routeGen
  const [e, list, records] = await Promise.all([getEvent(id), getAttendees(id), checkInRecords(id)])
  if (leftPage(gen)) return
  const checked = list.filter((a) => a.ticket.checked_in_at)
  // Self check-ins are proven by the attendee's own signed tx; staff check-ins rest on the
  // organizer's word, so a sponsor should be able to tell them apart.
  // A check-in the tx index did not return (index lagging, pruned, or past the page limit) is
  // 'unknown', never counted as self: that would inflate the number sponsors are told to trust.
  const how = (a: { address: string; ticket: { checked_in_at: number | null } }) => {
    if (!a.ticket.checked_in_at || records === null) return ''
    const r = records.get(a.address)
    return !r ? 'unknown' : r.method === 'staff' ? 'staff' : 'self'
  }
  // The check-in time doubles as the link to that check-in's transaction.
  const when = (a: { address: string; ticket: Ticket }) => {
    if (!a.ticket.checked_in_at) return ''
    const time = fmtTime(a.ticket.checked_in_at)
    return txLink(records?.get(a.address)?.hash, time) || time
  }
  const staffCount = checked.filter((a) => how(a) === 'staff').length
  const selfCount = checked.filter((a) => how(a) === 'self').length
  const unknownCount = checked.filter((a) => how(a) === 'unknown').length
  // After a cancellation, a refund removes the ticket but the check-in stays in `attended`.
  const refunded = Math.max(0, e.attended - checked.length)
  // Their check-in transactions are still on chain, with the reward they kept.
  const onList = new Set(list.map((a) => a.address))
  const refundedRecords = records ? [...records].filter(([addr]) => !onList.has(addr)) : []
  const rate = attendanceRate(e.sold, e.attended)
  const extra = [unknownCount ? `${unknownCount} 人查不到簽到交易、方式不明` : '', refunded ? `${refunded} 人在活動取消後已退票，不在名單中` : '']
    .filter(Boolean)
    .join('；')
  const summary =
    records === null
      ? `${e.attended} 人簽到。`
      : `${e.attended} 人簽到：${selfCount} 人自己用錢包簽到，${staffCount} 人由工作人員代簽（占已知方式的 ${staffShare(selfCount + staffCount, staffCount)}%）${extra ? `；${extra}` : ''}。`
  const rewards =
    checked.reduce((s, a) => s + BigInt(a.ticket.reward_paid), 0n) + refundedRecords.reduce((s, [, r]) => s + BigInt(r.reward), 0n)
  const revenue = list.reduce((s, a) => s + BigInt(a.ticket.paid), 0n)
  // "2026-12-05 15:14:16" in local time: Excel and Google Sheets read it as a date they can sort.
  const fmtFull = (t: number | null) => {
    if (!t) return ''
    const d = new Date(t * 1000)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }
  shell(
    `數據・${e.title}`,
    `
    ${isSeededEvent(e.id) ? SEEDED_NOTE : ''}
    <p class="report-summary">${summary}</p>
    <section class="stats">
      <div class="stat"><b>${e.sold}<small>/${e.capacity}</small></b><span>報名</span></div>
      <div class="stat"><b>${e.attended}</b><span>鏈上簽到${records === null ? '' : `<small>自助 ${selfCount}・工作人員 ${staffCount}${unknownCount + refunded ? `・其他 ${unknownCount + refunded}` : ''}</small>`}</span></div>
      <div class="stat"><b>${rate === null ? '—' : `${rate}%`}</b><span>出席率</span></div>
      <div class="stat"><b>${toMec(revenue.toString())}</b><span>票款 MEC</span></div>
      <div class="stat"><b>${toMec(rewards.toString())}</b><span>已發獎勵 MEC</span></div>
      <div class="stat"><b>${toMec(e.reward_pool)}</b><span>獎勵池剩餘</span></div>
    </section>
    <h3>簽到時間分布</h3>
    <div class="box">${histogramSvg(checked.map((a) => a.ticket.checked_in_at!), e.starts_at - 1800, e.ends_at)}</div>
    <div class="row wrap"><button id="csv" class="btn small">匯出 CSV（贊助商報告）</button><span class="muted small">${records === null ? '每筆皆可在區塊瀏覽器以地址查證' : '點簽到時間，可查看那一筆交易'}</span></div>
    <p class="muted small">${
      records === null
        ? '目前查不到節點的交易索引，無法區分自助簽到與工作人員簽到，也無法附上每筆簽到的交易連結。'
        : '「自助」是參加者自己用錢包送出的簽到；「工作人員」是主辦的裝置代為簽到，可信度取決於主辦。'
    }</p>
    <h3>名單（${list.length}）</h3>
    <div class="table">
      ${list
        .map(
          (a) => `<div class="tr">${a.ticket.checked_in_at ? `<a class="mono" href="#/proof/${e.id}/${a.address}" title="開啟這位出席者的出席證明">${short(a.address)}</a>` : `<span class="mono">${short(a.address)}</span>`}
            <span>${a.ticket.checked_in_at ? `<span class="chip ok">已簽到${how(a) === 'staff' ? '・工作人員' : how(a) === 'self' ? '・自助' : how(a) === 'unknown' ? '・方式不明' : ''}</span>` : '<span class="chip gray">未到</span>'}</span>
            <span class="muted small">${when(a)}</span></div>`,
        )
        .join('') || '<p class="muted">尚無報名</p>'}
    </div>`,
    true,
    'page-wide',
  )
  document.getElementById('csv')!.addEventListener('click', () =>
    downloadCsv(`beaconpass-event-${e.id}.csv`, [
      ['event_id', 'title', 'address', 'paid_mec', 'bought_at', 'checked_in_at', 'check_in_by', 'reward_mec', 'check_in_tx', 'ticket'],
      // Checked in, then refunded after a cancellation: the ticket is gone but the reward was paid.
      ...refundedRecords.map(([addr, r]) => [e.id, e.title, addr, '', '', '', r.method === 'staff' ? 'staff' : 'attendee', toMec(r.reward), r.hash, 'refunded']),
      ...list.map((a) => [
        e.id,
        e.title,
        a.address,
        toMec(a.ticket.paid),
        fmtFull(a.ticket.bought_at),
        fmtFull(a.ticket.checked_in_at),
        how(a) === 'staff' ? 'staff' : how(a) === 'self' ? 'attendee' : a.ticket.checked_in_at ? 'unknown' : '',
        toMec(a.ticket.reward_paid),
        records?.get(a.address)?.hash ?? '',
        'held',
      ]),
    ]),
  )
}

function viewCreateSeries() {
  shell('建立系列活動', '<p class="muted">載入你的活動…</p>')
  const gen = routeGen
  ;(async () => {
    const wallet = await getWallet()
    const now = Date.now() / 1000
    const mine = (await listEvents()).filter((e) => e.organizer === wallet.address && e.status === 'open' && e.ends_at > now)
    if (leftPage(gen)) return
    const pad = (n: number) => String(n).padStart(2, '0')
    const end = new Date(Math.max(Date.now() + 30 * 86400_000, ...mine.map((e) => (e.ends_at + 7 * 86400) * 1000)))
    const local = `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}T23:59`
    shell(
      '建立系列活動',
      `<form id="f" class="form">
        <label>系列名稱<input name="title" maxlength="80" required placeholder="例：這學期的讀書會"></label>
        <fieldset class="box"><legend>包含的活動（你主辦、尚未結束的）</legend>
          ${
            mine.length
              ? mine.map((e) => `<label class="check"><input type="checkbox" name="ev" value="${e.id}" checked> ${esc(e.title)} <span class="muted small">${fmtTime(e.starts_at)}</span></label>`).join('')
              : '<p class="muted">你還沒有可加入的活動，請先建立活動。</p>'
          }
        </fieldset>
        <div class="row">
          <label>出席幾場可領<input type="number" name="threshold" min="1" value="${Math.max(1, Math.ceil(mine.length * 0.7))}" required></label>
          <label>每人加碼 (MEC)<input name="bonus" inputmode="decimal" value="0.1" required></label>
        </div>
        <label>存入獎勵池 (MEC)<input name="pool" inputmode="decimal" value="0.5" required></label>
        <label>主辦可收回獎勵池的時間<input type="datetime-local" name="closes" value="${local}" required></label>
        <p class="muted small">這個時間之前主辦方無法取回獎勵池；之後可領回剩餘部分（參加者在主辦收回前都能領）。出席紀錄以鏈上簽到為準。</p>
        <button class="btn block" id="submit">建立系列</button>
      </form>`,
    )
    const form = document.getElementById('f') as HTMLFormElement
    form.addEventListener('submit', (ev) => {
      ev.preventDefault()
      const btn = document.getElementById('submit') as HTMLButtonElement
      withBusy(btn, async () => {
        const d = new FormData(form)
        const ids = d.getAll('ev').map(Number)
        const threshold = Number(d.get('threshold'))
        const seriesTitle = String(d.get('title') || '').trim()
        if (!seriesTitle) throw new Error('請填寫系列名稱')
        if (!ids.length) throw new Error('請至少選一場活動')
        if (threshold > ids.length) throw new Error('出席門檻不能超過活動場數')
        const pool = toUmec(String(d.get('pool') || '0'))
        const bonus = toUmec(String(d.get('bonus') || '0'))
        if (BigInt(bonus) <= 0n) throw new Error('每人加碼要大於 0')
        if (BigInt(pool) < BigInt(bonus)) {
          throw new Error(`每人加碼 ${toMec(bonus)} MEC，但獎勵池只有 ${toMec(pool)} MEC，達標的人會領不到。請存入至少 ${toMec(bonus)} MEC。`)
        }
        const closesAt = Math.floor(new Date(String(d.get('closes'))).getTime() / 1000)
        if (!closesAt || closesAt <= Date.now() / 1000) throw new Error('收回時間要在未來')
        const tx = await wallet.execute(
          {
            create_series: {
              title: seriesTitle,
              threshold,
              bonus,
              closes_at: closesAt,
              event_ids: ids,
            },
          },
          BigInt(pool) > 0n ? [{ denom: NET.denom, amount: pool }] : [],
        )
        toast('系列已建立！', 'ok', tx)
        redirect('#/')
      })
    })
  })().catch((e) => shell('發生錯誤', `<div class="center-box"><p class="err">${esc(errMsg(e))}</p><a class="btn" href="#/">回首頁</a></div>`))
}

async function viewSeries(id: number) {
  shell('系列活動', '<p class="muted">載入中…</p>')
  const gen = routeGen
  const [s, wallet, clock] = await Promise.all([getSeries(id), getWallet(), chainClock()])
  const [progress, badges, events] = await Promise.all([
    getSeriesProgress(id, wallet.address),
    getBadges(wallet.address).catch(() => []),
    Promise.all(s.event_ids.map((eid) => getEvent(eid).catch(() => null))),
  ])
  if (leftPage(gen)) return
  const done = new Set(badges.map((b) => b.event_id))
  const now = clock()
  const pct = Math.min(100, Math.round((progress.attended / s.threshold) * 100))
  const canClaim = !progress.claimed && progress.attended >= s.threshold
  const isOrg = s.organizer === wallet.address
  // Events of this series the visitor has not attended and can still check in to.
  const stillOpen = events.filter((e) => e && !done.has(e.id) && e.status === 'open' && now <= e.ends_at).length
  const reachable = progress.claimed || seriesReachable(s.threshold, progress.attended, stillOpen)
  // Closed by the organizer: the pool is back with them and nothing more can be claimed.
  const seriesClosed = now > s.closes_at && BigInt(s.pool) === 0n
  shell(
    s.title,
    `<section class="detail">
      <h2>${esc(s.title)}</h2>
      <p>${
        progress.claimed
          ? `出席 <b>${s.threshold}</b> 場的加碼 <span class="reward">${toMec(s.bonus)} MEC</span>，你已領取`
          : `出席其中 <b>${s.threshold}</b> 場，即可再領 <span class="reward">${toMec(s.bonus)} MEC</span>`
      }</p>
      <div class="meter wide"><div style="width:${pct}%"></div></div>
      <p class="big">${progress.attended} / ${s.threshold} 場 ${progress.claimed ? '<span class="chip ok">已領取</span>' : ''}</p>
      <p class="muted small">${
        seriesClosed
          ? `系列已截止：已有 ${s.claimed} 人領取，獎勵池已發完或由主辦收回，不能再領取。`
          : `獎勵池剩 ${toMec(s.pool)} MEC・已有 ${s.claimed} 人領取・${fmtTime(s.closes_at)} 後主辦可收回剩餘獎勵池（之前可隨時領取）`
      }</p>
      ${canClaim ? '<button id="claim" class="btn block">領取系列加碼</button>' : ''}
      ${
        reachable
          ? ''
          : `<div class="box notice"><b>${icon('alert')}這個系列目前集不滿</b><span class="muted small">還能簽到的場次剩 ${stillOpen} 場，不足 ${s.threshold} 場的門檻。</span></div>`
      }
      ${isSeededSeries(s.id) ? SEEDED_NOTE : ''}
    </section>
    <h3>系列中的活動</h3>
    <div class="list">${events
      .map((e) =>
        e
          ? `<a class="card" href="#/event/${e.id}"><div class="card-top">${done.has(e.id) ? '<span class="chip ok">✔ 已出席</span>' : '<span class="chip gray">未出席</span>'}<span class="muted">${fmtTime(e.starts_at)}</span></div><h2>${esc(e.title)}</h2></a>`
          : '',
      )
      .join('')}</div>
    ${isOrg && now > s.closes_at && BigInt(s.pool) > 0n ? '<button id="close" class="btn ghost block">截止結算，領回剩餘獎勵池</button>' : ''}`,
  )
  const on = (sel: string, fn: () => Promise<void>) => {
    const b = document.getElementById(sel) as HTMLButtonElement | null
    b?.addEventListener('click', () => withBusy(b, fn))
  }
  on('claim', async () => {
    const tx = await withNote({ receive: `<b>${toMec(s.bonus)} MEC</b> 系列加碼` }, () =>
      wallet.execute({ claim_series_bonus: { series_id: id } }),
    )
    toast(`已領取 ${toMec(s.bonus)} MEC！`, 'ok', tx)
    route()
  })
  on('close', async () => {
    const tx = await withNote({ receive: `<b>${toMec(s.pool)} MEC</b> 剩餘獎勵池退回你的錢包` }, () =>
      wallet.execute({ close_series: { series_id: id } }),
    )
    toast(`剩餘獎勵池 ${toMec(s.pool)} MEC 已退回`, 'ok', tx)
    route()
  })
}

/**
 * The ticket as the chain has it after a check-in was sent. The node's REST view can trail the
 * block by a moment, so ask a few times before concluding the check-in is not there (yet).
 */
async function confirmedTicket(eventId: number, address: string, stop: () => boolean): Promise<Ticket | null> {
  let ticket: Ticket | null = null
  for (let attempt = 0; attempt < 6; attempt++) {
    ticket = await getTicket(eventId, address).catch(() => null)
    if (ticket?.checked_in_at || stop()) break
    await new Promise((r) => setTimeout(r, 1500))
  }
  return ticket
}

/**
 * Public proof of attendance: anyone with the link sees what the contract holds for this address
 * and event, read live. No wallet, no MEC and no login needed.
 */
async function viewProof(id: number, address: string) {
  shell('出席證明', '<p class="muted">載入中…</p>')
  const gen = routeGen
  const validAddress = /^[a-z0-9]{20,90}$/.test(address) && address.startsWith(`${NET.prefix}1`)
  const [e, ticket, records, badges] = await Promise.all([
    getEvent(id),
    // undefined = the node did not answer, which is not the same as "no ticket" (null).
    validAddress ? getTicket(id, address).catch(() => undefined) : Promise.resolve(null),
    validAddress ? checkInRecords(id, address) : Promise.resolve(null),
    // undefined again = query failed: a refunded attendee is only visible through the badge.
    validAddress ? getBadges(address).catch(() => undefined) : Promise.resolve([] as Badge[]),
  ])
  if (leftPage(gen)) return
  const liveNote = `<p class="muted small">每次開啟都即時讀取 ${esc(NET.name)} 上的合約。</p>`
  // A refund after a cancellation removes the ticket, but the attendance badge stays.
  const badge = badges?.find((b) => b.event_id === id)
  const checkedInAt = ticket?.checked_in_at ?? badge?.checked_in_at ?? null
  // No ticket and no badge list: cannot tell "never attended" from "attended, then refunded".
  const unknown = ticket === undefined || (ticket === null && badges === undefined)
  if (!checkedInAt) {
    shell(
      '出席證明',
      `<div class="center-box proof">
        <h2>${esc(e.title)}</h2>
        <p class="err">${validAddress ? (unknown ? '暫時查不到這個地址的出席紀錄，請稍後重新整理。' : ticket ? '這個地址有報名，尚未簽到。' : '這個地址在這場活動沒有出席紀錄。') : '連結裡的地址格式不正確。'}</p>
        ${validAddress ? `<p class="mono small">${esc(address)}</p>` : ''}
        ${liveNote}
        <div class="row wrap"><a class="btn ghost" href="#/event/${e.id}">活動頁</a><a class="btn ghost" href="#/">回首頁</a></div>
      </div>`,
    )
    return
  }
  const record = records?.get(address)
  // After a refund the ticket (and its reward_paid) is gone; the check-in event still has it.
  const paidReward = ticket?.reward_paid ?? record?.reward ?? '0'
  const how =
    records === null
      ? '—'
      : record?.method === 'staff'
        ? '工作人員代為簽到'
        : record?.method === 'linked'
          ? '現場直連門口後，自己用錢包簽到（嚴格模式）'
          : record
            ? '掃門口 QR，自己用錢包簽到'
            : '查不到簽到交易（節點索引可能還沒更新）'
  shell(
    '出席證明',
    `<div class="center-box proof">
      <div class="badge-big">${beacon(64)}</div>
      <p class="muted small">出席證明</p>
      <h2>${esc(e.title)}</h2>
      <dl class="facts">
        <div><dt>出席者</dt><dd class="mono" title="${esc(address)}">${short(address)}</dd></div>
        <div><dt>簽到時間</dt><dd>${fmtTime(checkedInAt)}</dd></div>
        <div><dt>簽到方式</dt><dd>${how}</dd></div>
        <div><dt>出席獎勵</dt><dd>${BigInt(paidReward) > 0n ? `<span class="reward">+${toMec(paidReward)} MEC</span>` : '—'}</dd></div>
        <div><dt>活動時間</dt><dd>${fmtTime(e.starts_at)}</dd></div>
        <div><dt>地點</dt><dd>${esc(e.venue) || '—'}</dd></div>
      </dl>
      <p class="small">${txLink(record?.hash, '在區塊瀏覽器查看這筆簽到交易')}</p>
      ${e.status === 'cancelled' ? `<p class="muted small">活動已取消${ticket === null ? '、票款已退回' : ''}，出席紀錄保留在出席徽章。</p>` : ''}
      ${isSeededEvent(e.id) ? SEEDED_NOTE : ''}
      ${liveNote}
      <div class="row wrap"><button id="copyProof" class="btn">複製這張證明的連結</button><a class="btn ghost" href="#/event/${e.id}">活動頁</a></div>
    </div>`,
  )
  document.getElementById('copyProof')!.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      toast('已複製連結')
    } catch {
      toast('無法自動複製，請從網址列複製這一頁的網址', 'err')
    }
  })
}

async function viewCheckin(params: URLSearchParams) {
  const eventId = Number(params.get('e'))
  const window_ = Number(params.get('w'))
  const sig = params.get('s') || ''
  const signWord = inMePass() ? '請在 ME Pass 確認簽名' : '請確認簽名'
  const step = (msg: string) => shell('簽到', `<div class="center-box"><div class="spinner"></div><p>${msg}</p></div>`)
  step(`檢查簽到碼…`)
  if (!eventId || !window_ || !sig) {
    shell('簽到', '<div class="center-box"><p class="err">簽到連結不完整，請重新掃描門口的 QR</p><a class="btn" href="#/scan">掃碼簽到</a> <a class="btn ghost" href="#/">回首頁</a></div>')
    return
  }
  try {
    const wallet = await getWallet()
    const gen = routeGen
    const [e, existing] = await Promise.all([getEvent(eventId), getTicket(eventId, wallet.address)])
    if (leftPage(gen)) return
    // A refresh (or back) onto this URL re-runs the view, which finds the ticket already
    // checked in above and shows "already checked in" without sending anything.
    const done = (t: Ticket | null, already: boolean, tx?: string) => {
      shell(
        already ? '已簽到' : '簽到成功',
        `<div class="center-box">
          <div class="badge-big">${beacon(64)}</div>
          <h2>${esc(e.title)}</h2>
          <p>${already ? `你已經在 ${fmtTime(t!.checked_in_at!)} 簽到過了，不用再簽一次。` : '簽到完成！出席紀錄已寫入 ME Network。'}</p>
          ${
            t && BigInt(t.reward_paid) > 0n
              ? already
                ? `<p class="muted">上次簽到時已領 ${toMec(t.reward_paid)} MEC 出席獎勵，不會重複發放。</p>`
                : `<p class="reward big">+${toMec(t.reward_paid)} MEC</p>`
              : ''
          }
          <p id="proof" class="small">${txLink(tx, '在區塊瀏覽器查看這筆簽到')}</p>
          <div class="row wrap"><a class="btn" href="#/proof/${eventId}/${wallet.address}">出示出席證明</a><a class="btn ghost" href="#/me">我的出席徽章</a><a class="btn ghost" href="#/event/${eventId}">回活動頁</a></div>
        </div>`,
      )
      // Checked in earlier (no hash in hand): look the transaction up in the node's tx index.
      if (!tx) {
        void checkInRecords(eventId, wallet.address).then((records) => {
          const el = document.getElementById('proof')
          const record = records?.get(wallet.address)
          if (el && record && !leftPage(gen)) el.innerHTML = txLink(record.hash, '在區塊瀏覽器查看這筆簽到')
        })
      }
    }
    // Already checked in: nothing to send, whatever code is in the URL.
    if (existing?.checked_in_at) return done(existing, true)
    // A check-in from this exact link was already sent (refresh, back): wait for it, never send it twice.
    const pendingKey = `beaconpass.pending.${eventId}.${window_}`
    const store = {
      get: () => {
        try {
          return sessionStorage.getItem(pendingKey)
        } catch {
          return null
        }
      },
      set: (v: string) => {
        try {
          sessionStorage.setItem(pendingKey, v)
        } catch {
          /* storage blocked: the recheck button still never resends */
        }
      },
      clear: () => {
        try {
          sessionStorage.removeItem(pendingKey)
        } catch {
          /* ignore */
        }
      },
    }
    const waiting = (tx: string) => {
      shell(
        '等待確認',
        `<div class="center-box">
          <h2>${esc(e.title)}</h2>
          <p>簽到已送出，正在等待鏈上確認。</p>
          <p class="small">${txLink(tx, '在區塊瀏覽器查看這筆交易')}</p>
          <div class="row wrap"><button id="recheck" class="btn">重新檢查</button><a class="btn ghost" href="#/scan">重新掃描</a><a class="btn ghost" href="#/event/${eventId}">回活動頁</a></div>
          <p class="muted small">一直沒有確認的話，這筆交易可能失敗了（例如在確認視窗停太久、簽到碼過期），請重新掃描門口最新的 QR。</p>
        </div>`,
      )
      // Only read the chain again: re-running the view would send the same check-in a second time
      // while the first one may still be waiting for a block.
      const recheck = document.getElementById('recheck') as HTMLButtonElement
      recheck.addEventListener('click', () =>
        withBusy(recheck, async () => {
          const t = await getTicket(eventId, wallet.address).catch(() => null)
          if (leftPage(gen)) return
          if (t?.checked_in_at) {
            store.clear()
            return done(t, false, tx || undefined)
          }
          // With a hash, the node can say whether the transaction landed and failed.
          if (/^[0-9A-Fa-f]{64}$/.test(tx)) {
            const r = await fetch(`${NET.rpc}/tx?hash=0x${tx}`, { signal: AbortSignal.timeout(10_000) })
              .then((x) => x.json())
              .catch(() => null)
            const res = r?.result?.tx_result
            if (res && Number(res.code) !== 0) {
              store.clear()
              throw new Error(String(res.log || 'check-in failed'))
            }
          }
          toast('還沒在鏈上看到這筆簽到，請稍後再按一次', 'err')
        }),
      )
    }
    const sent = store.get()
    if (sent !== null) return waiting(sent)
    // Chain time, not this phone's clock: a fast clock must not close the door early.
    const chainNow = await chainTimeSeconds()
    if (leftPage(gen)) return
    if (e.status !== 'open' || chainNow > e.ends_at) throw new Error('ticket sales are closed')
    if (e.require_link) throw new Error('this event requires an on-site link')
    // Check the code before any fee is spent (walk-in registration would otherwise be wasted).
    const nowWindow = currentWindow(chainNow)
    if (window_ < nowWindow - 2 || window_ > nowWindow + 1) throw new Error('check-in code expired')
    if (!verifyWindowCode(e.checkin_pubkey, eventId, window_, sig)) throw new Error('invalid check-in signature')
    let ticket = existing
    if (leftPage(gen)) return
    if (!ticket) {
      // Walk-in: register + check in in one go. A paid event charges the ticket price here; the
      // signing screen shows the amount before anything is paid.
      const price = BigInt(e.ticket_price)
      step(
        `你還沒報名，先幫你報名再簽到${price > 0n ? `（票價 <b>${toMec(e.ticket_price)} MEC</b>）` : ''}<br><b>第 1 步（共 2 步）：報名</b>・${signWord}${e.min_kyc_level ? `<br><span class="muted small">${PUBLIC_RECORD_NOTE}</span>` : ''}`,
      )
      await wallet.execute({ buy_ticket: { event_id: eventId } }, price > 0n ? [{ denom: NET.denom, amount: e.ticket_price }] : [])
      // ME Pass only reports that it signed: wait until the registration is on chain, or the
      // check-in right after it would be refused for having no ticket.
      let registered: Ticket | null = null
      for (let i = 0; i < 8 && !registered && !leftPage(gen); i++) {
        registered = await getTicket(eventId, wallet.address).catch(() => null)
        if (!registered) await new Promise((r) => setTimeout(r, 1500))
      }
      if (leftPage(gen)) return
      if (!registered) throw new Error('報名交易還沒出現在鏈上，請稍後重新掃描門口最新的 QR')
      step(`<b>第 2 步（共 2 步）：簽到</b>・${signWord}`)
    } else {
      step(`簽到中・${signWord}`)
    }
    if (leftPage(gen)) return
    // Mark the link as used before broadcasting: a refresh mid-broadcast must not send it again.
    store.set('')
    let tx: string
    try {
      tx = await withNote(rewardNote(e), () =>
        wallet.execute({ check_in: { event_id: eventId, window: window_, signature: fromB64url(sig) } }),
      )
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      if (!isTxStillPending(m)) {
        store.clear() // refused or rejected: nothing on the way, the link may be used again
        throw err
      }
      // Broadcast but not yet in a block (e.g. the test wallet timed out): wait, never resend.
      const hash = pendingTxHash(m) ?? ''
      store.set(hash)
      if (leftPage(gen)) return
      return waiting(hash)
    }
    store.set(typeof tx === 'string' ? tx : '')
    // "Success" is what the chain says, not what the wallet says: the test wallet waits for the
    // block, but ME Pass only reports that it signed. Read the ticket back before celebrating.
    ticket = await confirmedTicket(eventId, wallet.address, () => leftPage(gen))
    if (leftPage(gen)) return
    if (ticket?.checked_in_at) {
      store.clear()
      return done(ticket, false, tx)
    }
    waiting(typeof tx === 'string' ? tx : '')
  } catch (err) {
    // A link to a non-existent event would just show "not found" again: send them home instead.
    const missing = /state::Event;|event \S+ not found/.test(String((err as Error)?.message))
    shell('簽到失敗', `<div class="center-box"><p class="err">${esc(errMsg(err))}</p><div class="row wrap"><a class="btn" href="#/scan">重新掃描</a>${
      missing ? '<a class="btn ghost" href="#/">回首頁</a>' : `<a class="btn ghost" href="#/event/${eventId}">回活動頁</a>`
    }</div></div>`)
  }
}

function viewScan() {
  shell(
    '掃碼簽到',
    `<p class="muted">對準門口的簽到 QR，或活動海報上的 QR</p><div id="cam" class="cam"></div>
     <details><summary>相機無法使用？</summary><input id="paste" placeholder="貼上簽到連結"><button id="go" class="btn small">前往</button></details>`,
  )
  // A poster QR opens the event here, in this browser and with this wallet (a phone's own camera
  // app may open the link in another browser, which would start a new, empty test wallet).
  const posterEvent = (data: string) => /#\/event\/(\d+)\s*$/.exec(data)?.[1]
  const isOurs = (data: string) => !!parseOffer(data) || data.includes('#/checkin?') || !!posterEvent(data)
  const s = scanQr(document.getElementById('cam')!, {
    accept: isOurs,
    onReject: (data) =>
      toast(data.startsWith('bpattendee:') ? '這是參加者的票券 QR，請改掃門口的簽到 QR' : '這不是 BeaconPass 簽到碼，請對準門口的 QR', 'err'),
  })
  cleanup = s.stop
  const go = (data: string) => {
    const offer = parseOffer(data)
    if (offer) {
      pendingOffer = offer
      redirect('#/link')
      return
    }
    const ev = posterEvent(data)
    if (ev) {
      redirect(`#/event/${ev}`)
      return
    }
    const i = data.indexOf('#/checkin?')
    if (i < 0) return toast('這不是 BeaconPass 簽到碼', 'err')
    redirect(data.slice(i))
  }
  s.result.then(go).catch((e) => toast(errMsg(e), 'err'))
  document.getElementById('go')!.addEventListener('click', () => go((document.getElementById('paste') as HTMLInputElement).value))
}

let pendingOffer: ParsedOffer | null = null
const NO_PROVE = 'ME Pass 目前只提供交易簽名，無法證明地址；請主辦改用一般模式或工作人員簽到'

/** Strict-mode check-in on the phone: answer the door's link code, prove we're on site, sign. */
async function viewLink() {
  const offer = pendingOffer
  pendingOffer = null
  if (!offer) {
    redirect('#/scan')
    return
  }
  shell(
    '現場簽到',
    `<div class="center-box">
      <p id="step">準備連線…</p>
      <canvas id="ansQr"></canvas>
      <p class="muted small" id="hint"></p>
    </div>`,
  )
  const step = (t: string) => (document.getElementById('step')!.textContent = t)
  let pc: RTCPeerConnection | null = null
  const gen = routeGen
  cleanup = () => pc?.close()
  try {
    const [wallet, e, chainNow] = await Promise.all([getWallet(), getEvent(offer.e), chainTimeSeconds()])
    if (e.status !== 'open' || chainNow > e.ends_at) throw new Error('ticket sales are closed')
    const existing = await getTicket(e.id, wallet.address)
    if (existing?.checked_in_at) {
      shell('已簽到', `<div class="center-box"><div class="badge-big">${beacon(64)}</div><h2>${esc(e.title)}</h2><p>你已經在 ${fmtTime(existing.checked_in_at)} 簽到過了，不用再簽一次。</p><a class="btn" href="#/event/${e.id}">回活動頁</a></div>`)
      return
    }
    // Strict mode needs a wallet that can prove its address: say so before anything is paid.
    if (!wallet.prove) throw new Error(NO_PROVE)
    // Register before linking, so the door's short-lived code is not waiting on a second signature.
    if (!existing) {
      const price = BigInt(e.ticket_price)
      const priceNote = price > 0n ? `（票價 ${toMec(e.ticket_price)} MEC）` : ''
      step(e.min_kyc_level ? `報名中${priceNote}… ${PUBLIC_RECORD_NOTE}` : `報名中${priceNote}…`)
      await wallet.execute({ buy_ticket: { event_id: e.id } }, price > 0n ? [{ denom: NET.denom, amount: e.ticket_price }] : [])
      // Wait for the registration to be on chain: the door refuses an address without a ticket.
      let registered: Ticket | null = null
      for (let i = 0; i < 8 && !registered && !leftPage(gen); i++) {
        registered = await getTicket(e.id, wallet.address).catch(() => null)
        if (!registered) await new Promise((r) => setTimeout(r, 1500))
      }
      if (leftPage(gen)) return
      if (!registered) throw new Error('報名交易還沒出現在鏈上，請稍後重新掃描門口最新的 QR')
    }
    if (leftPage(gen)) return
    const a = await answerOffer(offer)
    if (leftPage(gen)) return a.pc.close()
    pc = a.pc
    const canvas = document.getElementById('ansQr') as HTMLCanvasElement
    await QRCode.toCanvas(canvas, a.payload, { width: Math.min(320, window.innerWidth - 48), margin: 2, errorCorrectionLevel: 'L' })
    step('把這個畫面朝向門口的鏡頭')
    const hint = document.getElementById('hint')!
    // Count down so a door that never reads the code is visible, not a silent 45 s wait.
    const deadline = Date.now() + 45_000
    const tick = setInterval(() => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
      hint.textContent = `等待門口讀取…（${left} 秒）手機要和門口連同一個 Wi-Fi；讀不到就把亮度調高、距離鏡頭 20–30 公分`
    }, 500)
    let ch: RTCDataChannel
    try {
      ch = await Promise.race([
        a.channel,
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('door never read the answer code')), 45_000)),
      ])
    } finally {
      clearInterval(tick)
    }
    autoPong(ch)
    await opened(ch, 15_000)
    canvas.remove()
    document.getElementById('hint')!.textContent = ''
    step('已連上門口，確認中…')
    // Listen before sending, so a fast door's reply can't arrive before anyone is listening.
    const asked = nextMessage(ch, (m) => (typeof m.challenge === 'string' || m.reject ? m : undefined), 15_000)
    send(ch, { hello: wallet.address })
    const challenge = await asked
    if (challenge.reject) throw new Error(challenge.reject)
    if (!wallet.prove) {
      send(ch, { fail: NO_PROVE })
      throw new Error(NO_PROVE)
    }
    const replied = nextMessage(ch, (m) => (m.code || m.reject ? m : undefined), 20_000)
    send(ch, { proof: await wallet.prove(helloText(e.id, challenge.challenge, wallet.address)) })
    const reply = await replied
    if (reply.reject) throw new Error(reply.reject)

    if (leftPage(gen)) return
    step('簽到中…')
    let tx = ''
    try {
      tx = await withNote(rewardNote(e), () =>
        wallet.execute({ check_in_linked: { event_id: e.id, window: reply.code.w, signature: reply.code.s } }),
      )
      send(ch, { done: tx })
    } catch (err) {
      send(ch, { fail: errMsg(err) })
      throw err
    }
    const ticket = await getTicket(e.id, wallet.address)
    shell(
      '簽到成功',
      `<div class="center-box">
        <div class="badge-big">${beacon(64)}</div>
        <h2>${esc(e.title)}</h2>
        <p>現場簽到完成（與門口直連 ${Number(reply.rtt).toFixed(0)} ms）。出席紀錄已寫入 ME Network。</p>
        ${ticket && BigInt(ticket.reward_paid) > 0n ? `<p class="reward big">+${toMec(ticket.reward_paid)} MEC</p>` : ''}
        <p class="small">${txLink(tx, '在區塊瀏覽器查看這筆簽到')}</p>
        <div class="row wrap"><a class="btn" href="#/proof/${e.id}/${wallet.address}">出示出席證明</a><a class="btn ghost" href="#/me">我的出席徽章</a></div>
      </div>`,
    )
  } catch (err) {
    shell('簽到失敗', `<div class="center-box"><p class="err">${esc(errMsg(err))}</p><a class="btn" href="#/scan">重新掃描</a></div>`)
  }
}

async function viewMe() {
  shell('我的', '<p class="muted">載入中…</p>')
  const gen = routeGen
  const wallet: Wallet = await getWallet()
  const [meid, bal, badges, events, clock] = await Promise.all([
    getMeId(wallet.address),
    getBalance(wallet.address),
    getBadges(wallet.address).catch(() => []),
    listEvents().catch(() => [] as BeaconEvent[]),
    chainClock(),
  ])
  const nowS = clock()
  const upcoming = events.filter((e) => e.status === 'open' && e.ends_at > nowS)
  const [tickets, refunds] = await Promise.all([
    Promise.all(upcoming.map((e) => getTicket(e.id, wallet.address).catch(() => null))),
    pendingRefunds(events, wallet.address).catch(() => []),
  ])
  if (leftPage(gen)) return
  const myTickets = upcoming.filter((_, i) => tickets[i] && !tickets[i]!.checked_in_at)
  // Ended / settled / cancelled ones stay listed so the organizer can still reach the dashboard.
  const hosting = events.filter((e) => e.organizer === wallet.address).sort((a, b) => b.id - a.id).slice(0, 12)
  const hostNote = (e: BeaconEvent) =>
    e.status === 'cancelled'
      ? '<span class="status ended">已取消</span>'
      : e.status === 'settled'
        ? '<span class="status done">已結算</span>'
        : nowS > e.ends_at
          ? '<span class="status full">已結束待結算</span>'
          : nowS >= e.starts_at
            ? '<span class="status live">進行中</span>'
            : '<span class="status open">即將開始</span>'
  const eventRow = (e: BeaconEvent, note: string) =>
    `<a class="rowlink" href="#/event/${e.id}"><span><b>${esc(e.title)}</b><small>${fmtTime(e.starts_at)}</small></span>${note}</a>`
  const mnemonic = wallet.kind === 'dev' ? exportDevMnemonic() : null
  shell(
    '我的',
    `
    ${
      refunds.length
        ? `<section class="box notice">
            <b>${icon('alert')}有 ${refunds.length} 場活動被主辦方取消，可領回 ${sumPaid(refunds)} MEC</b>
            <p class="muted small">票款一直由合約保管，取消後要由你按「領回」才會退到錢包。</p>
            ${refunds
              .map(
                ({ e, t }) => `<div class="row refund-row"><a href="#/event/${e.id}">${esc(e.title)} <span class="muted small">#${e.id}</span></a>
                  <button class="btn small" data-refund="${e.id}">領回 ${toMec(t.paid)} MEC</button></div>`,
              )
              .join('')}
          </section>`
        : ''
    }
    <section class="box">
      <p class="addr-row"><span class="mono" title="${esc(wallet.address)}">${esc(short(wallet.address))}</span><button id="copyMyAddr" class="btn ghost small" type="button">複製地址</button></p>
      <p>${meid.unknown ? '<span class="chip gray">ME ID 狀態查不到</span>' : meid.hasMeId ? `<span class="chip ok">ME ID 已綁定</span> <span class="muted">認證等級 ${meid.level ?? 0}</span>` : '<span class="chip gray">未綁定 ME ID</span>'}
         <span class="chip">${wallet.kind === 'mepass' ? 'ME Pass' : '測試錢包'}</span></p>
      <p class="big">${toMec(bal)} MEC</p>
    </section>
    <div class="row wrap"><a class="btn ghost small" href="#/series/new">＋ 建立系列活動（集點加碼）</a>${
      wallet.kind === 'dev' ? '<button id="switchW" class="btn ghost small">切換錢包</button>' : ''
    }${
      // Testnet only: opens the official faucet in a new tab (paste the address above there).
      NET.chainId !== 'me-chain'
        ? `<a class="btn ghost small" href="${FAUCET}" target="_blank" rel="noopener">開啟水龍頭領 MEC（僅測試專案保留）</a>`
        : ''
    }</div>
    ${myTickets.length ? `<h3>我的票・待簽到（${myTickets.length}）</h3><div class="rows">${myTickets.map((e) => eventRow(e, icon('ticket'))).join('')}</div>` : ''}
    ${hosting.length ? `<h3>我主辦的活動（${hosting.length}）</h3><div class="rows">${hosting.map((e) => eventRow(e, hostNote(e))).join('')}</div>` : ''}
    <h3>出席徽章（${badges.length}）</h3>
    <div class="badges">${
      badges.length
        ? badges.map((b) => `<a class="badge" href="#/proof/${b.event_id}/${wallet.address}">${beacon(22)}<b>${esc(b.title)}</b><small>${fmtTime(b.checked_in_at)}</small></a>`).join('')
        : '<p class="muted">還沒有出席紀錄</p>'
    }</div>
    ${
      mnemonic
        ? `<details class="box"><summary>測試錢包：匯出／匯入（僅限測試網）</summary>
             <p class="muted small">測試錢包存在這個瀏覽器、這個網址底下。換網址（例如電腦熱點 IP 變了）會變成新錢包；先在舊網址複製${secretName(mnemonic)}，到新網址貼上匯入，就能接回原本的錢包（ME ID、MEC、徽章都在）。</p>
             <p id="mnText" class="mono small">${HIDDEN_SECRET}</p>
             <div class="row wrap"><button id="showMn" class="btn ghost small">顯示${secretName(mnemonic)}</button><button id="copyMn" class="btn ghost small">複製${secretName(mnemonic)}</button></div>
             <textarea id="impMn" rows="3" autocomplete="off" spellcheck="false" placeholder="貼上助記詞（12／24 個英文單字）或私鑰（64 位十六進位）"></textarea>
             <button id="doImpMn" class="btn small">匯入並切換到這個錢包</button>
             <p class="muted small">只放測試網錢包。匯入前會先到 ME 主網檢查，主網上有紀錄的真錢包會被拒絕。測試 MEC 請到 <a href="https://www.mec.me/zh-TW/faucet" target="_blank" rel="noopener">官方水龍頭</a> 領取（選 Hub，填上方地址與 Email 驗證碼，每天 2 MEC）。</p></details>`
        : ''
    }
    <p class="muted small">網路：${esc(NET.name)}（${esc(NET.chainId)}）・合約 <span class="mono">${esc(short(CONTRACT))}</span>${inMePass() ? '' : '・非 ME Pass 環境'}・版本 <span class="mono">${esc(BUILD)}</span></p>`,
  )
  document.getElementById('copyMyAddr')!.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(wallet.address)
      toast('已複製錢包地址')
    } catch {
      window.prompt('請手動複製地址', wallet.address)
    }
  })
  document.querySelectorAll<HTMLButtonElement>('[data-refund]').forEach((b) =>
    b.addEventListener('click', () =>
      withBusy(b, async () => {
        const r = refunds.find((x) => x.e.id === Number(b.dataset.refund))
        const back = r?.t.paid ?? '0'
        const tx = await withNote({ title: '領回票款（活動已取消）', receive: `<b>${toMec(back)} MEC</b> 票款退回你的錢包` }, () =>
          wallet.execute({ refund_ticket: { event_id: Number(b.dataset.refund) } }),
        )
        toast(`已領回 ${toMec(back)} MEC 票款`, 'ok', tx)
        route()
      }),
    ),
  )
  if (!mnemonic) return
  document.getElementById('switchW')?.addEventListener('click', () => switchWalletFlow(wallet.address).catch(toastErr))
  const name = secretName(mnemonic)
  const mnText = document.getElementById('mnText')!
  const showBtn = document.getElementById('showMn') as HTMLButtonElement
  let hideTimer = 0
  const hide = () => {
    clearTimeout(hideTimer)
    mnText.textContent = HIDDEN_SECRET
    showBtn.textContent = `顯示${name}`
  }
  const reveal = () => {
    mnText.textContent = mnemonic
    showBtn.textContent = `隱藏${name}`
    clearTimeout(hideTimer)
    hideTimer = window.setTimeout(hide, 30_000)
  }
  cleanup = () => clearTimeout(hideTimer)
  showBtn.addEventListener('click', async () => {
    if (mnText.textContent === mnemonic) return hide()
    if (await confirmReveal(name, '顯示')) reveal()
  })
  document.getElementById('copyMn')!.addEventListener('click', async () => {
    if (!(await confirmReveal(name, '複製'))) return
    try {
      await navigator.clipboard.writeText(mnemonic)
      toast(`已複製${name}`)
    } catch {
      reveal()
      toast('無法自動複製，請長按上方文字手動複製', 'err')
    }
  })
  const impBtn = document.getElementById('doImpMn') as HTMLButtonElement
  impBtn.addEventListener('click', () => {
    const text = (document.getElementById('impMn') as HTMLTextAreaElement).value
    importWalletFlow(text, wallet.address, impBtn).catch((e) => toast(errMsg(e), 'err'))
  })
}

// ---------- router ----------
// Incremented on every navigation; async flows capture it and stop before sending a
// transaction or a door code if the user has already left the page.
let routeGen = 0
const leftPage = (gen: number) => gen !== routeGen

/** Re-renders the current page in place (no "載入中" flash), e.g. when an event starts or ends. */
let quietNext = false
function refresh() {
  quietNext = true
  route()
}

async function route() {
  const gen = ++routeGen
  trackDepth()
  cleanup?.()
  cleanup = null
  const soft = quietNext
  quietNext = false
  const [path, query = ''] = location.hash.replace(/^#/, '').split('?')
  const parts = path.split('/').filter(Boolean)
  // Ids must be plain numbers; anything else ("abc", "-1") is a not-found, not a raw chain error.
  const num = (kind: 'event' | 'series') => {
    if (!/^\d{1,15}$/.test(parts[1] ?? '')) throw new Error(`${kind} ${parts[1] || '?'} not found`)
    return Number(parts[1])
  }
  try {
    if (parts[0] === 'event') await viewEvent(num('event'), soft)
    else if (parts[0] === 'create') viewCreate()
    else if (parts[0] === 'series' && parts[1] === 'new') viewCreateSeries()
    else if (parts[0] === 'series') await viewSeries(num('series'))
    else if (parts[0] === 'dash') await viewDashboard(num('event'))
    else if (parts[0] === 'proof') await viewProof(num('event'), parts[2] ?? '')
    else if (parts[0] === 'door') await viewDoor(num('event'))
    else if (parts[0] === 'checkin') await viewCheckin(new URLSearchParams(query))
    else if (parts[0] === 'scan') viewScan()
    else if (parts[0] === 'link') await viewLink()
    else if (parts[0] === 'me') await viewMe()
    else await viewHome()
  } catch (e) {
    // A page the user already left must not paint its error over the page they are on now.
    if (leftPage(gen)) return
    // Retrying only helps when the node did not answer; "this event does not exist" stays true.
    const unreachable = e instanceof Error && e.message === NODE_UNREACHABLE
    shell(
      '發生錯誤',
      `<div class="center-box"><p class="err">${esc(errMsg(e))}</p><div class="row wrap">${
        unreachable ? '<button id="retry" class="btn">重試</button><a class="btn ghost" href="#/">回首頁</a>' : '<a class="btn" href="#/">回首頁</a>'
      }</div></div>`,
    )
    document.getElementById('retry')?.addEventListener('click', () => void route())
  }
}

// Browser form hints follow the browser's language (often English): say "required" in Chinese.
document.addEventListener(
  'invalid',
  (ev) => {
    const el = ev.target as HTMLInputElement
    if (el.validity?.valueMissing) el.setCustomValidity('請填寫這個欄位')
  },
  true,
)
document.addEventListener('input', (ev) => (ev.target as HTMLInputElement).setCustomValidity?.(''), true)

window.addEventListener('hashchange', route)
route()
