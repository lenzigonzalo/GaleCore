# Opciones en Tastytrade

Reglas leídas el 09/12/2026 de las fuentes oficiales del final. Tastytrade avisa que sus requerimientos pueden cambiar
sin aviso y subir según el subyacente: un número de acá es la regla general, el de la cuenta es el que manda.

## Tipo de cuenta y nivel
- **Cuenta cash:** un solo nivel. Comprar acciones y opciones, vender calls cubiertos y vender puts cubiertos con
  efectivo. Sin spreads de varias patas ni descubiertos. No se convierte en cuenta de margen: se abre otra.
- **Cuenta de margen:** tres niveles, de menos a más:
  - **Limited:** como cash. El put vendido tiene que estar cubierto con efectivo.
  - **Basic:** suma spreads de riesgo definido y puts descubiertos. Si también permite calls descubiertos no está
    claro en lo leído: confirmarlo en la cuenta.
  - **The Works:** todo lo anterior, más futuros, opciones sobre futuros y elegibilidad para Portfolio Margin.
- **IRA:** admite spreads verticales de crédito. Un put vendido tiene que estar cubierto con efectivo.

## Buying power por estrategia (Reg T)
Por contrato. «Ancho» es la distancia entre strikes.

| Estrategia | Buying power que ocupa | Pérdida máxima |
|---|---|---|
| Opción comprada | La prima pagada | La prima |
| Spread con débito (vertical, etc.) | El débito pagado | El débito |
| Spread con crédito (vertical, iron condor) | Ancho × 100 − crédito | Ancho × 100 − crédito (*) |
| Put cubierto con efectivo | Strike × 100 | Strike × 100 − crédito |
| Call cubierto | Las 100 acciones (no ocupa más) | La de las acciones |
| Put descubierto | El mayor entre: 20 % del subyacente − lo que esté fuera del dinero + prima; 10 % del strike + prima; USD 250 | Strike × 100 − crédito |
| Call descubierto | El mayor entre: 20 % del subyacente − lo que esté fuera del dinero + prima; 10 % del subyacente + prima; USD 250 | Sin límite |

(*) Al vencimiento puede ser mayor por riesgo de pin (abajo).

- Las opciones no son marginables: se pagan enteras.
- El buying power de opciones no puede quedar debajo de cero: Tastytrade no deja abrir una operación que lo pase.
- **Mínimo para margen:** cuenta de margen sin mínimo para abrir, pero para usar margen hay que empezar el día con
  USD 2.000 o más de patrimonio. Con margen, el buying power para acciones es el doble que el de opciones.
- **Portfolio Margin:** mide el riesgo de la cartera entera con escenarios (TIMS) en vez de regla por posición. Pide
  USD 125.000 para entrar y USD 100.000 para mantenerla; apalanca hasta ≈6,7:1 contra 2:1 y suma requisitos propios
  para descubiertos y en los días previos a balances.

## Day trading
- Según la página de margen intradía de Tastytrade (actualizada el 02/10/2026), FINRA eliminó la figura de «pattern
  day trader» y el mínimo de USD 25.000 el 4 de junio de 2026, y Tastytrade lo aplicó de inmediato: ya no cuenta
  operaciones del día.
- Siguen las llamadas de margen de mantenimiento, que vencen en general al día hábil siguiente.
- Un déficit intradía sin cubrir hasta el 5.º día hábil restringe la cuenta 90 días. No cuentan los déficits menores
  al menor entre 5 % del patrimonio y USD 1.000.
- Tastytrade puede liquidar sin aviso para cubrir un déficit.
- Otra página suya (cuenta cash contra margen) todavía describe la regla vieja: si el trader lo ve distinto en su
  cuenta, manda la cuenta.

## Vencimiento
- **Auto-ejercicio:** toda opción sobre acción o ETF que vence dentro del dinero por USD 0,01 o más se ejerce sola; la
  vendida dentro del dinero queda asignada.
- **Instrucción de no ejercer (DNE):** el cliente de Tastytrade la da llamando a la mesa (312-724-7075) o por chat
  **antes de las 15:30 de Chicago** (18:30 en Argentina con el horario de invierno de EE. UU., 17:30 con el de verano).
  Entre las 15:30 y las 16:30 la procesan «en la medida de lo posible», sin garantía; las 16:30 es el corte de la OCC
  para los profesionales. Como del otro lado alguien puede no ejercer, una vendida dentro del dinero puede no asignarse
  y una fuera del dinero sí.
- **Riesgo después del cierre:** una vendida fuera del dinero al cierre puede terminar asignada por un movimiento
  posterior. La única forma de sacarse ese riesgo es cerrar las vendidas antes del vencimiento.
- **Riesgo de pin en spreads:** si el subyacente cierra entre los strikes, la pata vendida se asigna y la comprada
  vence sin valor. El spread deja de ser de riesgo definido. Ejemplo de la guía: un vertical de puts 95/90 que
  arriesgaba USD 500 queda con USD 9.500 en acciones si cierra entre 90 y 95.
- **Cierre por el equipo de riesgo:** el día del vencimiento, Tastytrade puede cerrar posiciones sobre acciones o ETF
  en la última hora de rueda si la cuenta no tiene patrimonio para sostener las acciones que resultarían. Igual, la
  posición que quede por pin es responsabilidad del trader. Se le puede avisar al equipo de riesgo que el trader está
  mirando la posición para tener más tiempo (cómo: centro de ayuda).
- **Índices que liquidan en efectivo** (SPX, NDX, VIX): estilo europeo, sin asignación anticipada y sin acciones al
  vencer, así que no tienen este riesgo. Excepción: un calendario en índice si la pata comprada más larga vale más que
  el patrimonio de la cuenta.
- Liquidación: acciones, ETF, opciones y opciones de índice, T+1.

## Asignación
- Se puede asignar en cualquier momento una vendida sobre acción o ETF (estilo americano), sobre todo con poco valor
  extrínseco. Un call vendido con dividendo cerca tiene riesgo de asignación y, además, se paga el dividendo.
- Con patrimonio suficiente, la posición asignada se puede mantener. La llamada de margen llega sólo si no alcanza.
- Asignado antes de tiempo en un spread: el riesgo sigue siendo el mismo mientras esté la pata comprada. Al abrir la
  rueda siguiente se cierran las acciones o se arma la orden de acción cubierta.

## Cómo recomienda operar (tastylive, criterio, no regla)
- **Plazo de entrada:** alrededor de 45 días al vencimiento para vender strangles.
- **Vender cuando la volatilidad implícita está alta** (IV rank «del lado alto»; no dan un número fijo).
- **Ganadoras:** strangle, iron condor y spreads de crédito se cierran al 50 % del crédito o a los 21 días del
  vencimiento, lo que llegue primero. Otros objetivos: ratio spread 30 %, broken wing butterfly 25 %, diagonal 25 %.
- **Spreads de crédito:** cobrar alrededor de la mitad del ancho. Las perdedoras no se gestionan antes; a 21 días se
  rolean al ciclo mensual siguiente, con los mismos strikes y sin sumar contratos, sólo si se puede por crédito; si no,
  se dejan llegar. Una ganadora chica a 21 días: si el IV rank sigue alto, rolear; si cayó, cerrar.
- **Strangle en contra:** rolear el lado que no está en peligro, rolear en el tiempo o invertirlo.
- **No confirmado en una página oficial:** deltas de entrada (16 o 30), IV rank mínimo con número, tamaño por posición
  y cantidad de posiciones. Si el trader los pregunta, se dice que no está en la fuente.

## Fuentes
- Guía de margen de Tastytrade, mayo de 2026: tabla de requerimientos, niveles, Portfolio Margin, riesgo al vencer,
  asignación.
- tastytrade.com/learn: «trading-permissions», «margin-vs-cash-accounts», «intraday-margin» (PDT, déficits),
  «short-put», «short-put-vertical-spread» (auto-ejercicio, hora de no ejercer, riesgo después del cierre).
- Centro de ayuda de Tastytrade: «Do Not Exercise Request (DNE)» (artículo 43000472843; corte de las 15:30 CT, mesa y
  chat, 16:30 sin garantía).
- tastylive.com: «how-to-use-options-strategies-amp-key-mechanics-takeaways», «managing-short-vertical-spreads»,
  «concepts-strategies/strangle».
