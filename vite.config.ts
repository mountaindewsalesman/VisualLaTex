import { defineConfig, type Plugin } from 'vitest/config'

/**
 * MathLive sets a display-style fraction's numerator 0.5em above the axis and a scriptscript \textstyle one 0.5em,
 * where TeX's \fontdimen8 and 9 of cmsy10 and cmsy5 (num1, num2) say 0.677em and 0.387em: its \dfrac and
 * \displaystyle\frac are 1.7pt lower than TeX's at 10pt, and so are the lines around them. This gives them TeX's.
 */
function texFractions(): Plugin {
  return {
    name: 'tex-fractions',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]mathlive[\\/][^\\/]*\.m?js(\?|$)/.test(id)) return null
      const out = code.replace(/num1:\s*\[\s*0?\.5,\s*0?\.732,\s*0?\.925\s*\]/, 'num1: [0.677, 0.732, 0.925]').replace(/num2:\s*\[\s*0?\.394,\s*0?\.384,\s*0?\.5\s*\]/, 'num2: [0.394, 0.384, 0.387]')
      return out === code ? null : { code: out, map: null }
    },
  }
}

export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 2000 },
  plugins: [texFractions()],
  // served as it is (not pre-bundled) so that the plugin above sees it
  optimizeDeps: { exclude: ['mathlive'] },
  // agents' git worktrees live under .claude/: their copies of the tests are not this checkout's
  test: { exclude: ['**/node_modules/**', '.claude/**'] },
})
