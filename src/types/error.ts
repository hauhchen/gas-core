/**
 * @layer types
 * @responsibility 定義全專案統一的結構化錯誤類別 GasAppError
 * @sideEffects 無
 * @invariants 實例必須攜帶標準錯誤碼（ERR_*）與可讀訊息，且繼承原生 Error 並保留原型鏈
 */

export class GasAppError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'GasAppError';
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, GasAppError.prototype);
  }
}

export function isGasAppError(err: unknown): err is GasAppError {
  return err instanceof GasAppError || (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'GasAppError' && typeof (err as { code?: unknown }).code === 'string');
}
