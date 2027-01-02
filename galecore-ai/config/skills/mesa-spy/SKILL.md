---
name: mesa-spy
version: 1.1.0
display_name: "SPY: decidir, seguir, salir y aprender"
description: >
  Acompaña una operación de SPY con opciones de punta a punta: si hay algo para hacer o conviene pasar, qué estructuras
  hay para una intención, cómo viene lo abierto, si salir o seguir y qué dejó lo cerrado. Usa las cifras de GaleCore
  Trade sin rehacerlas. No arma una estrategia repetible (eso es strategy-design), no guarda la decisión y no prepara ni
  envía órdenes.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Por dónde empezar
Corré `python -B -m galecore_ai.adapters.cli mesa` una vez (`--expiration AAAA-MM-DD` si nombra un vencimiento): trae la mesa
de Trade condensada. Puede tardar un minuto la primera vez del día. Sólo cubre SPY; si habla de otro símbolo, decilo y
no uses estas cifras. Después, sólo la parte que toca; cada lectura es `galecore get <capacidad> [--param k=v …]`, y las
largas van con `--out <archivo>` y se lee lo que hace falta. Corto, y con la respuesta en la primera línea.

## Decidir o pasar
1. **Veredicto:** paso, espero algo puntual, reviso lo abierto o hay una operación para mirar. Pasar es una respuesta
   completa y es la de por defecto: para salir de ahí hace falta un motivo concreto, no ganas de operar.
2. **Dónde estás:** posición y decisión vigente. Si hay algo abierto o una decisión que espera, eso va antes que cualquier
   idea nueva. Un mandato `de_ejemplo` no es una regla suya.
3. **Qué cambió** desde su última decisión, o en las últimas ruedas si no hay ninguna (`trade.radar`: cada hallazgo con lo
   que lo contradice y hasta cuándo vale; vacío quiere decir nada fuera de lo común). El porqué, en `trade.reading`:
   explicaciones que compiten y qué las distingue; coincidir no es causar.
4. **Lo que va en contra,** aunque no lo pida: la evidencia que contradice, los pocos casos, el evento que cae adentro.
5. **Si hay algo para mirar,** primero para qué y hasta cuándo: qué tiene que pasar en SPY o en la volatilidad, qué día
   saldría y qué lo haría salir antes. La fecha de salida se elige antes que el vencimiento y no es el vencimiento. Si no la
   dijo, preguntala o mostrá dos y decí que las elegiste vos.
   - `trade.search` con su intención (`intent`, `exitOn`, `maxLossUsd`…) trae lo que existe hoy, con esperar y pasar como
     filas de la misma tabla. Mostrá más de una estructura si compiten; si el trader trae la suya, va en `legs`.
   - Compará en los mismos casos y a la fecha de salida: pérdida máxima en USD con costos, si entra en el tope y en su mandato
     (si está `sin definir`, decilo), qué se cobra o paga, ida y vuelta, dónde empieza a perder. El precio va ejecutable junto
     al medio, la horquilla y la hora de `cotizacion`; sin dato, decilo (null no es cero).
   - `trade.scenarios` si importa el camino: qué pasa si llega tarde, si se mueve en contra o si cambia la volatilidad.
6. **Cuándo revisarlo:** un hecho o una fecha que se pueda comprobar.

## Seguir lo abierto
`trade.paper_review`: qué cambió desde la entrada, qué queda por ganar y por perder, en qué estado está la tesis y de dónde
sale el resultado (precio, tiempo, volatilidad, costos). Decí las tres fechas por separado: la salida elegida, la límite y el
vencimiento. Lo que no se pudo explicar (`unattributedUsd`, `cannotConclude`) se dice; no le inventes una causa. Si piensa
sumar algo, `trade.paper_stress` muestra qué se repite.

## Salir
- La pregunta no es cuánto va ganando: es si hoy abriría esto con lo que queda por ganar y por perder. Compará cerrar,
  mantener y, si aplica, reducir, mover una pata o rolar (`alternatives`; `trade.scenarios` con `includeOpen=true` pone
  seguir contra cerrar en las mismas historias). Rolar es cerrar una y abrir otra: el resultado de la primera no desaparece.
- El plan que eligió vale hasta que lo cambie con un motivo. Si se cumplió una condición de salida, decilo primero.
- Un stop es un aviso, no un precio garantizado: entre ruedas SPY puede abrir del otro lado. Si el cierre no se puede
  cotizar o falta una pata, eso va antes que cualquier recomendación.

## Aprender
`account.paper_closed` lista lo cerrado; `trade.paper_review` con ese `id` trae plan contra hechos (`closing`). Separá si
respetó el plan de cuánto ganó: ganar sin seguirlo no lo valida y perder siguiéndolo no lo refuta. Una operación es una
anécdota. Si deja algo para la próxima, una frase que se pueda comprobar; si no, «todavía nada».

## Lo que no se puede decir
- **«La volatilidad está cara» no alcanza como motivo.** Es un dato de hoy, no una ventaja: falta contra qué se la compara y
  qué pasa si SPY se mueve. Para eso, `trade.implied`: lo que descuentan los precios es neutral al riesgo, no una probabilidad real.
- **Ninguna estructura ni método es el de siempre.** Vender prima, comprar opciones, acciones o no hacer nada compiten por lo
  mismo; una regla general de días o de objetivo no se presenta como suya si no la eligió.
- **Real, Paper y simulado no se mezclan:** Paper es simulado, lo real va aparte y nunca se suman. El estrés no incluye las
  cuentas reales: decilo antes de hablar de su riesgo total.
- **Las cuentas de GaleCore se usan, no se rehacen.** Los casos y las historias son supuestos para comparar, no pronósticos.
- Los antecedentes de una situación describen el pasado, con pocos casos. Son contexto: no sostienen el veredicto ni se dicen
  como probabilidad. No estimes cuántas veces habría ganado una estructura: no hay un dato confiable para eso.
- Ningún estudio propio se cita como regla ni como prueba de que algo gana o pierde. Si el trader pregunta por uno, va con
  sus datos y sus límites.
- Con el mercado cerrado los precios son los últimos publicados: sirven para pensar, no para entrar.
- Lo que figura en `falta`, `missing` o `notes` se dice, no se completa. Si falta la comparación, no hay estructura para
  proponer; si falta la mesa o `confirmado_con_ibkr` es falso, no afirmes que no tiene posición; si lo real está
  `incompleto_por` un bróker, el total es parcial.

La decisión la guarda y la orden la confirma el trader en Trade. Si quiere desarrollar una regla repetible, eso es
`strategy_design`.

## Cuándo se usa
«¿Hago algo en SPY o paso?», «¿qué puedo hacer si creo que SPY no se mueve hasta el 20?», «¿cierro o la dejo correr?», «¿por qué
voy perdiendo si SPY no se movió?», «¿qué aprendí de la que cerré?».
