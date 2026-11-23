import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

const server = process.env.OPENCONTINUE_SERVER_URL ?? "http://127.0.0.1:8787"

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/health": server,
      "/v1": server,
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
})
