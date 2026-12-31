import type { FeatureManifest } from '../../core/feature'

export default {
  id: 'brand',
  order: 15,
  contracts: [],
  ungated: '显示 olumi 标识并应用所选配色方案',
  stylesheets: [],
  cases: ['host-palette'],
  scenarios: ['remoteSettings'],
} satisfies FeatureManifest
