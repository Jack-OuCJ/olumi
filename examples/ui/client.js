window.__ModuleLoader__.load({
  id: '@olumi/ui-playground',
  factory(require) {
    const { createElement: h, useState, useSyncExternalStore } = require('react')
    const { SettingsLayout, Input, Button, ComposerDirectory, registerSettingsSection } = require('@deepseek-ai/dsh-client-olumi-ui/client')
    const locale = 'olumi.playground'
    const initial = { draft: '', count: 0, value: '' }

    function ExampleForm({ t, data, onChange, reset, fail }) {
      function submit(event) {
        event.preventDefault()
        if (data.draft.trim()) onChange({ ...data, count: data.count + 1, value: data.draft })
      }
      return h(SettingsLayout, { title: 'UI Playground' },
        h('form', { onSubmit: submit, style: { display: 'grid', gap: 'var(--olumi-gap-field)', minWidth: 0 } },
          h('label', { style: { display: 'grid', gap: 'var(--olumi-gap-inline)' } }, t('label'),
            h(Input, { required: true, value: data.draft,
              onChange: event => onChange({ ...data, draft: event.currentTarget.value }) })),
          h('div', { style: { display: 'flex', gap: 'var(--olumi-gap-inline)', flexWrap: 'wrap' } },
            h(Button, { type: 'submit', variant: 'primary', disabled: !data.draft.trim() }, t('submit')),
            h(Button, { type: 'button', onClick: reset }, t('reset'))),
          h('output', { style: { overflowWrap: 'anywhere' } }, data.count ? t('result', data) : '')),
        h('div', null, h('p', null, t('preview')),
          h(Button, { type: 'button', onClick: fail, 'aria-pressed': data.fail }, t('fail'))))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(locale, {
          zh: { label: '示例文本', submit: '提交', reset: '重置', result: '已提交 {count} 次：{value}',
            preview: '在「设置预览」中使用模拟数据。更改只保存在内存中。', fail: '下次保存失败' },
          en: { label: 'Sample text', submit: 'Submit', reset: 'Reset', result: 'Submission {count}: {value}',
            preview: 'Settings preview uses sample data. Changes stay in memory.', fail: 'Fail next save' },
        }))
        // Settings unmounts inactive sections. Keep the fixture only for this plugin instance.
        let snapshot = initial
        const defaults = { themeEnabled: true, dockBadge: true, homeStats: true, homeLayout: 'workbench',
          motion: 'system', presentationPaused: false,
          mascot: 'knitgirl', bodyFont: '', uiFont: '', codeFont: 'Maple Mono', migrationVersion: 0 }
        let values = defaults
        const listeners = new Set()
        function publish(next) {
          values = next
          for (const listener of listeners) listener()
        }
        function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) }
        function Directory({ items, selectedId, label }) {
          const resetKey = useSyncExternalStore(subscribe, () => values.resetKey ?? 0)
          const [choice, setChoice] = useState()
          const options = [...items, { workspaceId: 'demo', title: 'Demo', path: '/example/olumi' }]
          return h(ComposerDirectory, {
            items: options, label, selectedId: choice?.key === resetKey ? choice.id : selectedId,
            onPick: id => setChoice({ key: resetKey, id }),
          })
        }
        ctx.slots.inject('olumi.composer.directory', () => ctx.slots.register({ name: 'olumi.composer.directory' }, Directory))
        registerSettingsSection(ctx, {
          id: 'olumi-settings-example', label: '设置预览', order: 1001, dock: false, fonts: ['Maple Mono', 'Menlo', 'Monaco'],
          store: {
            getSnapshot: () => values,
            subscribe,
            async save(patch) {
              if (snapshot.fail) {
                snapshot = { ...snapshot, fail: false }
                throw Error('Simulated save failure')
              }
              publish({ ...values, ...patch })
            },
          },
        })
        function Playground({ t }) {
          const [data, setData] = useState(snapshot)
          function onChange(next) { snapshot = next; setData(next) }
          return h(ExampleForm, { t, data, onChange,
            fail() { onChange({ ...data, fail: !data.fail }) },
            reset() { onChange(initial); publish({ ...defaults, resetKey: (values.resetKey ?? 0) + 1 }) },
          })
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'olumi-playground', label: 'UI Playground', locale, order: 1000,
        }, Playground))
      },
    }
  },
})
