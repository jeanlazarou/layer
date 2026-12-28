import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { monacoPlugin } from './monacoPlugin'
import { playerPlugin } from './playerPlugin'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), playerPlugin(), monacoPlugin()],
  // Relative asset URLs: the built editor works from any sub-path
  // (GitHub Pages serves it at /<repo>/).
  base: './',
  server: {
    open: true,
    fs: {
      // The Examples dialog bundles ../../examples/*.layer, and the Help dialog
      // shows the blend-mode animations from ../../docs/images/blend.
      allow: ['.', '../../examples', '../../docs/images'],
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
})
