---
name: tablero
version: 1.4.1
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
Cada comando es un paso del modelo y cuesta (~30 mil tokens cada uno). Todo el pedido va en **un** `board apply` con
todas las operaciones. No explores antes: no `galecore list`, `galecore get`, `catalog map`, `--help`, `AGENTS.md`,
`sources query` ni `board show` (salvo que no sepas los ids de las piezas: entonces un `board list`). `apply` ya llama a
GaleCore con cada pieza: si una ruta o un parámetro no existe, la respuesta trae las claves que hay y se corrige con un
segundo `apply` sólo con lo que falló. No verifiques en el monitor ni abras el navegador: `apply` valida los datos (rutas, parámetros y
`rows`), no el dibujo; en `vega`, que cada `field` del spec exista en las filas lo cuidás vos. Nunca
escribir el `.board.json` ni HTML a mano. Los tableros que terminan en `-prueba` no se tocan.

El JSON va por stdin con `--ops -`, para no pelear con comillas (en PowerShell, con un here-string literal):
```
@'
[{"op":"add","piece":{…}}]
'@ | galecore-ai board apply <nombre> --title "<título>" --about SPY --ops -
```

```
Operaciones (la lista que va por stdin):
[
  {"op":"add","piece":{…}}, {"op":"set","id":"<id>","piece":{…}},
  {"op":"remove","id":"<id>"}, {"op":"move","id":"<id>","to":0},
  {"op":"add_library","key":"<clave>","symbol":"SPY"}, {"op":"layout","items":[{"id":"<id>","x":0,"y":0,"w":12,"h":4}]}]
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
- `shape`: `number` (1 campo), `numbers` (1–6), `table`, `list`, `line` (`series: {x, y}`), `candles`, `gex_profile`, `vega` (abajo).
  `table`/`list`/`line`/`gex_profile` llevan `rows` (ruta a la lista); `gex_profile` lleva exactamente 2 `fields`
  (strike y valor).
- `fields`: `[{path, label, unit?, format?}]`; `unit`: `usd|musd|busd|pct|pts|%|pb` (`%` y `pb`: un nivel, como una tasa);
  `format`: `price|compact|pct|int|date|change|spark` (`change`: con signo y color; `spark`: la ruta es una lista de
  `{value}`). Si la unidad o el rótulo vienen en la fila: `unit_from`/`label_from` (ruta). En `numbers`, `delta: {path,
  unit?}` pone el cambio debajo del número. Una `table` con grupos (cada uno con su subtítulo y sus filas): `rows` a la
  lista de grupos y `group: {rows, label}`. Macro global, Argentina y Métricas ya están en la biblioteca.
- `refresh`: no lo pongas (el harness elige: cotización en vivo, cálculos cada 5 min, series al cierre).
- Fechas relativas para que no envejezca: `"-90d"`.

## Gráfico libre: `vega`
Si lo pedido no es una forma fija (un cálculo sobre los datos, comparar series, varias líneas, barras, torta, ranking,
números grandes con variación, dispersión, mapa de calor), usá `shape: "vega"` con un gráfico de **Vega-Lite** en
`spec`, sin `data` de afuera:
- La fuente principal es la de la pieza (`capability`, `params`, `rows`): en el spec se llama `main` y es la que se usa
  si no ponés `data`.
- Otras fuentes de GaleCore (hasta 3, más la principal): `"sources":[{"name":"qqq","capability":…,"params":…,"rows":…}]`, y en el spec
  `{"data":{"name":"qqq"}}` (en un `layer` o con `lookup`). Cada fuente se valida con una llamada real.
- Los cálculos van en `transform` (no en GaleCore ni a mano): variación diaria/semanal/mensual con `window`
  (`{"op":"lag","param":5,"field":"close","as":"c5"}` + `calculate` `"datum.close/datum.c5-1"`), `filter`, `calculate`,
  `joinaggregate`, `fold` (varias columnas → series), `window` con `rank` para un top N, `sort`.
- Un gráfico por pieza (`mark` o `layer`, sin `hconcat`/`vconcat`): varias vistas son varias piezas en la grilla.
- Números grandes calculados (rendimiento, variación, brecha): pieza aparte, una columna por valor:
  `{"layer":[{"mark":{"type":"text","fontSize":30},"encoding":{"x":{"field":"serie","type":"nominal","axis":null},
  "text":{"field":"v","format":"+.2%"},"color":{"condition":{"test":"datum.v<0","value":"#ed6666"},"value":"#3ecf8e"}}},
  {"mark":{"type":"text","dy":26,"fontSize":12,"color":"#9a9a9a"},"encoding":{"x":{"field":"serie","type":"nominal","axis":null},"text":{"field":"serie"}}}]}`.
  Si el valor viene tal cual de GaleCore, mejor `numbers`.
- El monitor pone tamaño, colores del tema y números con coma decimal: no pongas `width`, `height`, `config` ni colores
  salvo verde/rojo para subas y bajas (`#3ecf8e` / `#ed6666`). Formatos: el monitor ya pone fechas dd/mm y hasta 2
  decimales; precios, tasas y variaciones llevan `format` con 2 decimales fijos (`",.2f"`, `"+.2f"`), sin `~` ni
  más decimales; cantidades enteras `",d"`; un número en un texto armado va con `format(datum.x, ',.2f')` (ya
  sale con coma decimal), nunca `toString` + `replace`; en un gráfico intradiario, `"axis":{"format":"%H:%M"}`. Títulos de ejes en castellano.
- Sin `url`, `href`, `image`, `usermeta` ni `datasets`: los datos son sólo de GaleCore.
- Las velas vienen en `rows: "data"` con `time` en milisegundos (`"type":"temporal"`), `open`, `high`, `low`, `close`.
- Opciones por strike (volatilidad implícita de calls y puts, gamma, interés abierto): `compute.gex_analysis`,
  `rows: "gex.byExpiry"` (cada vencimiento con `expiration`, `dte`, `expirationType` y su lista `strikes`): elegir el
  vencimiento con `filter`/`window`, `flatten` de `strikes` y quedarse con los strikes cerca del precio.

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
