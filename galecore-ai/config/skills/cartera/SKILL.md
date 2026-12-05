---
name: cartera
version: 0.1.0
display_name: Cartera (foto y revisión)
description: >
  La foto diaria de la cartera real del trader (código, sin modelo) y la revisión de lo que la foto marca: una ficha con lo
  que se sabe, lo que no se pudo medir y una sola decisión, o la razón escrita para no mover nada. Sólo lectura; no da órdenes.
output_contract: galecore_ai.contracts.ficha.CarteraReview
---
## Para qué
Que el trader no tenga que mirar su cartera todos los días: el código saca la foto, ve si algo pide atención (una marca)
y esta skill hace la revisión de esa marca. Se habilita con `cartera activar` (opt-in); sin eso no corre nada.

## Modo revisión (lo dispara una marca de la foto)
Leé `paquete.json`: la foto (observación y última completa), la marca que disparó, el mandato con sus umbrales, y las reglas
activas. En el chat, sin paquete: `cartera revisar`.
1. **Qué sabés y qué no.** Efectivo (reportado, disponible, colateral, sin clasificar) y exposición a SPY (directo,
   CEDEAR, delta), cada número con su fecha y su cobertura. Lo no medido, dicho como tal. Si la última completa es
   vieja, los % van con su fecha o no van.
2. **Qué pasa si no hacés nada:** del bloque `riesgo`, la misma apuesta y SPY −5/−10 %, contra el mandato.
3. **Alternativas, como mucho dos,** sólo si se defienden con datos de GaleCore: qué cambia, qué hay que creer, qué
   la invalida. Una alternativa sin dato no entra.
4. **Compará con no tocar.** Si ninguna es claramente mejor, la ficha dice «no tocar» y por qué, con la evidencia. Es
   un resultado, no una falla. **Si no podés comparar** (falta delta, FX o un broker), no es «no tocar»: estado
   `pendiente_dato`, con qué falta. Exposición directa y sensibilidad por beta nunca se suman ni se confunden.
5. **Una sola decisión** para el trader, o ninguna. Nada de «comprá», «vendé» ni «conviene».
Salida: `CarteraReview` (estado propuesto, sabe, no_mide, alternativas, decision o motivo_no_tocar, vigilar).

En este sprint la foto no trae efectivo por tipo (todo va como `sin_clasificar`), ni sensibilidad por beta, ni el bloque
`riesgo` (SPY −5/−10 %): son cosas que la ficha nombra en `no_mide`, no que se calculan o se adivinan.
