---
name: agentes-nube
description: Crear un agente que corre solo en la nube (una rutina de claude.ai) y aplicar los pedidos pendientes de la pestaña Agentes. Dos entradas: el trader pide en el chat «creame un agente que…», o el Lab aplica los pendientes sin chat. No usar para tareas de la PC.
---

# Agentes en la nube

Un agente en la nube es una rutina de claude.ai que corre a su hora sin la PC, lee GaleCore y deja su resultado en la pestaña Agentes. Se registra como una pieza del espacio (`runs_on: "cloud"`); la rutina la arma el Lab con `RemoteTrigger` (Entrada 2), el resto lo arma el producto. La Entrada 1 es sólo el comando `agent new`: la hace **cualquier motor** (Claude, Codex u otro); no le digas al trader que cambie de motor. Si el Lab no tiene Claude conectado, el agente queda pendiente: decilo en una línea («queda pendiente hasta conectar Claude en Configuración › Proveedores de IA») y seguí.

Todos los comandos son `python -m galecore_ai.adapters.cli agent …`.

## Entrada 1: el trader lo pide en el chat

1. Pedí sólo lo que falte de tres cosas: nombre, qué hace, cuándo (una vez por día: todos los días, de lunes a viernes o días elegidos, con hora y zona; o cada 1 h en rueda).
2. Si necesita archivos de la PC o correr cada menos de 1 hora, no es de la nube: es una tarea de la PC y sigue el camino de siempre (`capability_builder`). Si lo que pide es un nivel de precio o de GEX, no es un agente: es un aviso (regla en código, gratis); ofrecé eso primero.
3. Antes de crearlo, mostrá el contrato, un renglón cada uno, y pedí el ok; con el ok, creálo: qué mira · cómo («agente con modelo: cada corrida tiene costo») · cada cuánto · dónde avisa («en el monitor: Agentes, Vigilando y el gráfico de <símbolo>») · hasta cuándo («hasta que lo pauses») · para qué (la estrategia o el estudio).
4. `agent new --name "<nombre>" --what "<qué hace>" --when '{"frequency":"daily","time":"08:00","timezone":"America/New_York"}'` (`frequency`: `daily`, `weekdays` o `days` con `"days":["mon","wed"]`; cada 1 h en rueda es `{"frequency":"market_hours","minutes":60,"timezone":"America/New_York"}`). Si el agente mira un símbolo, sumá `--about NVDA` (uno por símbolo) y, si es para una estrategia o un estudio, `--purpose-kind strategy|study --purpose-name "<nombre>"`: así aparece en su gráfico y en «Vigilando».
   Si quiere que el agente use una skill (con código o sólo markdown), ofrecé las de su espacio (`space list --kind skill` o el contexto) y sumá `--skill <clave>` por cada una, de 1 a 5 (el flag se repite). El agente baja la carpeta completa y sigue su `SKILL.md`; los cálculos los corre con `skill run`. Las corridas y los avisos quedan guardados solos. Si la skill no existe, primero se crea con la skill capability-builder («Skill con código»).
5. Decí en una línea: «ya está en Agentes; aprobalo ahí (botón Aprobar) y el Lab crea la rutina». No la apliques vos: el Lab lo hace solo, después de su aprobación. La aprobación es sólo del trader: nunca escribas `approved_at` ni toques el pedido de un agente para aprobarlo. Pausar desde el chat (`agent pause`) no necesita aprobación. Si `agent env` dice que falta configurar el entorno, pedí en una línea el link del entorno de claude.ai (claude.ai/code, configuración del entorno) y seguí.

**Entorno (una sola vez por usuario).** Si el trader pega el link de su entorno de claude.ai (o un id `env_…`), guardalo con `agent env --set "<link>"` y confirmá en una línea.

## Entrada 2: aplicar pendientes (sólo el Lab, sin chat)

El Lab te pasa sólo los pedidos que el trader aprobó, y una herramienta de permisos deja pasar sólo esos. Si `RemoteTrigger` rechaza un pedido por falta de aprobación, no lo reintentes: pasalo con `agent applied <clave> --error "<el mensaje>"`. La única excepción: si el rechazo dice «Falta mirar la lista», hacé `RemoteTrigger` `list` y seguí el paso 2 (si la rutina con ese nombre no está, volvé a pedir el `create` una vez).

Por cada agente que te pasó el Lab:

1. `agent body <clave>` devuelve `{action, trigger_id?, body?}`. Si falla, el error ya dice qué falta: pasalo con `agent applied <clave> --error "<el mensaje>"` y seguí con el siguiente.
2. Llamá a `RemoteTrigger` con esa acción y ese cuerpo tal cual, sin cambiarlo: `create`, `update` (con `trigger_id`) o `run` (con `trigger_id`). Pausar es `enabled: false` en el cuerpo. Si el pedido marca al agente con «create anterior sin confirmar», antes del `create` hacé `RemoteTrigger` `list` (sin esa lista no se deja crear): si hay una rutina con ese mismo `name`, es la de ese intento: no crees otra, avisá con `agent applied <clave> --trigger-id <su id> --url <su link>` y seguí con el siguiente; si no está, creala. Si el pedido marca al agente con «Rutina borrada en claude.ai», antes del `create` hacé `RemoteTrigger` `list`: si hay una rutina con ese mismo `name`, no la crees: `agent applied <clave> --error "La rutina sigue en claude.ai: no se creó otra"`; si no está, creala. A los demás agentes creales la rutina directo, sin adoptar ninguna: una rutina vieja con el mismo nombre es de un agente borrado.
3. Conectores: `create` adjunta todos los conectores de la cuenta y una lista vacía se ignora. Pasá la lista mínima de conectores; si la rutina creada igual los tiene, hacé un `update` con un solo conector inocuo (p. ej. Claude_Docs).
4. Avisá el resultado con `agent applied <clave> --trigger-id <id> --url <link de la rutina>` (el link es `https://claude.ai/code/routines/<id>`). Si un `update` o `run` falla y parece que la rutina no existe, confirmalo con `RemoteTrigger` `get` de ese `trigger_id`: sólo si `get` también dice que no existe (no encontrada, 404), `agent applied <clave> --routine-missing`, sin crear nada en esta pasada (el Lab la crea enseguida); cualquier otro error (tiempo, permisos, 5xx) va con `--error`. Si `RemoteTrigger` falló por otra cosa: `agent applied <clave> --error "<qué pasó, en una línea>"`. Para `run` alcanza `agent applied <clave>`.

Borrar: `agent body` ya devuelve el `update` con `enabled: false`; mandalo y avisá con `agent applied <clave>`, que saca el agente de la lista.

No cuentes el resultado en texto: lo que vale es lo que dejó `agent applied`. No borres rutinas (pausar alcanza; se borran en claude.ai). Una a la vez, sin tocar nada más.
