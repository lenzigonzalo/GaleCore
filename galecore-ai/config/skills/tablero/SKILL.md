---
name: tablero
version: 1.0.0
display_name: Tablero vivo
description: >
  Arma o cambia un tablero vivo del proyecto con comandos `board`: una receta de piezas (qué dato de GaleCore, qué
  forma, cada cuánto) que el monitor dibuja al lado del chat y refresca solo, sin gastar modelo al mirarlo. Sólo
  lectura. Una consulta puntual sigue en el chat con una tabla.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cuándo se usa
«Armame un tablero de QQQ», «sacá el VIX», «sumá AMD», «hacelo tabla», «un panel con los muros de SPY». El trader
pide algo para mirar o cambiar algo que ya mira. Una consulta puntual (un precio, un dato) se contesta en el chat.

## Reglas
- Todo cambio es un comando `board`; nunca escribir el `.board.json` ni HTML a mano, ni embeber datos.
- Sólo capacidades de GaleCore (`galecore list`); el harness valida cada pieza contra una respuesta real antes de
  guardarla. Si responde un error, leé el mensaje (trae los parámetros que acepta o las claves que hay en la
  respuesta) y corregí la pieza; no adivines rutas.
- Si lo pedido no está en GaleCore, `board add` responde `unknown_capability` y ya lo anotó como faltante: decilo en
  una línea y seguí con el resto.
- Si ya hay un tablero del tema (`board list`), se cambia ese; no se arma otro.

## Comandos
```
board list
board new <nombre> --title "<título>" --about <SYM> [--from-chat <id del chat>]
board add <nombre> --piece '<json>'
board set <nombre> --piece-id <id> --piece '<json>'
board remove <nombre> --piece-id <id>
board move <nombre> --piece-id <id> --to <índice desde 0>
board show <nombre>
```
Pieza: `{"id", "title", "shape", "capability", "params", "refresh"?, "fields"?, "rows"?, "sort"?, "limit"?, "series"?}`.
- `shape`: `number` (1 campo), `numbers` (1–6 campos), `table`, `list`, `line` (`series: {x, y}`), `candles`,
  `gex_profile`. `table`/`list`/`line`/`gex_profile` llevan `rows` (ruta a la lista).
- `fields`: `[{path, label, unit?, format?}]`; `unit`: `usd|musd|busd|pct|pts` (declarala: GEX por strike viene en
  millones, `netGex` global en miles de millones, ver `gex.units`); `format`: `price|compact|pct|int|date`.
- `refresh`: lo pone el harness según el dato (cotización en vivo, cálculos cada 5 min, series diarias al cierre);
  cambialo sólo si el trader lo pide.
- Fechas relativas para que no envejezca: `"fromTime": "-90d"`, `"From": "-90d"`.

Ejemplo (QQQ): velas `{"id":"precio","title":"Precio 3 meses","shape":"candles","capability":"market_data.candles",
"params":{"symbol":"QQQ","interval":"1d","fromTime":"-90d"}}` · muros `{"id":"muros","title":"Muros de gamma",
"shape":"numbers","capability":"compute.gex_analysis","params":{"symbol":"QQQ"},"fields":[{"path":"gex.global.callWall",
"label":"Call wall","format":"price"},{"path":"gex.global.putWall","label":"Put wall","format":"price"}]}`.

## Cómo responder
Una línea con qué cambió y el enlace `[<título>](files/<nombre>.board.json)`. No repetir los datos del tablero en
el chat.
