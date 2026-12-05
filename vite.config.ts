import { defineConfig } from 'vitest/config'

export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 2000 },
  // agents' git worktrees live under .claude/: their copies of the tests are not this checkout's
  test: { exclude: ['**/node_modules/**', '.claude/**'] },
})
