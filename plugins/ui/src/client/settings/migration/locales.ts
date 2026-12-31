const en = {
  migration: 'Claude Style preferences', migrationActive: 'Claude Style is running',
  migrationHint: 'Overlapping olumi features are paused. Review the settings before switching themes.',
  migrationPreview: 'Preview import', migrationConfirm: 'Import settings', migrationReading: 'Reading settings…',
  migrationReadError: 'Could not read theme settings', migrationReadHint: 'Check that Claude Style is running, then try again.',
  migrationImportError: 'Import failed', migrationChanged: 'Settings changed. Review the latest values before importing.',
  migrationKept: 'Keep olumi setting', migrationDefault: 'Use default', migrationImported: 'Import from Claude Style',
  migrationUnsupported: 'The previous character is unsupported and will be hidden.', migrationOn: 'On',
  migrationAdvanced: 'Advanced settings to import ({count})',
  migrationExcluded: 'Custom branding stays in Claude Style.',
  migrationNote: 'Importing does not disable Claude Style or change its settings.',
  migrationPending: 'Imported · Claude Style is still running',
  migrationDisable: 'Disable Claude Style on the Plugins page. Restart if prompted. Overlapping features stay paused until it stops.',
  migrationSaved: 'Preferences imported', migrationBack: 'Pause olumi',
  migrationBackHint: 'To switch back, pause overlapping features first, then enable Claude Style on the Plugins page.',
  migrationPaused: 'Overlapping features paused', migrationResume: 'Resume olumi',
  migrationUndo: 'Cancel rollback', migrationRestored: 'olumi features stay paused until Claude Style stops, even if you cancel the rollback.',
  migrationEnable: 'Enable Claude Style on the Plugins page. Restart if prompted. Your olumi settings are preserved.',
}

const zh: typeof en = {
  migration: 'Claude Style 偏好', migrationActive: 'Claude Style 正在运行',
  migrationHint: '内置同类功能已暂停。切换主题前，可先核对要导入的设置。',
  migrationPreview: '预览迁移', migrationConfirm: '确认迁移', migrationReading: '正在读取偏好…',
  migrationReadError: '无法读取主题偏好', migrationReadHint: '请确认 Claude Style 正在运行后重试。',
  migrationImportError: '迁移失败', migrationChanged: '偏好已更改，请重新预览后确认。',
  migrationKept: '保留 olumi 设置', migrationDefault: '使用默认值', migrationImported: '从 Claude Style 导入',
  migrationUnsupported: '原角色不受支持，将关闭显示。', migrationOn: '开启',
  migrationAdvanced: '将导入的高级设置（{count} 项）',
  migrationExcluded: '不导入自定义品牌，这些设置仍保留在 Claude Style 中。',
  migrationNote: '迁移不会停用 Claude Style，也不会改写原设置。',
  migrationPending: '已迁移，待停用 Claude Style',
  migrationDisable: '请在插件页停用 Claude Style。如提示待重启，请按提示重启。外置主题停止前，内置同类功能保持暂停。',
  migrationSaved: '偏好已迁移', migrationBack: '暂停内置展示',
  migrationBackHint: '如需回退，先暂停内置同类功能，再到插件页启用 Claude Style。',
  migrationPaused: '内置同类功能已暂停', migrationResume: '恢复内置展示',
  migrationUndo: '取消回退', migrationRestored: '即使取消回退，内置同类功能也会暂停，直到 Claude Style 停止。',
  migrationEnable: '请在插件页启用 Claude Style，按提示重启。已保存的 olumi 偏好不会改变。',
}

/** Shared by the production settings section and its isolated preview. */
export const migrationText = { en, zh }
