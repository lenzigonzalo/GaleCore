---
name: opciones
version: 1.0.0
display_name: Cómo se operan las opciones
description: >
  Acompaña al trader en la mecánica de las opciones: contrato, vencimientos, estilo, ejercicio y asignación, qué pasa
  al vencer, margen y poder de compra, roleo, regla de day trading y qué conviene en una cuenta chica, con fuentes
  oficiales. Explica y advierte antes de entrar; no decide la operación (eso es strategy-design) ni reemplaza las reglas
  del bróker.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cómo responder
Respondé la duda concreta primero, en pocas líneas y con un ejemplo en números (contratos enteros, × 100, costos).
Si hay una operación en juego, antes de entrar decí: qué compra o vende y si el riesgo es definido, cuánto margen o
poder de compra ocupa, qué pasa si llega al vencimiento dentro, cerca o fuera del dinero, y cuándo conviene cerrar o
rolear, con el porqué de cada «esto sí, esto no». Lo que depende del bróker o de la cuenta (margen exacto, cierre
automático, horarios) se confirma con `galecore get account.overview` o se dice que hay que verificarlo con el
bróker; no lo inventes. Citá la fuente de este archivo cuando una regla pese («OCC», «FINRA 4210»). El detalle está
en esta skill, secciones de abajo; leela sólo si la duda lo pide.

## Cuándo se usa
Dudas de mecánica u operativa de opciones: «¿qué pasa si mi put vence dentro del dinero?», «¿cómo roleo?», «¿cuánto
margen me come un spread?», «¿me pueden asignar antes?», «¿qué es el buying power?». Pesa más si el trader marcó
Opciones en su perfil; si no lo marcó, igual se responde completo. Armar o elegir la operación es strategy-design.

## El contrato (EE. UU.)
- Un contrato estándar = 100 acciones del subyacente; la prima se cotiza por acción (1,20 = USD 120 por contrato).
- **Estilo americano** (acciones y ETF, por ejemplo SPY, QQQ): se puede ejercer cualquier día hasta el vencimiento y
  la liquidación es con entrega de acciones.
- **Estilo europeo** (índices, por ejemplo SPX, XSP, NDX): sólo al vencimiento y la liquidación es en efectivo; no hay
  asignación anticipada ni acciones que aparezcan en la cuenta. SPX tiene vencimientos que liquidan con la apertura
  (los mensuales, AM) y otros con el cierre (los semanales y diarios, SPXW, PM).
- Vencimientos: mensuales (tercer viernes), semanales y, en SPY y SPX, todos los días hábiles (0DTE). Feriados mueven
  el día.
- Liquidación de la prima y de una acción recibida por ejercicio: T+1.

## Ejercicio, asignación y vencimiento
- **Al vencer**, la OCC ejerce automáticamente toda opción que esté dentro del dinero por USD 0,01 o más
  («exercise by exception»), salvo instrucción contraria del tenedor a su bróker antes del corte.
- **Comprado y dentro del dinero:** una call le compra 100 acciones por contrato y un put se las vende. Si no tiene el
  efectivo o el margen, el bróker puede cerrar antes del vencimiento o liquidar después.
- **Vendido y dentro del dinero:** lo asignan. En una call vendida entrega 100 acciones (si no las tiene, queda corto)
  y en un put vendido las compra al strike.
- **Asignación anticipada** (sólo estilo americano): la OCC asigna al azar entre brókers y el bróker entre sus
  clientes. Es más probable cuando al lanzamiento le queda poco valor extrínseco: una call vendida dentro del dinero la
  víspera del ex-dividendo (si el dividendo supera el extrínseco) y puts muy dentro del dinero.
- **Riesgo de pin:** si cierra cerca del strike, no sabés si te asignan hasta después del cierre, y el precio puede
  moverse en el after-hours. En un spread con una pata dentro y otra fuera, podés quedar con 100 acciones por contrato
  durante el fin de semana, sin cobertura y con una llamada de margen. Regla práctica: cerrar o rolear antes del último
  día si está cerca del strike.
- **Fuera del dinero al vencer:** vence sin valor; el comprador pierde la prima y el vendedor se la queda.

## Margen y poder de compra
- **Poder de compra (buying power):** lo que la cuenta todavía puede comprometer. Cada posición lo reduce según su
  requerimiento (en Tastytrade, «buying power reduction»).
- **Opción comprada:** se paga la prima entera. No se compra a margen y la pérdida máxima es la prima.
- **Spread vertical con crédito** (riesgo definido): requerimiento = (ancho entre strikes × 100) − crédito cobrado, por
  contrato. Es también la pérdida máxima.
- **Spread con débito:** se paga el débito y la pérdida máxima es ese débito.
- **Put vendido cubierto con efectivo:** strike × 100 − prima, inmovilizado.
- **Opción vendida descubierta:** fórmula de margen de Cboe/FINRA (para acciones, cerca del 20 % del subyacente menos
  lo que esté fuera del dinero más la prima, con un mínimo). Exige cuenta de margen y nivel de opciones habilitado, y
  el requerimiento sube si el precio va en contra. En una cuenta chica, el riesgo no está acotado.
- El margen exacto lo fija el bróker y puede ser más alto que el mínimo regulatorio: se mira en la cuenta.

## Roleo
- **Rolear** es cerrar la posición y abrir otra (otro vencimiento y/o strike) en una sola orden.
- Se evalúa como una operación nueva: ¿la abrirías hoy con lo que sabés? Rolear para no realizar una pérdida, sin
  tesis, sólo la estira.
- Lo habitual es rolear con crédito o neutro hacia más plazo antes de la última semana, cuando la gamma todavía no
  domina. El costo son dos diferencias de compra y venta más las comisiones.

## Cuenta chica (inversor particular)
- **Regla de day trading (FINRA 4210, «pattern day trader»):** 4 o más operaciones del mismo día en 5 días hábiles,
  en una cuenta de margen con menos de USD 25.000, marcan la cuenta y limitan operar. FINRA propuso cambiarla:
  confirmá con el bróker cuál rige hoy.
- **Contratos enteros:** si uno solo pasa el tope de riesgo, se dice y no se fracciona.
- **Costos:** comisión por contrato y diferencia de compra y venta pesan más en primas chicas. Hace falta liquidez:
  interés abierto alto y spread angosto, como en SPY y QQQ.
- **Riesgo definido** (spreads) antes que descubierto. 0DTE sólo con plan de salida escrito.
- **Dividendos:** evitar quedar con una call vendida dentro del dinero la víspera del ex-dividendo.

## Argentina (BYMA)
- Hay opciones sobre acciones locales; la de más volumen es GGAL.
- Lote de 100 acciones; vencimientos bimestrales (meses pares, tercer viernes). Para lanzar se piden garantías.
- La liquidez se concentra en pocas bases cercanas al precio.
- Estilo, horarios y garantías exactas: confirmar con el reglamento de BYMA y con el bróker antes de operar. Esta
  sección no reemplaza esa verificación.

## Fuentes
- OCC, «Characteristics and Risks of Standardized Options» (folleto de riesgos, ODD): theocc.com.
- OCC, ejercicio por excepción (Reglamento de la OCC, regla 805).
- Cboe: especificaciones de SPX, SPXW y XSP y reglas de margen (cboe.com).
- FINRA, regla 4210 (margen y pattern day trader): finra.org.
- Tastytrade, centro de ayuda: requerimientos de margen y buying power por estrategia.
- BYMA: reglamento operativo y especificaciones de opciones (byma.com.ar).
