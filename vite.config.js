import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { handleAuthAction } from './server/handlers/auth.js'
import { handleYtAction } from './server/handlers/yt.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function loadEnvIntoProcess() {
  for (const filename of ['.env', '.env.local']) {
    const filePath = path.resolve(__dirname, filename)
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, override: true })
    }
  }
}

function aurexApiDevMiddleware() {
  return {
    name: 'aurex-api-dev-middleware',
    configureServer(server) {
      loadEnvIntoProcess()
      server.middlewares.use(async (req, res, next) => {
        const cleanPath = (req.url || '').split('?')[0]
        if (cleanPath.startsWith('/api/auth/')) {
          const action = cleanPath.slice('/api/auth/'.length).replace(/\/+$/, '')
          return handleAuthAction(action, req, res)
        }
        if (cleanPath.startsWith('/api/yt/')) {
          const action = cleanPath.slice('/api/yt/'.length).replace(/\/+$/, '')
          return handleYtAction(action, req, res)
        }
        return next()
      })
    }
  }
}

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
  plugins: [react(), aurexApiDevMiddleware(), copyReleaseApkOnVercel()],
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
