import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
// VITE_APP_MODE=public: bản landing công khai, không cần PWA.
const IS_PUBLIC = process.env.VITE_APP_MODE === 'public'

// SỐ BẢN: mỗi lần dựng có 1 mã + nhãn giờ Việt Nam. Bản web mang sẵn mã của nó; /version.json luôn là mã mới nhất trên máy chủ
// → app so 2 mã để biết mình có đang chạy bản cũ không (xem src/services/appVersion.ts).
const BUILD_AT = new Date()
const vn = new Date(BUILD_AT.getTime() + 7 * 3600 * 1000)
const p2 = (n: number) => String(n).padStart(2, '0')
const APP_BUILD = {
  id: (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || String(BUILD_AT.getTime()),
  label: `${p2(vn.getUTCDate())}/${p2(vn.getUTCMonth() + 1)} ${p2(vn.getUTCHours())}:${p2(vn.getUTCMinutes())}`,
}
const versionFile = () => ({
  name: 'dqh-version-file',
  generateBundle(this: { emitFile: (f: { type: 'asset'; fileName: string; source: string }) => void }) { this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(APP_BUILD) }) },
})

export default defineConfig({
  define: { __APP_BUILD__: JSON.stringify(APP_BUILD) },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      }
    }
  },
  plugins: [
    react(),
    tailwindcss(),
    versionFile(),
    VitePWA({
      disable: IS_PUBLIC,
      // 'prompt' + đăng ký thủ công trong main.tsx: tự quyết lúc nào an toàn để tải lại.
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: 'DQH Quản Lý',
        short_name: 'DQH App',
        description: 'Quản lý công việc và dự án DQH',
        theme_color: '#ffffff',
        background_color: '#f8fafc',
        display: 'standalone',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        // Rarely-visited routes: skip background precaching on first load to cut
        // data usage. They still load normally (uncached) when a user opens them.
        globIgnores: [
          '**/assets/MarketingApp-*.js',
          '**/assets/PortfolioLanding-*.js',
          '**/assets/PrototypeBoard-*.js',
          '**/assets/BarChart-*.js',
          '**/assets/PieChart-*.js',
          '**/assets/xlsx-*.js',
          '**/assets/Construction-*.js',
          '**/assets/MyTasks-*.js',
          '**/assets/TrainingHub-*.js',
          '**/assets/Finance-*.js',
          '**/assets/Customers-*.js',
          '**/assets/InteriorQuote-*.js',
          '**/assets/QuoteGenerator-*.js',
          '**/assets/proxy-*.js',
        ],
        maximumFileSizeToCacheInBytes: 5000000,
        skipWaiting: false, // chờ main.tsx cho phép (khi app đang ẩn) mới kích hoạt bản mới
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // Không cho service worker trả trang app (index.html) khi mở trực tiếp các link
        // API (vd link PDF khái toán /api/khai-toan/...pdf gửi khách) hay công cụ Khái toán.
        navigateFallbackDenylist: [/^\/khai-toan\//, /^\/api\//, /^\/l\//]
      }
    })
  ],
})
