/**
 * ME Pass mini-app JSBridge, following the "Unified JSBridge Integration Guide"
 * (mepassportal-open.mec.me/en-US/docs/article_2).
 *
 * H5 -> App:  JSON {"method", "params": {..., method, methodId}} via the native channel.
 * App -> H5:  window.MeConnect({ method, params }) ; matched by method + methodId.
 */

type Params = Record<string, any>

interface Pending {
  resolve: (v: any) => void
  reject: (e: Error) => void
  timer: number
}

const pending = new Map<string, Pending>()
let seq = 0

function nativeChannel(): ((payload: string) => unknown) | null {
  const w = window as any
  if (w.flutter_inappwebview?.callHandler) return (p) => w.flutter_inappwebview.callHandler('jsToApp', p)
  if (w.webkit?.messageHandlers?.jsToApp?.postMessage) return (p) => w.webkit.messageHandlers.jsToApp.postMessage(p)
  for (const name of ['jsToApp', 'JSBright', 'MyKotlinObject']) {
    if (w[name]?.postMessage) return (p) => w[name].postMessage(p)
  }
  return null
}

/** True when running inside the ME Pass app WebView. */
export function inMePass(): boolean {
  return nativeChannel() !== null
}

function handleMessage(raw: any) {
  const message = typeof raw === 'string' ? safeJson(raw) : raw
  if (!message?.method) return
  const params = typeof message.params === 'string' ? safeJson(message.params) : message.params || {}
  const key = `${message.method}|${params.methodId ?? ''}`
  // Prefer an exact methodId match, fall back to the oldest call of that method.
  // With a methodId only an exact match counts (a stale reply must never resolve a newer call);
  // without one, fall back to the oldest call of that method.
  const hit = params.methodId
    ? pending.has(key)
      ? key
      : undefined
    : [...pending.keys()].find((k) => k.startsWith(message.method + '|'))
  if (!hit) return
  const p = pending.get(hit)!
  pending.delete(hit)
  clearTimeout(p.timer)
  p.resolve(params)
}

function safeJson(s: string) {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

// Install the App -> H5 callback once.
;(window as any).MeConnect = handleMessage

export function invoke<T = any>(method: string, params: Params = {}, timeoutMs = 120_000): Promise<T> {
  const send = nativeChannel()
  if (!send) return Promise.reject(new Error('NOT_IN_ME_PASS'))
  const methodId = `${location.hash.split('?')[0] || '/'}${Date.now()}${seq++}`
  const body = { method, params: { ...params, method, methodId } }
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(`${method}|${methodId}`)
      reject(new Error(`${method} timed out`))
    }, timeoutMs)
    pending.set(`${method}|${methodId}`, { resolve, reject, timer })
    send(JSON.stringify(body))
  })
}

export interface MeUserInfo {
  result: boolean
  address: string
  token?: string
  way?: 'ANDROID' | 'IOS'
  langH5?: string
  nation?: string
  authNation?: string
  authStatus?: string
}

let userInfoCache: Promise<MeUserInfo> | null = null

/** Docs: do not call getUserInfo at high frequency, so it is cached for the session. */
export function getUserInfo(): Promise<MeUserInfo> {
  if (!userInfoCache) {
    userInfoCache = invoke<any>('getUserInfo', {}, 15_000).then((r) => ({ ...(r.data || {}), ...r }))
    userInfoCache.catch(() => (userInfoCache = null))
  }
  return userInfoCache
}

export interface AuthSignResult {
  authSignResult?: 'SUCCESS' | 'FAIL' | string
  txnData?: string
  result?: boolean
  code?: string | number
  message?: string
}

/** Contract call signed by the user inside ME Pass. Never auto-retried (docs requirement). */
export async function sendExecuteContract(
  contract: string,
  msg: Record<string, any>,
  funds: { denom: string; amount: string }[] = [],
): Promise<AuthSignResult> {
  const r = await invoke<any>('sendAuthSign', { type: 'MsgExecuteContract', contract, msg, funds })
  return { ...(r.data || {}), ...r }
}

/** ME Pass native share sheet. Param names beyond `url` are not documented, so failures fall back. */
export async function shareLink(url: string, title: string, content: string): Promise<boolean> {
  try {
    const r = await invoke<any>('shareLink', { url, title, content }, 15_000)
    return r?.result !== false
  } catch {
    return false
  }
}

export function openLink(url: string, type: 'h5' | 'external' = 'external') {
  return invoke('openLink', { type, url }).catch(() => window.open(url, '_blank'))
}

export function closeMiniApp() {
  return invoke('closeMiniApp', {}, 5_000).catch(() => undefined)
}
