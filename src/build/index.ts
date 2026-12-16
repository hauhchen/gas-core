/**
 * @layer build
 * @responsibility gas-core/build Node 建置期工具公開 API 統一匯出
 * @sideEffects 無
 * @invariants 僅供本機開發與 CI 建置期使用，嚴禁被 types/base/core 執行期模組引用
 */

export { buildGasBundle } from './bundle';
export { DEFAULT_REQUIRED_GAS_ENTRIES, verifyGasBundle } from './verify-entry';
