import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Node's environment (no @types/node in this app)
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env

// Velora and KyberSwap are called directly from the browser, so the built app is fully static.
export default defineConfig({
  // relative asset paths: the build works from any folder or sub-path (GitHub Pages, IPFS…)
  base: './',
  plugins: [react()],
  // D4: the local cache keeps only what this build wrote (GITHUB_SHA in Actions)
  define: { 'import.meta.env.VITE_BUILD_ID': JSON.stringify(env.GITHUB_SHA ?? 'dev') },
})
