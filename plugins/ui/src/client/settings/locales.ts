import { mascotLocales } from '../mascot/locales.ts'
import { migrationText } from './migration/locales.ts'

/** Each registered page owns its dictionary lifetime, including independent previews. */
export type SettingsLocale = `olumi.settings.${string}`

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    [namespace: SettingsLocale]: keyof typeof en
  }
}

const en = {
  ...mascotLocales.en, ...migrationText.en,
  homeLayout: 'Home layout', classic: 'Classic', workbench: 'Workbench',
  title: 'Interface and interaction', appearance: 'Appearance', desktop: 'Desktop',
  themeEnabled: 'Theme enhancements', themeEnabledHint: 'Use the olumi theme without changing other preferences.',
  fonts: 'Fonts', hostFont: 'Default',
  cancel: 'Cancel', save: 'Save', noFonts: 'No matching fonts. Try another name.',
  manual: 'Enter a font name manually', manualHint: 'Type a local font name in the search box above, then select it.',
  invalidFont: 'Enter a family name of up to {limit} characters, not a path or URL.',
  loadFonts: 'Load local fonts', loadingFonts: 'Loading fonts…', loaded: 'Local fonts are now searchable.',
  denied: 'No local fonts were available. Try again or enter a name manually.',
  bodyFont: 'Body font', bodyFontHint: 'Conversation text only.', bodyFontSample: 'A quiet moment to read.',
  uiFont: 'Interface font', uiFontHint: 'Labels and controls, not code.', uiFontSample: 'New session',
  codeFont: 'Code font', codeFontHint: 'Uses the default monospace font if unavailable.', codeFontSample: 'const count = 42;',
  character: 'Character and motion', mascot: 'Character', mascotHint: 'Choose a character or hide it.',
  motion: 'Motion', motionHint: 'Follow the system, turn off motion or always play animations.', full: 'Always play',
  off: 'Off', system: 'Follow system', claudegirl: 'Young lady', knitgirl: 'Warm tea girl',
  home: 'Home', homeStats: 'Home statistics', homeStatsHint: 'Turning this off also stops usage requests.',
  dockBadge: 'Dock badge', dockBadgeHint: 'Show the unread session count on the app icon.',
  reset: 'Reset', resetField: 'Reset {field}', saving: 'Saving…', retry: 'Retry',
  failed: 'Could not save', retryHint: 'Check that settings are writable, then try again.',
}

const zh: typeof en = {
  ...mascotLocales.zh, ...migrationText.zh,
  homeLayout: '首页布局', classic: '经典', workbench: '工作台',
  title: '界面与交互', appearance: '外观', desktop: '桌面',
  themeEnabled: '主题增强', themeEnabledHint: '使用 olumi 主题，不影响其他偏好。',
  fonts: '字体', hostFont: '默认字体',
  cancel: '取消', save: '保存', noFonts: '没有匹配的字体，请换个名称搜索。',
  manual: '手动输入字体名称', manualHint: '在上方搜索框中输入本机字体名称，再选择该名称。',
  invalidFont: '请输入不超过 {limit} 个字符的字体名称，不要输入路径或网址。',
  loadFonts: '加载本机字体', loadingFonts: '正在加载字体…', loaded: '现在可以搜索本机字体。',
  denied: '未能读取本机字体。请重试，或手动输入名称。',
  bodyFont: '正文字体', bodyFontHint: '只用于对话正文。', bodyFontSample: '留一点时间，安静地阅读。',
  uiFont: '界面字体', uiFontHint: '用于标签和控件，不影响代码。', uiFontSample: '新会话',
  codeFont: '代码字体', codeFontHint: '缺失时使用默认等宽字体。', codeFontSample: 'const count = 42;',
  character: '角色与动效', mascot: '角色', mascotHint: '选择角色，或关闭显示。',
  motion: '动态效果', motionHint: '跟随系统偏好、关闭动效或始终播放。', full: '始终播放',
  off: '关闭', system: '跟随系统', claudegirl: '大小姐', knitgirl: '暖茶少女',
  home: '首页', homeStats: '首页统计', homeStatsHint: '关闭后隐藏统计面板，并停止请求用量数据。',
  dockBadge: 'Dock 角标', dockBadgeHint: '在应用图标上显示未读会话数。',
  reset: '重置', resetField: '重置{field}', saving: '正在保存…', retry: '重试',
  failed: '保存失败', retryHint: '请确认设置可写后重试。',
}

/** Baseline dictionaries for the settings section. */
export const dictionaries = { en, zh }
