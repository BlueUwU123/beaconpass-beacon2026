/**
 * Shareable event poster (PNG) drawn on a canvas: title, time, venue, price/reward, QR to the event page.
 * Inside ME Pass it is handed to the native `downLoadPoster` bridge; elsewhere it downloads as a file.
 */
import QRCode from 'qrcode'
import { invoke, inMePass } from './bridge'

export interface PosterData {
  title: string
  when: string
  venue: string
  price: string
  reward?: string
  kyc?: boolean
  url: string
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxWidth) {
      lines.push(line)
      line = ch
      if (lines.length === maxLines) break
    } else line += ch
  }
  if (lines.length < maxLines && line) lines.push(line)
  if (lines.length === maxLines && lines.join('').length < text.length) {
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + '…'
  }
  return lines
}

export async function renderPoster(d: PosterData): Promise<string> {
  const W = 1080
  const H = 1800 // drawing height; cropped to the content at the end
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const ctx = c.getContext('2d')!
  const font = (size: number, weight = 700) =>
    `${weight} ${size}px system-ui, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif`

  // background
  ctx.fillStyle = '#0e1726' // the app's ink colour
  ctx.fillRect(0, 0, W, H)
  // beacon rays
  ctx.save()
  ctx.globalAlpha = 0.08
  ctx.fillStyle = '#f5a524'
  ctx.beginPath()
  ctx.moveTo(W - 120, 120)
  ctx.lineTo(W, 0)
  ctx.lineTo(W, 520)
  ctx.closePath()
  ctx.fill()
  ctx.restore()

  ctx.fillStyle = '#f5a524'
  ctx.font = font(40)
  ctx.fillText('◆ 燈塔通 BeaconPass', 80, 130)

  ctx.fillStyle = '#ffffff'
  ctx.font = font(84)
  let y = 280
  for (const l of wrap(ctx, d.title, W - 160, 3)) {
    ctx.fillText(l, 80, y)
    y += 104
  }

  ctx.font = font(44, 500)
  ctx.fillStyle = '#c9d6ea'
  y += 20
  for (const row of [`🕒 ${d.when}`, d.venue ? `📍 ${d.venue}` : '', `🎫 ${d.price}`].filter(Boolean)) {
    for (const l of wrap(ctx, row, W - 160, 2)) {
      ctx.fillText(l, 80, y)
      y += 64
    }
  }

  // tags
  y += 24
  let x = 80
  const tag = (text: string, bg: string, fg: string) => {
    ctx.font = font(36)
    const w = ctx.measureText(text).width + 48
    ctx.fillStyle = bg
    ctx.beginPath()
    ctx.roundRect(x, y - 44, w, 64, 32)
    ctx.fill()
    ctx.fillStyle = fg
    ctx.fillText(text, x + 24, y)
    x += w + 16
  }
  if (d.reward) tag(`出席領 ${d.reward}`, '#f5a524', '#241500')
  if (d.kyc) tag('ME ID 實名', '#1a7f4b', '#ffffff')
  if (d.reward || d.kyc) y += 40

  // QR, placed below the text block
  const qrSize = 420
  const qrX = (W - qrSize) / 2
  const qrY = Math.max(y + 60, 760)
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.roundRect(qrX - 24, qrY - 24, qrSize + 48, qrSize + 48, 28)
  ctx.fill()
  const qr = document.createElement('canvas')
  await QRCode.toCanvas(qr, d.url, { width: qrSize, margin: 0, errorCorrectionLevel: 'M' })
  ctx.drawImage(qr, qrX, qrY, qrSize, qrSize)

  ctx.textAlign = 'center'
  ctx.fillStyle = '#ffffff'
  ctx.font = font(40)
  const footY = qrY + qrSize + 110
  ctx.fillText('用 BeaconPass 掃碼報名', W / 2, footY)
  ctx.fillStyle = '#93a0b8'
  ctx.font = font(30, 500)
  ctx.fillText('報名・簽到・獎勵全程記錄在 ME Network', W / 2, footY + 54)

  const out = document.createElement('canvas')
  out.width = W
  out.height = Math.min(H, footY + 110)
  out.getContext('2d')!.drawImage(c, 0, 0)
  return out.toDataURL('image/png')
}

/** Save the poster: ME Pass native save (documented method downLoadPoster), else browser download. */
export async function savePoster(dataUrl: string, filename: string): Promise<'app' | 'file'> {
  if (inMePass()) {
    try {
      const r = await invoke<any>('downLoadPoster', { base64: dataUrl.split(',')[1], url: dataUrl }, 20_000)
      if (r?.result !== false) return 'app'
    } catch {
      /* fall back to a normal download */
    }
  }
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = filename
  a.click()
  return 'file'
}
