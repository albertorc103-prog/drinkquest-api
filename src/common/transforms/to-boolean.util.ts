import { Transform } from 'class-transformer';

/**
 * Convierte booleanos de forma segura bajo `enableImplicitConversion: true`.
 * Lee el valor crudo de `obj[key]` porque la conversión implícita hace
 * `Boolean("false") === true` sobre `value` ya transformado.
 */
export function ToBoolean() {
  return Transform(({ obj, key, value }) => {
    const raw =
      obj != null && typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key)
        ? (obj as Record<string, unknown>)[key]
        : value;

    if (raw === undefined || raw === null || raw === '') return raw;
    if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
    if (raw === false || raw === 'false' || raw === 0 || raw === '0') return false;
    if (typeof raw === 'string') {
      const v = raw.trim().toLowerCase();
      if (v === 'true' || v === '1') return true;
      if (v === 'false' || v === '0') return false;
    }
    return raw;
  });
}
