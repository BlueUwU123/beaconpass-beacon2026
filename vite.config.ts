import { execSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import basicSsl from '@vitejs/plugin-basic-ssl'

const LAB_PORT = 5443

// Vite lists every adapter (VPN, Bluetooth, 169.254.x link-local...). Pick the one address a
// phone on the same Wi-Fi can reach, preferring the Wi-Fi adapter, and print it last.
function labAddress(): string | undefined {
  const all = Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
      .map((a) => ({ name, ip: a.address })),
  )
  // Windows "Wi-Fi"/"WLAN", Linux "wlan0"/"wlp2s0", macOS Wi-Fi is usually "en0".
  const wifi = all.find((a) => /wi-?fi|wlan|^wl|wireless|無線|^en0$/i.test(a.name))
  return (wifi ?? all.find((a) => !/vethernet|wsl|virtual|vmware|vpn|docker|hyper-v/i.test(a.name)) ?? all[0])?.ip
}

function printLabUrl(): Plugin {
  return {
    name: 'beaconpass-lab-url',
    configureServer(server) {
      // Replaces Vite's Local/Network list: only the address that works on both devices.
      server.printUrls = () => {
        const ip = labAddress()
        console.log(
          ip
            ? `  電腦和手機都打開這個網址：https://${ip}:${LAB_PORT}/\n  （兩台要連同一個網路；憑證警告請選「進階 → 繼續前往」）\n`
            : `  找不到區網位址，目前只能在這台電腦使用：https://localhost:${LAB_PORT}/\n  要用手機，請先連上 Wi-Fi 或手機熱點，再重新執行 npm run lab\n`,
        )
      }
    },
  }
}

// Stamped into the page ("我的" footer) so the online demo can be matched to a commit.
// "+" marks a build made with uncommitted changes. Falls back to "unknown" outside a git checkout.
function buildStamp(): string {
  try {
    const run = (cmd: string) => execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
    return run('git rev-parse --short HEAD') + (run('git status --porcelain') ? '+' : '')
  } catch {
    return 'unknown'
  }
}

// Mainnet REST (plain HTTP, no CORS) for the read-only "is this key already a real mainnet
// wallet?" check before importing a test wallet. Same node as NETWORKS.mainnet.rest.
const mainnetRest = {
  target: 'http://118.175.0.247:11317',
  changeOrigin: true,
  rewrite: (p: string) => p.replace(/^\/mainnet-rest/, ''),
}

// `npm run lab` serves over self-signed HTTPS on the LAN so a phone can open the camera
// (browsers only allow getUserMedia on HTTPS). Normal `npm run dev` stays on 127.0.0.1.
export default defineConfig(({ mode }) => ({
  root: 'app',
  base: './',
  envDir: '..',
  plugins: mode === 'lab' ? [basicSsl(), printLabUrl()] : [],
  define: { __BUILD__: JSON.stringify(buildStamp()) },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    // CosmJS (protobuf types) is one ~1.2 MB chunk, loaded lazily only when a wallet signs.
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'app/index.html'),
      },
    },
  },
  server: {
    ...(mode === 'lab' ? { host: '0.0.0.0', port: LAB_PORT, strictPort: true } : { host: '127.0.0.1' }),
    proxy: { '/mainnet-rest': mainnetRest },
  },
  preview: { proxy: { '/mainnet-rest': mainnetRest } },
}))
