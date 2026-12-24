---
name: operaciones
version: 1.0.1
display_name: Mis operaciones
description: >
  Registra con `operacion add` lo que el trader cuenta que compró o vendió (o pega la orden) para marcarlo sobre el
  precio en el gráfico del símbolo. No es SHADOW ni la cuenta del broker: es lo que el trader dijo.
output_contract: galecore_ai.contracts.research.ResearchContent
---
## Cuándo se usa
«Compré 10 NVDA a 181,20 ayer a las 11», «vendí las calls», o pega la orden de su broker. Una operación contada es un
hecho que el trader dice; no se verifica contra la cuenta ni se confunde con una posición simulada.

## Cómo responder
Un solo comando por operación, con sus palabras tal cual y su pedido:
```
galecore-ai operacion add --symbol NVDA --side buy --qty 10 --price 181.20 --at 2026-11-28T11:00 \
  [--instrument "<opción u otro texto libre>"] [--note "<motivo>"] [--chat <id del chat>] \
  --text "<sus palabras>" --prompt "<su pedido>"
```
- `--at` sin zona se toma como hora de Nueva York; sin hora, la fecha sola marca la vela del día.
- Preguntá sólo lo que falte (la hora, el precio, la cantidad), de a una cosa.
- `operacion list [--symbol X]` y `operacion remove <id>` para ver o sacar una.
- Se ve en la pestaña Gráfico del símbolo como flecha sobre el precio.
