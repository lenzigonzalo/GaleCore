---
name: tablero
version: 1.2.0
display_name: Tablero vivo
description: >
  Arma o cambia un tablero vivo del proyecto con `board apply`: una receta de piezas (qué dato de GaleCore, qué
  forma, cada cuánto) que el monitor dibuja al lado del chat y refresca solo, sin gastar modelo al mirarlo. Sólo
  lectura. Una consulta puntual sigue en el chat con una tabla.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cuándo se usa
«Armame un tablero de QQQ», «sacá el VIX», «sumá AMD», «hacelo tabla». El trader pide algo para mirar o cambiar algo
que ya mira. Una consulta puntual (un precio, un dato) se contesta en el chat.

## Rápido y barato: un pedido = un `board apply`
Cada comando es un paso del modelo y cuesta. Todo el pedido va en **un** `board apply` con todas las operaciones.
No explores antes: no `galecore list`, no `sources query`, no `board show` (salvo que no sepas los ids de las piezas:
entonces un `board list`, que ya los trae). Si algo falla, la misma respuesta dice qué corregir: un segundo `apply`
sólo con lo que falló. Nunca escribir el `.board.json` ni HTML a mano.

```
board apply <nombre> [--title "<título>" --about <SYM>] --ops '[
  {"op":"add","piece":{…}}, {"op":"set","id":"<id>","piece":{…}},
  {"op":"remove","id":"<id>"}, {"op":"move","id":"<id>","to":0},
  {"op":"add_library","key":"<clave>","symbol":"SPY"}, {"op":"layout","items":[{"id":"<id>","x":0,"y":0,"w":12,"h":4}]}]'
```
- Si el tablero no existe, `apply` lo crea (pasá `--title` y `--about`). Si ya hay uno del tema, se cambia ese.
- Lo que GaleCore no tiene: probalo igual con `add`; si no existe vuelve en `failed` con `unknown_capability` y
  **ya quedó anotado como faltante**. Decilo en la respuesta; no hace falta `gap add` ni buscarlo.

## Biblioteca y posición
- Si la pieza existe en la biblioteca (velas, muros de gamma, top strikes, VIX…), usá `add_library` en vez de `add`:
  el harness arma y valida la pieza, así que gasta menos tokens. `board library` la muestra (claves y qué lleva cada una).
- Posición: el tablero es una grilla de 12 columnas; cada pieza lleva `layout {x, y, w, h}` (`w` 3–12, `h` 2–8, desde
  `x` 0 y `y` 0). «Poné el precio arriba a todo el ancho» → `{"op":"layout","items":[{"id":"precio","x":0,"y":0,"w":12,"h":4}]}`.
  Sólo mueve piezas, sin llamar a GaleCore. Respetá los mínimos (velas 6×3, tabla 4×4, línea 3×3, números 3×2 o más
  según sus campos); si no, vuelve en `failed` con el mínimo. Sin `layout` el monitor ubica la pieza al final.

## Piezas
`{"id", "title", "shape", "capability", "params", "fields"?, "rows"?, "sort"?, "limit"?, "series"?, "refresh"?}`
- `shape`: `number` (1 campo), `numbers` (1–6), `table`, `list`, `line` (`series: {x, y}`), `candles`, `gex_profile`.
  `table`/`list`/`line`/`gex_profile` llevan `rows` (ruta a la lista).
- `fields`: `[{path, label, unit?, format?}]`; `unit`: `usd|musd|busd|pct|pts`; `format`: `price|compact|pct|int|date`.
- `refresh`: no lo pongas (el harness elige: cotización en vivo, cálculos cada 5 min, series al cierre).
- Fechas relativas para que no envejezca: `"-90d"`.

## Datos más pedidos (rutas verificadas)
- Velas: `market_data.candles`, params `{"symbol":"SPY","interval":"1d","fromTime":"-90d"}`, shape `candles`.
- GEX: `compute.gex_analysis`, params `{"symbol":"SPY"}`. En `gex.global`: `callWall`, `putWall`, `gammaZeroLevel`
  (`format: price`), `spot`, `netGex` (`unit: busd`). Por strike: `rows: "gex.global.strikes"`, campos `strike`
  (`format: int`), `netGEX`, `callGEX`, `putGEX` (`unit: musd`, `format: compact`); para los más grandes
  `sort: {"by":"netGEX","abs":true,"desc":true}`, `limit: 5`.
- Índices diarios (VIX, VIX9D, SKEW…): `history.index_daily`, params `{"Index":"VIX","From":"-90d"}`,
  `rows: "data"`, `series: {"x":"date","y":"close"}`, shape `line`.
- Otro dato: usá el nombre de la capacidad del catálogo que ya tenés en el contexto; si la ruta no existe, el error
  trae las claves disponibles.

## Cómo responder
Una línea con qué cambió (y qué faltó, si algo) y el enlace `[<título>](files/<nombre>.board.json)`. No repetir los
datos del tablero en el chat.
