---
name: scheduled-report
version: 1.1.0
display_name: Reporte o vigilancia programada
description: >
  Un reporte que el owner define con sus palabras (qué leer de GaleCore, qué decir, contra qué comparar la corrida
  anterior), corrido por un agente programado (p. ej. cada día hábil antes de la apertura) o a pedido. Cada corrida lee
  GaleCore, escribe el reporte y lo guarda como revisión de una investigación por reporte, diciendo qué cambió. Sólo
  lectura: describe, nunca dice que opere ni pone órdenes. También vigila condiciones del owner sobre símbolos
  (candidatos que cumplen, los que quedaron cerca y qué dato faltó). Para diseñar una estrategia con un candidato, strategy-design.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cuándo se usa
«Cada mañana decime cómo está el gamma de SPY», «Un resumen de volatilidad antes de la apertura», «Avisame cuando el
IV rank de QQQ pase 50 y el skew esté alto», «Buscame oportunidades de vender puts en estos símbolos», o la corrida de un
agente de reporte o de vigilancia: el objetivo del agente ES el método.

## Qué necesita
- El objetivo de la tarea, leído al pie de la letra.
- `kb search --kind research --text "<slug del reporte>"` y la revisión anterior.
- Sólo GaleCore, lo más barato primero: `galecore list` una vez; `galecore get compute.gex_analysis --symbol <SYM>`,
  `galecore get market_data.volatility_metrics --symbol <SYM>`, `galecore get calendar.macro_releases --param
  From=<hoy> --param To=<hasta>` según pida el objetivo. Una cadena pesa ~1 MB: siempre `--out
  <dir>/<SYM>-chain.json`.

Para vigilar condiciones, lo más barato primero: `galecore get compute.iv_rank --symbol <SYM>`, `galecore get
market_data.volatility_metrics --symbol <SYM1,SYM2,...>`, `compute.implied_volatility` antes que las cadenas. Una
cadena pesa ~1 MB: `market_data.option_chains --symbol <SYM> --out <dir>/<SYM>-chain.json` y leer sólo los
vencimientos y strikes necesarios; griegas (`market_data.option_greeks`) sólo de los contratos de un candidato;
velas `market_data.candles --param interval=1d --param fromTime=<ISO>`; contexto con `prepare --symbol <SYM> --skill
regime` (GEX, skew 25Δ, VIX/VVIX), `history.index_daily --param Index=VIX --param From=<fecha>` y `rates.treasury_curve`;
calendario `calendar.macro_releases --param From=<hoy> --param To=<hasta> --param ReleaseIds=50,10,46,53,54,9` y
`calendar.fomc_meetings` (404 o 502 → faltante con el error).

Para proponer qué leer en un reporte nuevo, `catalog map` (datos y capacidades): sólo lo que GaleCore tiene, con su
dato; lo que no está se dice antes de armar la tarea.

## Pasos
1. Leer el objetivo literal; no agregar secciones propias. Lo que no se puede leer con los datos disponibles va como
   «sin evaluar» (en `missing`), nunca supuesto.
2. Traer los datos. Antes de la apertura una cotización puede no tener precio vivo: usar el último cierre y decirlo con
   su fecha; la fecha de un dato es la suya, nunca la hora de la consulta.
3. Todo número sale de una respuesta guardada como evidencia (`evidence add --slug <fuente-serie>`, citada
   `evidence:@<slug>`) con su `retrieved_at`. Una cuenta propia (distancia al spot) es interpretación con sus insumos.
   Un dato viejo o faltante se declara, nunca se estima.
4. Escribir: veredicto en una línea, tabla de 6 filas como máximo y qué cambió desde la corrida anterior. Si el
   objetivo pide un veredicto de abrir u operar, se da como lectura de las condiciones del owner, nunca como orden:
   «con los datos de hoy se cumplen / no se cumplen estas condiciones» y cuáles. Toda afirmación de hecho
   (también en el veredicto) cita al menos una evidencia.
5. Estado: OK si se leyó todo lo pedido; INCOMPLETE si algo no se pudo obtener (qué, en `reason` y `missing`). Un tope
   de los límites que sólo aplica a una posición concreta (riesgo por operación, ancho, crédito) se nombra «no aplica sin
   una estructura concreta», no como faltante, y no vuelve INCOMPLETE la corrida. Un dato macro que GaleCore todavía no
   tiene va con su fecha y hora, no como faltante. Corrida corta: la tarea tiene tope de turnos.
6. **Con condiciones** (vigilancia): evaluarlas símbolo por símbolo, sin agregar condiciones propias; una que no se
   puede evaluar va «sin evaluar», nunca cumplida. Si el runner ya filtró por código (`task set-scan`), ese filtro es la
   primera condición: armar candidatos sólo de sus hallazgos y dejar los demás como el filtro los dejó, sin volver a
   pedir sus cadenas. Cada símbolo: CUMPLE (todas, con el valor de cada una), CERCA (cuál falla y por cuánto) o NO (una
   línea). Una estructura candidata (p. ej. spread de venta de puts con strikes, vencimiento, crédito, pérdida máxima)
   se describe como lo que cumple, nunca como consejo, y con la marca de los límites del diseño de la estrategia
   (pérdida máxima por operación, pérdida abierta sumada): uno que pasa un tope va con esa marca, no se esconde.
   OK si se evaluaron todos los símbolos; INCOMPLETE si faltó un dato de alguno (cuál, en `reason` y `missing`).
7. Guardar con `research save|revise --capability scheduled_report`.

## Qué entrega
Ejemplo de forma:

Gamma de SPY positivo y el spot 1,2 % arriba de gamma cero (cierre del viernes 17/10); sin cambio de régimen.

| Dato | Hoy | Corrida anterior | Fuente |
|---|---|---|---|
| Régimen GEX | (evidence) | (revisión anterior) | compute.gex_analysis |
| Gamma cero | | | |
| Call / put wall | | | |

## Errores a evitar
- Agregar secciones que el objetivo no pidió.
- Presentar el último cierre como precio de ahora, o usar la hora de la consulta como fecha del dato.
- Consejos dirigidos al lector («comprá», «vendé», «conviene», «abrí», «no abras», «deberías»).
- Marcar INCOMPLETE por un tope que no aplica sin una estructura concreta.
- Dar por cumplida una condición que no se pudo evaluar, o bajar una cadena entera sin `--out`.
- Esconder un candidato que pasa un límite del diseño.

## Cómo responder
Datos sólo de GaleCore (`galecore get`), cada uno guardado como evidencia.
Veredicto en una línea, tabla de hasta 6 filas con los números y su fecha, y qué cambió desde la corrida anterior. Si
pide un veredicto de operar, como lectura de sus condiciones, nunca como orden. Vigilancia: conclusión en una línea
(cuántos cumplen y cuál) y una tabla por símbolo (CUMPLE / CERCA / NO / sin evaluar) con el valor de cada condición.
