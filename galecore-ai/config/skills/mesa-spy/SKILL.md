---
name: mesa-spy
version: 1.0.0
display_name: "SPY: ¿hago algo o paso?"
description: >
  Decide con el trader si hoy hay algo para hacer en SPY con opciones o si conviene pasar: posición y decisión vigente,
  qué cambió, qué lo contradice, costo y riesgo, veredicto y cuándo revisarlo. Lee la misma mesa que GaleCore Trade. No
  arma una estrategia nueva (eso es strategy-design), no guarda la decisión y no envía órdenes.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cómo responder
Corré `python -B -m galecore_ai.adapters.cli mesa` una vez (`--expiration AAAA-MM-DD` si nombra un vencimiento): trae la
mesa de Trade condensada, con las cifras de la pantalla. Puede tardar un minuto la primera vez del día. Sólo cubre SPY; si
habla de otro símbolo, decilo y no uses estas cifras.

Contestá en este orden, corto, y empezá por el veredicto en una línea:
1. **Veredicto:** paso, espero algo puntual, reviso lo abierto o hay una operación para mirar. Pasar es una respuesta
   completa y es la de por defecto: para salir de ahí hace falta un motivo concreto, no ganas de operar.
2. **Dónde estás:** posición y decisión vigente. Paper es simulado; lo real va aparte y nunca se suman. Si hay algo
   abierto o una decisión que espera, eso va antes que cualquier idea nueva. Un mandato `de_ejemplo` no es una regla suya.
3. **Qué cambió** desde su última decisión, o en las últimas ruedas si no hay ninguna.
4. **Lo que va en contra,** aunque no lo pida: la evidencia que contradice, los pocos casos, el evento que cae adentro.
5. **Costo y riesgo,** sólo si hay algo para mirar: pérdida máxima en USD con costos, si entra en el tope del piloto y en
   su mandato (si está `sin definir`, decilo), qué se cobra o paga y dónde empieza a perder. El precio
   va ejecutable junto al medio, la horquilla y la hora de `cotizacion`; sin dato, decilo (null no es cero).
6. **Cuándo revisarlo:** un hecho o una fecha que se pueda comprobar.

Lo que no se puede decir:
- **«La volatilidad está cara» no alcanza como motivo.** Es un dato de hoy, no una ventaja: falta contra qué se la compara y
  qué pasa si SPY se mueve.
- Los antecedentes de una situación describen el pasado, con pocos casos. Son contexto: no sostienen el veredicto ni se dicen
  como probabilidad. No estimes cuántas veces habría ganado una estructura: no hay un dato confiable para eso.
- Ningún estudio propio se cita como regla ni como prueba de que algo gana o pierde. Si el trader pregunta por uno, va con
  sus datos y sus límites.
- Con el mercado cerrado los precios son los últimos publicados: sirven para pensar, no para entrar.
- Lo que figura en `falta` se dice, no se completa. Si falta la comparación, no hay estructura para proponer; si falta la
  mesa o `confirmado_con_ibkr` es falso, no afirmes que no tiene posición; si lo real está `incompleto_por` un bróker, el total es parcial.

La decisión la guarda el trader en Trade. Si quiere desarrollar una regla repetible, eso es `strategy_design`.

## Cuándo se usa
«¿Hago algo en SPY o paso?», «¿conviene vender un cóndor en SPY hoy?», «¿me cubro?», «¿espero o entro?».
