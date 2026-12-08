import { defineConfig, searchForWorkspaceRoot } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { developmentWatchIgnored } from './config/developmentWatch'

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  // Synthetic browser builds must not read personal development dotenv files.
  envDir: mode === 'e2e' ? false : undefined,
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: [searchForWorkspaceRoot(fileURLToPath(new URL('.', import.meta.url))),
      fileURLToPath(new URL('../backend/page_templates.json', import.meta.url))] },
    watch: {
      ignored: developmentWatchIgnored,
    },
    proxy: {
      '/api': { target: process.env.SYNAPSE_WEB_BACKEND ?? 'http://127.0.0.1:8000', changeOrigin: true },
    },
  },
  build: {
    sourcemap: true,
    outDir: mode === 'e2e' ? 'dist-e2e' : 'dist',
    rolldownOptions: mode === 'e2e' ? { input: {
      app: fileURLToPath(new URL('./index.html', import.meta.url)),
      localShowcase: fileURLToPath(new URL('./showcase.html', import.meta.url)),
      localWryRecovery: fileURLToPath(new URL('./e2e/fixtures/native-wry-local.html', import.meta.url)),
      nativeRecovery: fileURLToPath(new URL('./e2e/fixtures/native-recovery.html', import.meta.url)),
      nativeQuickCapture: fileURLToPath(new URL('./e2e/fixtures/native-quick-capture.html', import.meta.url)),
      nativeCaptureFiling: fileURLToPath(new URL('./e2e/fixtures/native-capture-filing.html', import.meta.url)),
      nativePageRestores: fileURLToPath(new URL('./e2e/fixtures/native-page-restores.html', import.meta.url)),
      nativeSignout: fileURLToPath(new URL('./e2e/fixtures/native-signout.html', import.meta.url)),
      nativeLock: fileURLToPath(new URL('./e2e/fixtures/native-lock.html', import.meta.url)),
      diagnosticPrivacy: fileURLToPath(new URL('./e2e/fixtures/diagnostic-privacy.html', import.meta.url)),
      nativeGraph: fileURLToPath(new URL('./e2e/fixtures/native-graph.html', import.meta.url)),
      relatedNotes: fileURLToPath(new URL('./e2e/fixtures/related-notes.html', import.meta.url)),
      pageTags: fileURLToPath(new URL('./e2e/fixtures/page-tags.html', import.meta.url)),
      appMode: fileURLToPath(new URL('./e2e/fixtures/app-mode.html', import.meta.url)),
      buttonAvailability: fileURLToPath(new URL('./e2e/fixtures/button-availability.html', import.meta.url)),
    } } : undefined,
  },
  plugins: [
    react(),
    tailwindcss(),
    // Only active in CI/prod when SENTRY_AUTH_TOKEN is set; no-op in local dev.
    ...(mode !== 'e2e' && process.env.SENTRY_AUTH_TOKEN ? [
      sentryVitePlugin({
        telemetry: false,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        sourcemaps: {
          assets: './dist/**',
          filesToDeleteAfterUpload: ['./dist/**/*.map'],
        },
      }),
    ] : []),
  ],
}))
