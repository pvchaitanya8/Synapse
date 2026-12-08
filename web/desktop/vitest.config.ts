import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  // Synthetic unit fixtures supply their own values. Never load a developer's
  // personal .env files into a test process or the transformed browser modules.
  envDir: false,
  plugins: [react(), tailwindcss()],
  server: {
    fs: {
      allow: [fileURLToPath(new URL('.', import.meta.url)),
        fileURLToPath(new URL('../backend/tests/fixtures', import.meta.url))],
    },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
})
