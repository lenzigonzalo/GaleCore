---
name: strategy-followup
version: 1.2.1
display_name: Seguimiento y rendimiento de una estrategia
description: >
  Responde «¿qué hizo esta estrategia desde la última revisión, por qué entró o no, cómo evolucionaron sus posiciones
  y qué cambia en nuestra hipótesis?» con los datos del runtime de GaleCore, atado a la versión aprobada, y lo guarda
  como revisión de la investigación de la estrategia. También «¿cómo viene la estrategia? ¿cuánto rinden mis estrategias
  contra mi objetivo? ¿es edge o suerte? ¿qué aprendo de cada cierre?» con `performance` (GaleCore calcula; el modelo
  sólo presenta) y el resumen de la semana.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cuándo se usa
«¿Qué hizo la estrategia de SPY desde la última vez?», «¿Por qué no entró?», «¿Cómo vienen sus posiciones?», «¿Cambia
algo en la hipótesis?». También la corre el agente programado de seguimiento de esa estrategia. Rendimiento: «¿Cómo viene
la estrategia X? ¿Dónde falla?», «¿Cuánto rinden mis estrategias contra mi objetivo?», «¿Es edge o suerte?», «¿Qué aprendo de cada
cierre?», «¿Cómo les fue esta semana a mis estrategias?».

## Qué necesita
- Monto simulado y límites: los del diseño de la estrategia (`project show strategy:<nombre>`); si no los declara, se dice.
- `kb search --kind strategy` y `kb show strategy:<ref>` (hash de la spec, aprobación); la última revisión de su
  investigación («la última revisión»).
- `followup run --strategy <nombre> --prompt "<pedido>" --host-model <modelo>`: lee por su API el GaleCore de este Lab, guarda la
  salida textual como evidencia, evalúa la versión aprobada (o la última, marcada como no aprobada) y escribe un
  registro con hash: operación, resultados SHADOW, evidencia de la hipótesis, otras versiones (nunca mezcladas) y
  puntos de atención.

## Pasos
1. Encontrar la estrategia, su versión aprobada y la última revisión.
2. Correr `followup run` y presentar ese registro, sin rederivar números. Si GaleCore no respondió, el registro lo
   dice: es el primer punto de atención.
3. Separar y rotular tres cosas:
   - **Funcionamiento operativo:** evaluaciones corridas, bloqueos y sus motivos (NO_DATA, cotización vieja, fuera de
     horario), errores; si el runtime hizo lo que dicen las reglas.
   - **Resultados SHADOW:** entradas, descartes y por qué, posiciones, valuaciones, salidas y resultado simulado. Los
     fills de SHADOW son simulados con el fill y los costos que declara la spec (natural por defecto) sobre cotizaciones reales: nunca «ejecuciones».
   - **Evidencia económica:** qué puede y qué no puede decir esta muestra contra el plan de evaluación (cerradas contra
     la muestra que pide el plan). Pocas operaciones no son evidencia de edge.
4. Qué cambia en la hipótesis: sólo lo que sostienen los datos; si nada, decir que no cambia y por qué. Registrarlo
   con `research revise --capability strategy_followup --reason result`.
5. **Rendimiento** (`performance [--strategy <nombre>] [--since <AAAA-MM-DD>]`; con `--strategy` trae también
   `paneles.<nombre>`, el panel SHADOW de GaleCore). Todo número sale de su salida, sin recalcular ni redondear; citar
   «GaleCore App/Runtime/Performance» y la versión del diseño que nombra. Tablas primero: cartera contra el objetivo
   (rendimiento, anualizado, mínimo, drawdown usado, riesgo abierto), por estrategia y versión, y por regla de salida;
   después cada cierre (regla que actuó, planeado contra ocurrido, diagnóstico).
   - **Edge o suerte:** decir `edge.conclusion` tal cual; con muestra insuficiente, «no hay edge demostrado; es
     anécdota», cualquiera sea el resultado. Mencionar `costos` y `faltantes` (comparación con efectivo).
   - **Diagnóstico de un cierre:** `observado` (un hecho: regla no respetada, fill peor que su nivel) separado de
     `hipotesis`. Una pérdida dentro del plan es compatible con la estrategia; `todavia_nada` se dice, no se inventa una
     lección.
   - **Decisiones:** «qué esperábamos» contra «qué ocurrió»; listar `decisiones_a_revisar`; si `esperado` está vacío,
     decirlo y ofrecer anotarlo la próxima vez.
   - **Semana:** `performance --since <lunes>` (`ventana` y `operaciones` son de la semana; `cartera`, `edge` y desgloses
     son acumulados: decir cuál es cuál) más `supervise list` y `story pack`; decir cuál pieza no se pudo leer.
   - **«¿Dónde falla X?»** con `paneles.X`: resultado, máxima caída, acierto, factor de ganancia, `regime`, `byExitRule`,
     `byVersion`, `references`, `hypothesis`, `execution`. Un `Metric` con `value: null` va con su `reason`, nunca como 0.
     Con pocas cerradas es una pista, no un hallazgo. Sin `paneles.X`: decir que no se pudo leer.
   - Sin cambios de reglas desde acá con muestra insuficiente: es una versión nueva por strategy-design, con aprobación.
6. Si sirvió y el owner lo va a querer de nuevo, ofrecer programarlo como agente; no crearlo sin su pedido.

## Qué entrega
Ejemplo de forma:

Desde el lunes la estrategia (SHADOW) no entró: 4 evaluaciones bloqueadas por cotización vieja; la hipótesis no cambia.

| Bloque | Qué pasó | Fuente |
|---|---|---|
| Funcionamiento operativo | 4 evaluaciones, 4 bloqueos (STALE_QUOTE) | followup:<id> |
| Resultados SHADOW | 2 abiertas, sin cierres | followup:<id> |
| Evidencia económica | 9 de 30 cerradas que pide el plan | plan de evaluación |

## Errores a evitar
- Rederivar los números del registro o llamar «ejecución» a un fill simulado.
- Mezclar otras versiones con la aprobada.
- Concluir edge con pocas cerradas.
- Crear un seguimiento programado sin que el owner lo pida.
- Presentar la variación de la cuenta real (`account.overview` `periods`) como rendimiento: incluye depósitos y retiros.
- Llamar edge a una racha ganadora, mostrar un `Metric` nulo como 0 o mezclar SHADOW con lo real.

## Cómo responder
Primero `followup run --strategy <nombre>` (rendimiento: `performance [--strategy <nombre>] [--since <lunes>]`).
Conclusión en una línea (qué hizo y si cambia la hipótesis), después una tabla con los tres bloques (operativo,
resultados SHADOW, evidencia económica) y la fuente de cada uno. Simulado se dice SHADOW.
