import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { execSync } from 'node:child_process'

let buildId = 'dev'
try {
  buildId = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim()
} catch {
  // Not a git checkout (e.g. source tarball); fall back to a static marker.
}

export default defineConfig({
  plugins: [react()],
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  base: '/J-Space/',
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
})
