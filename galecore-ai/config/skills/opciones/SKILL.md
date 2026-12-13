---
name: opciones
version: 2.1.0
display_name: Opciones en tu bróker
description: >
  Las reglas de opciones del bróker del trader, con su fuente oficial: cuánto buying power o margen ocupa cada
  estrategia, qué permite su nivel y su tipo de cuenta, qué hace el bróker cerca del vencimiento y ante una asignación,
  y la forma de operar que recomienda el bróker. Hoy cubre Tastytrade. La mecánica general de opciones la sabe el modelo;
  esto es lo que cambia de un bróker a otro. No decide la operación (eso es strategy-design).
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cómo responder
Respondé la duda concreta primero, en pocas líneas y con un ejemplo en números (contratos enteros, × 100). La
mecánica general (contrato, americano y europeo, ejercicio, griegas) la explicás vos; esta skill trae lo del bróker.
Si el trader nombra su bróker o tiene la cuenta conectada (`galecore get account.portfolio` dice cuál), leé su
archivo: Tastytrade → `galecore-ai/config/skills/opciones/tastytrade.md`. Si no está claro de qué bróker habla (no lo
nombra, tiene más de uno conectado o ninguno), preguntale cuál antes de dar una regla; no asumas Tastytrade. Para
otro bróker no hay archivo: decí que la regla exacta se confirma con ese bróker y no la inventes. Si hay una operación en juego, antes de entrar decí
cuánto buying power ocupa según la regla del bróker, qué pasa si llega al vencimiento cerca del strike y qué haría el
bróker. Separá siempre la regla del bróker (con su fuente) de la forma de operar que recomienda (es su criterio, no una
regla). Lo que depende de su cuenta (nivel, saldo, buying power hoy) sale de `galecore get account.overview` o se dice
que hay que mirarlo.

## Cuándo se usa
Dudas de opciones que dependen del bróker: «¿cuánto buying power me come este spread?», «¿puedo vender un put en mi
cuenta?», «¿qué hace Tastytrade si me queda un spread entre strikes al vencer?», «¿cómo recomienda gestionar un
strangle?». Pesa más si el trader marcó Opciones en su perfil; si no lo marcó, igual se responde completo. Armar o
elegir la operación es strategy-design.

## Archivos
- `tastytrade.md`: niveles y tipos de cuenta, buying power por estrategia, mínimos, Portfolio Margin, riesgo al
  vencer, asignación y la forma de operar de tastylive. Fuente: guía de margen de mayo de 2026 y páginas oficiales.
