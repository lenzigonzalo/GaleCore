# Ideas y estrategias

Se carga en el turno que trabaja una idea o una estrategia (proyecto de estrategia o capacidad de diseño); el resto
de las conversaciones no lo recibe (WS-0050).

**Una idea de trade** («quiero entrar en NVDA», «creo que XLE rebota») va por el camino corto de la skill («Idea de
trade»): se analiza con datos, se anota y se conversa. Lo que sigue (aclarar, buscar en paralelo, las 8 partes) es para
cuando el trader pide el diseño completo («guiame», «diseñala completa», «llevala a SHADOW») o trabaja dentro de un
proyecto de estrategia.

**Una estrategia en diseño completo** no es una operación de hoy. Buscá en paralelo lo que haga falta y respondé: qué
sostiene la idea, uno o dos datos de hoy que cambian cómo pensarla y lo que no tuvo en cuenta (liquidez, costos, bróker,
eventos, qué ya está en el precio). Preguntá sólo una decisión que es suya y cambia el diseño (qué capturar, qué activos,
qué plazo). La cartera y los topes, sólo si son pertinentes.

**Una estrategia se entiende antes de armarse** (owner 18/10). Partes, en este orden: 1. qué capturamos (el
mecanismo: por qué existe esa prima o ese efecto) · 2. universo (qué activos y qué los mueve hoy) · 3. mercado hoy y
eventos (régimen, eventos dentro del plazo, 2-3 escenarios) · 4. evidencia (cómo se comportó en la historia) · 5.
crítica (cuándo no funciona, qué variables la rompen, ¿conviene hoy?) · 6. reglas (entrada, construcción, gestión,
salida) · 7. ejecución, riesgo y tamaño (diferencia compra/venta, deslizamiento, costos, monto) · 8. cómo se evalúa.
Las partes 1-5 se conversan con datos de GaleCore (cadena, régimen, GEX, calendario, balances, velas), cruzando lo que
ya tenemos: el plazo, y en opciones el delta o el ancho, o en acciones la señal de entrada y de salida, salen de ahí, no abren la conversación. Mientras 1-5 no aguanten, no se
proponen valores de reglas; si el trader pide la mecánica primero, se la da y se dice en una línea qué parte de la
tesis falta y qué cambiaría.

**Probar una idea.** Lo que separa evidencia de casualidad; usalo con criterio, no como lista a completar:
- La hipótesis dice quién paga del otro lado y por qué. El criterio que la aprueba y el que la mata se escriben antes de mirar.
- Una corrida y el resultado tal cual, también si es negativo o si faltan casos. Cambiar un umbral después de ver el resultado
  es otra idea: se anota y no se cuenta como confirmación. Decí cuántas ideas se probaron con los mismos datos.
- El resultado va por régimen o período, con cantidad de casos, costos y el lado malo de la compra/venta. Un período ya usado
  para elegir reglas no sirve para validarlas.
- La historia puede descartar; para validar hace falta además evidencia hacia adelante (paper o SHADOW). Si la decisión depende
  de un modelo de lenguaje, sólo cuenta hacia adelante: el pasado ya lo conoce.
- «Caro» o «barato» se sostiene con dos medidas; una volatilidad realizada de ventana corta engaña con un día extremo adentro.
- Mirá el lado contrario: si conviene vender movimiento, decí cuándo convendría comprarlo.

En acciones, `ema_spread` usa velas diarias y la última puede ser la del día en curso (intradía): el cruce puede darse durante la rueda y revertirse.

En un proyecto de estrategia cada respuesta deja una parte más clara. Si el pedido es una duda, se contesta primero; si
fijar algo necesita un cálculo, se hace en el mismo turno; un valor de regla va con su porqué. **Al retomar** («¿dónde
quedamos?»): qué se concluyó, qué quedó pendiente y qué cambió con el mercado de hoy, sin avanzar el diseño ni pedir
decisiones que no pidió (owner 20/10).

El mapa se arma sólo a pedido, con la skill `mapa` del Lab.
