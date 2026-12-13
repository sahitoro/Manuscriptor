import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// main・preload の依存（node-pty など）は、electron-vite が既定で外に出す（build.externalizeDeps）。
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react()]
  }
})
