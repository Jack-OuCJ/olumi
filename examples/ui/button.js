window.__ModuleLoader__.load({
  id: '@olumi/ui-playground',
  factory(require) {
    const { createElement: h, useState } = require('react')
    const { Button } = require('@deepseek-ai/dsh-client-olumi-ui/client')
    const locale = 'olumi.playground'
    function ButtonOnly({ t }) {
      const [count, setCount] = useState(0)
      return h(Button, { variant: 'primary', onClick: () => setCount(n => n + 1) }, t('clicks', { count }))
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(locale, {
          zh: { clicks: '点击次数：{count}' }, en: { clicks: 'Clicks: {count}' },
        }))
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'olumi-playground', label: 'UI Playground', locale, order: 1000,
        }, ButtonOnly))
      },
    }
  },
})
