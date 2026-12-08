// vega-embed 7 sólo publica `exports` (ESM); con moduleResolution «node» TypeScript no ve sus tipos: lo mínimo que usa el tablero.
declare module 'vega-embed' {
  interface Result { view: { finalize: () => void; resize: () => { runAsync: () => Promise<unknown> } }; finalize: () => void }
  export default function embed(el: HTMLElement, spec: object, options?: object): Promise<Result>;
}
