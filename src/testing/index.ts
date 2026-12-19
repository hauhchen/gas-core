/**
 * @layer testing
 * @responsibility 測試夾具子套件入口（gas-core/testing），匯出記憶體版 GAS V8 Runtime Mock 與故障注入型別
 * @sideEffects 無（純 re-export，僅供本機／CI 測試環境使用）
 * @invariants 僅做純 re-export；嚴禁被 types/、base/、core/ 執行期層引用
 */

export * from './gas-mock';
