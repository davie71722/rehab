import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/** 正式版只允許國土測繪底圖、地址搜尋與同步後端，其他外部連線一律禁止 */
const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      injectTo: 'head-prepend',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content:
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://wmts.nlsc.gov.tw; connect-src 'self' https://nominatim.openstreetmap.org https://script.google.com https://script.googleusercontent.com; object-src 'none'; base-uri 'none'; form-action 'none'",
      },
    },
  ],
};

export default defineConfig({
  base: './',
  plugins: [
    react(),
    csp,
    VitePWA({
      // 新版等下次開啟才生效，不在使用中自動重新載入
      registerType: 'prompt',
      includeAssets: ['icon.svg'],
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        // 看過的底圖留在裝置，現場斷網時仍可顯示
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === 'https://wmts.nlsc.gov.tw',
            handler: 'CacheFirst',
            options: {
              cacheName: 'nlsc-tiles',
              expiration: { maxEntries: 600, maxAgeSeconds: 30 * 24 * 60 * 60, purgeOnQuotaError: true },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
      manifest: {
        name: '竹縣 Rehab 指揮官小幫手',
        short_name: 'Rehab',
        lang: 'zh-Hant-TW',
        display: 'standalone',
        start_url: './',
        scope: './',
        background_color: '#F3F6F9',
        theme_color: '#1B2A4A',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
});
