import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    testTimeout: 15000,
  },
  server: {
    port: 3000,        // keep same port as before
    strictPort: true,  // fail if 3000 is taken (don't silently switch)
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        publicDashboard: resolve(__dirname, 'public-dashboard.html'),
      },
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (
            id.includes('/react/') ||
            id.includes('/react-dom/') ||
            id.includes('\\react\\') ||
            id.includes('\\react-dom\\')
          ) {
            return 'react-vendor'
          }
          if (id.includes('viem') || id.includes('/ox/') || id.includes('\\ox\\')) {
            return 'viem-vendor'
          }
          if (id.includes('wagmi') || id.includes('@wagmi') || id.includes('@tanstack')) {
            return 'wagmi-vendor'
          }
          if (id.includes('recharts') || id.includes('d3-') || id.includes('victory-vendor')) {
            return 'charts-vendor'
          }
          if (id.includes('framer-motion') || id.includes('motion-')) {
            return 'motion-vendor'
          }
          if (id.includes('jsqr') || id.includes('qrcode')) {
            return 'qr-vendor'
          }
          return undefined
        },
      },
    },
  },
})
