import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath, URL } from 'node:url';

// GitHub Pages repository URL:
// Set VITE_BASE=/Project-Management/ for
// https://brandchilly.github.io/Project-Management/
//
// Custom domain (pm.brandchilly.com):
// Set VITE_BASE=/ when the custom domain is connected.
const base = process.env.VITE_BASE || '/';

// https://vitejs.dev/config/
export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'favicon-32x32.png', 'apple-touch-icon-180x180.png'],
      manifest: {
        name: 'BrandChilly PMS',
        short_name: 'BrandChilly',
        description: 'BrandChilly project management: tasks, clients and launches.',
        theme_color: '#0A0A0A',
        background_color: '#0A0A0A',
        display: 'standalone',
        orientation: 'portrait',
        start_url: base,
        scope: base,
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell only. Data always comes live from Supabase.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2,webp}'],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        // Opening the app asks the server for the page, so a release shows at once; the saved copy is only for
        // when the server can't be reached (saved-copy-first kept people on the old version after a release).
        directoryIndex: null,
        navigateFallback: null,
        // Alert pop-ups: push and click handlers (public/push-sw.js).
        importScripts: ['push-sw.js'],
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkOnly',
            options: {
              precacheFallback: { fallbackURL: 'index.html' },
              plugins: [
                {
                  // GitHub Pages lets browsers keep the page for 10 minutes: always ask.
                  requestWillFetch: async ({ request }) => new Request(request, { cache: 'no-cache' }),
                  fetchDidSucceed: async ({ response }) => {
                    if (response.status >= 400) throw new Error('page ' + response.status);
                    return response;
                  },
                },
              ],
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          supabase: ['@supabase/supabase-js'],
          query: ['@tanstack/react-query'],
        },
      },
    },
  },
});
