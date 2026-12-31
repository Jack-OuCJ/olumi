/** Action labels are independent of the file names displayed by neither picker. */
import type { Action } from './timing.ts'

const en = {
  previewActions: 'Preview actions', previewHint: 'Try either character without changing your selection.',
  previewOpen: 'Preview actions', previewClose: 'Close preview', previewCharacter: 'Preview character', previewAction: 'Action',
  previewLoading: 'Loading preview…', previewStill: 'Still image', previewUnavailable: 'Action unavailable. Try another action.',
  'action.idle': 'Idle', 'action.thinking': 'Think', 'action.happy': 'Celebrate', 'action.sleeping': 'Sleep',
  'action.error': 'Error', 'action.typing': 'Type', 'action.music': 'Listen to music', 'action.conducting': 'Conduct',
  'action.building': 'Build', 'action.compacting': 'Compact', 'action.notification': 'Notify', 'action.waking': 'Wake up',
  'action.poke-left': 'Poke left', 'action.poke-right': 'Poke right', 'action.tickle': 'Tickle',
  'action.drag-lift': 'Lift', 'action.drag': 'Drag', 'action.drag-land': 'Land',
  'action.idle-tea': 'Drink tea', 'action.idle-fan': 'Fan', 'action.idle-hair': 'Tuck hair', 'action.idle-yawn': 'Yawn',
  'action.idle-monocle': 'Monocle', 'action.idle-curtsy': 'Curtsy', 'action.idle-macaron': 'Eat a macaron',
  'action.idle-butterfly': 'Butterfly',
} satisfies Record<`action.${Action}` | `preview${string}`, string>

const zh: typeof en = {
  previewActions: '动作预览', previewHint: '可以试看两个角色，不会改变当前选择。',
  previewOpen: '预览动作', previewClose: '关闭预览', previewCharacter: '预览角色', previewAction: '动作',
  previewLoading: '正在加载预览…', previewStill: '静止画面', previewUnavailable: '此动作暂不可用，请试试其他动作。',
  'action.idle': '待机', 'action.thinking': '思考', 'action.happy': '开心', 'action.sleeping': '睡觉',
  'action.error': '出错', 'action.typing': '打字', 'action.music': '听音乐', 'action.conducting': '指挥',
  'action.building': '搭建', 'action.compacting': '压缩', 'action.notification': '提醒', 'action.waking': '醒来',
  'action.poke-left': '戳左脸', 'action.poke-right': '戳右脸', 'action.tickle': '挠痒',
  'action.drag-lift': '提起', 'action.drag': '拖动', 'action.drag-land': '落地',
  'action.idle-tea': '喝茶', 'action.idle-fan': '摇扇', 'action.idle-hair': '理发丝', 'action.idle-yawn': '打哈欠',
  'action.idle-monocle': '单片眼镜', 'action.idle-curtsy': '行礼', 'action.idle-macaron': '吃马卡龙',
  'action.idle-butterfly': '蝴蝶',
}

/** Settings and isolated previews register these keys with their own namespace. */
export const mascotLocales = { en, zh }
