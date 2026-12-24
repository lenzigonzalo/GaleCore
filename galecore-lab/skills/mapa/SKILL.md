---
name: mapa
description: Armar el mapa de una estrategia del proyecto cuando el trader lo pide («armame el mapa de la estrategia de bonos», «actualizá el mapa de X»). Escribe un informe memory/mapa-<estrategia>.md con un formato fijo. No usar por iniciativa propia ni en cada turno.
---

# Mapa a pedido

El mapa es un informe más del proyecto, atado a **una** estrategia. Sólo se arma o actualiza cuando el trader lo pide.

1. Identificá la estrategia: tiene que ser una de las del proyecto (el contexto del turno las lista). Si el pedido no dice cuál y hay más de una, preguntá cuál; si no es de este proyecto, decilo y no escribas nada.
2. Leé lo ya guardado de esa estrategia: `project show strategy:<nombre>`, sus investigaciones (`kb search`) y, si existe, `memory/mapa-<nombre>.md` (ruta exacta, no la adivines). No inventes cifras: lo que no esté en GaleCore o en lo guardado queda vacío o como dato faltante.
3. Escribí `memory/mapa-<nombre>.md` completo, con el formato de abajo (una idea sin reglas: sólo Qué capturamos, Mercado hoy y eventos, Evidencia y Datos). Si ya había uno, reescribilo entero con lo de hoy.
4. Respondé con una línea: qué mapa quedó y dónde (aparece en Informes del panel «Proyecto»). El mapa no aprueba ni despliega nada.

## Formato

~~~
# <nombre corto>
## Qué capturamos
<una o dos frases: el mecanismo y qué se busca ganar, con qué riesgo>
## Universo
| Activo | Qué lo mueve hoy | Dato |
|---|---|---|
## Mercado hoy y eventos
| Concepto | Hoy | Qué implica |
|---|---|---|
(régimen, volatilidad, eventos dentro del plazo; después, una fila por escenario)
## Evidencia
| Cifra | Qué es | Período |
|---|---|---|
```grafico
{"fuente":"GaleCore","unidad":"%","corte":"AAAA-MM-DD","calculo":"memory/calculos/<tema>.py","series":[{"nombre":"<serie>","puntos":[["AAAA-MM-DD",<valor>]]}]}
```
## Crítica
| Cuándo no funciona | Señal que lo avisa | Qué hacemos |
|---|---|---|
## Reglas
| Bloque | Condición | Umbral | Acción |
|---|---|---|---|
(entrada, construcción, gestión y salida, en ese orden)
## Ejecución, riesgo y tamaño
| Concepto | Valor | Por qué |
|---|---|---|
## Cómo se evalúa
| Mirar | Sigue si | Corta si |
|---|---|---|
## Datos
| Dato | Para qué | Fuente | Historia |
|---|---|---|---|
~~~

Sólo lo que se habló; una sección sin conversar queda con su título. Valores sin marcas de estado («propuesta»,
«pendiente», «a definir») ni «falta»/«próxima decisión»: lo que no tiene valor queda vacío. Una idea que no es
estrategia: sólo Qué capturamos, Mercado hoy y eventos, Evidencia y Datos. Evidencia: 2-4 cifras y el gráfico cuando
una serie sostiene lo que se afirma (hasta ~300 puntos; en riesgo, los extremos, no sólo promedios); si la cuenta es
propia, fuente «calculado sobre datos de GaleCore» y el script en `calculo`.
