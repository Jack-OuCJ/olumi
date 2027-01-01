// Run from either the assembled workspace or the UI package directory.
export default {
  root: import.meta.dirname,
  // The production bundle generates these modules. Tests supply their own exports with vi.mock.
  plugins: [{
    name: 'settings-test-modules',
    resolveId(id) {
      if (id === 'virtual:dsh-claude-style/settings-controls' || id === 'virtual:dsh-claude-style/generated') return id
    },
  }],
  test: { include: ['tests/**/*.spec.ts'] },
}
