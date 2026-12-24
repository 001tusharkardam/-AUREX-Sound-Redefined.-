import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function copyReleaseApkOnVercel() {
  return {
    name: 'copy-release-apk-on-vercel',
    closeBundle() {
      if (process.env.VERCEL !== '1') return
      const srcApk = path.resolve(__dirname, 'releases', 'AUREX.apk')
      const destApk = path.resolve(__dirname, 'dist', 'AUREX.apk')
      if (fs.existsSync(srcApk)) {
        fs.copyFileSync(srcApk, destApk)
      }
    }
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), copyReleaseApkOnVercel()],
  server: {
    proxy: {
      '/api/saavn': {
        target: 'https://www.jiosaavn.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/saavn/, ''),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      }
    }
  }
})
