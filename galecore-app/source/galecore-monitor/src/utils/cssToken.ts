/** Valor de un token de index.css para lo que no entiende `var(...)` (canvas de lightweight-charts; guía §9).
 *  Lee el valor resuelto en el elemento (hereda redefiniciones locales); sin valor, `fallback`. */
export function cssToken(el: Element, name: string, fallback = ''): string {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}
