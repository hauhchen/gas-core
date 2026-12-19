/**
 * @layer admin-shell
 * @responsibility Tier 3 前端外殼層統一匯出（ApiClient Adapters、LayoutRegistry、Router、App 掛載器）
 * @sideEffects 無
 * @invariants 僅做純 re-export
 */

export * from './api/gas-adapter';
export * from './api/http-adapter';
export * from './api/mock-adapter';
export * from './app';
export * from './i18n';
export * from './layouts/layout-registry';
export * from './layouts/minimal-layout';
export * from './layouts/sidebar-layout';
export * from './layouts/topnav-layout';
export * from './router';
export * from './toast';
