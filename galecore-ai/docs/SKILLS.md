# Skills

Una skill es un método: cómo responder un tipo de pedido (qué datos mirar, en qué orden, qué entregar). El chat la
elige solo según el pedido y lo dice en una línea al empezar: «Uso: <nombre> (de la plataforma)» o «(de <dueño>)».

## Para el trader

### Tres orígenes

| Origen | Qué es | Quién la cambia | Dónde se ve |
|---|---|---|---|
| **De la plataforma** | Métodos de GaleCore para todos: Crear skill, Tablero vivo, Tablero HTML, Reporte o vigilancia programada, Análisis de un aviso, Diseño de una estrategia, Seguimiento de una estrategia | Nosotros; llega a todos al publicar una versión | Configuración → Skills → De la plataforma |
| **Tuyas** | Las que creaste vos: sólo texto, o una carpeta con varios archivos (instrucciones, scripts que calculan, referencias) | Vos | Tuyas |
| **Compartidas conmigo** | Las que otro usuario creó y compartió (ej.: Historia del mercado, Investigar empresas, Investigación retomable) | Su dueño | Compartidas conmigo, como «De <usuario>» |

### Qué podés hacer con cada una

| Acción | Tuya | Compartida conmigo | De la plataforma |
|---|---|---|---|
| Usarla | sí | sí | sí |
| Ver contenido y archivos | sí | sí | sí |
| Editarla | sólo texto: en Configuración; con código: pidiéndolo en el chat | no (pedí una copia tuya en el chat) | no |
| Compartirla / dejar de compartirla | sí («Compartida con el equipo») | no | no |
| Desactivarla para vos | sí | sí | sí, salvo Análisis de un aviso (la usa el monitor) |
| Borrarla | sí | no | no |

### Cómo se hace

1. **Crear.** En Configuración → Skills → «Nueva skill» (sólo texto), o en el chat: «haceme una skill que…». El chat
   primero mira si alguna existente ya lo cubre; si hace falta un cálculo, arma la carpeta completa (instrucciones +
   scripts + referencias), prueba los scripts con datos de GaleCore y la guarda entera como una sola skill (en la
   lista dice «Con código» y se ven todos sus archivos). Nace **privada**; al final te pregunta si la compartís.
   Por ahora no se sube ni se baja como `.zip`, y sólo admite archivos de texto.
2. **Usar.** No hace falta nombrarla: el chat elige la que corresponde. Para forzar una, escribí «/» en el chat y elegila.
3. **Cambiar.** Las de texto: «Editar skill» en Configuración. Las con código: en el chat («cambiá mi skill X para
   que…»); se vuelve a probar antes de guardar. Cada guardado es una versión nueva (se ve el número en la lista). Si
   querés cambiar una compartida, el chat te arma una copia tuya con otro nombre.
4. **Compartir.** En tu skill, casilla «Compartida con el equipo». El otro usuario la ve como «De <vos>», la usa y no
   la puede editar. Si la cambiás, le llega el cambio; si la borrás, deja de tenerla.
5. **Desactivar.** «Desactivar para mí» en cualquier skill (la lista muestra «Desactivada»). Sólo te afecta a vos: el
   chat no la usa en tus pedidos y, si el pedido la necesitaba, te lo dice en una línea. «Activar» la vuelve a prender.

### Cuándo conviene crear una (y cuándo no)

- **Sí:** un método que repetís (cómo analizás un spread, qué revisás de una empresa) y ninguna existente cubre.
- **No:** un pedido suelto (se pide en el chat y listo); vigilar un nivel (es una alerta, sin costo); un trabajo que
  corre solo cada día (es un agente, en Agentes, sobre una skill); un dato que GaleCore no tiene (se pide a GaleCore).
  El chat, con «Crear skill», te dice cuál de estas es la tuya antes de armar nada.
- **¿Texto o código?** Texto si es criterio u orden (qué mirar y en qué orden). Código sólo si hay una cuenta que se
  repite igual sobre datos que GaleCore ya tiene (un ratio contra su media, un conteo). Si el dato no está en GaleCore
  (por ejemplo, operaciones en dark pools), no hay skill: el chat lo anota como faltante y te ofrece lo más cercano.
- Una skill con código que sólo tiene que calcular a una hora (un ratio contra su media cada día hábil) se programa
  como **agente de script**: corre el script sin modelo (0 tokens por corrida), guarda el resultado y avisa en el
  monitor por cada aviso de su JSON, o si falla. Un agente con modelo queda para lo que hay que interpretar (cuesta tokens por corrida).

## Para nosotros

### Dónde vive cada una

| Origen | Fuente | Cómo llega |
|---|---|---|
| Plataforma | `galecore-ai/config/skills/<id>/SKILL.md` + `history.yaml` + entrada en `config/catalog.yaml` | PR a `main` y deploy; el Lab las sirve en vivo del repo (`GET /skills/platform`), sin copias en el espacio |
| Propia / compartida | Espacio de GaleCore del usuario, pieza `skill/<clave>`, `private` o `shared` | Al guardar; Configuración y «/» la leen del espacio |
| Internas del Lab | `galecore-lab/skills/` (lab-strategy-bootstrap, mapa, agentes-nube) | No se listan; las cita el prompt del Lab |

- **Método en el espacio, capacidad en la plataforma:** el catálogo puede apuntar a una skill del espacio con
  `skill: space:<clave>` (hoy `research`, `market-story`, `company-research`, del owner, compartidas). Comandos,
  agentes y registro siguen en la plataforma; sólo el método es del dueño. `harness/skill_source.py` la busca en las
  propias y después en las compartidas, **sin fallback al repo**: si el dueño la borra o el espacio no responde, la
  capacidad falla con «la skill X vive en el espacio de su autor y no está disponible». Antes de borrar una de esas,
  ver qué agentes la usan.
- `space import` ya no sube skills (BF-0024): no hay copias de las de plataforma en ningún espacio.

### Formatos

- **Sólo texto:** un `SKILL.md` con frontmatter (`name`, `display_name`, `description`; las de plataforma además
  `skill_id`, `version`, `output_contract`). `skill save` de un `SKILL.md` solo la guarda como pieza markdown
  (editable en Configuración); con más archivos, como `skill-folder/1`. El título visible es `display_name` (o `name`). La `description` dice qué pedido atiende y cuándo no usarla.
- **Con código:** carpeta `skill-folder/1` (`SKILL.md` + `scripts/*.py` + `references/*` + `assets/*`, texto, ≤190 k,
  sin claves). Los scripts traen datos con `from galecore_ai import data`. Se corren con `skill run <clave> <script>`
  en la máquina del Lab, cacheados por versión (hash de los archivos: `application/skill_space.py`).

### Comandos (`python -B -m galecore_ai.adapters.cli …`)

| Qué | Comando |
|---|---|
| Guardar (prueba antes; nace privada) | `skill save skills/<nombre> --test "<script>.py [args]"` (`--shared` para compartir) |
| Traer para cambiar | `skill pull <clave> skills/<nombre>`; después `skill save … --key <clave>` (sólo sobre una propia) |
| Correr un script | `skill run <clave> <script>` |
| Programar un script sin modelo (agente de script) | `task create --id <id> --script <clave>/<script> --objective "<qué vigila>" --frequency weekdays --time 16:30 --timezone America/New_York --prompt "<pedido>"`; pausar/reanudar/cancelar con `task pause\|resume\|cancel <id>` |
| Ver una del espacio | `space show skill/<clave>` |
| Desactivadas | convención `skills-desactivadas` del usuario (lista JSON de claves: `application/space.py`, `monitor/src/api/skillsOff.ts`); `[espacio]` las nombra y el chat no las aplica |

### Cambiar o sumar una de plataforma

Sólo si el método sirve a todos y ninguna existente lo cubre (si es de un trader, va a su espacio). Se edita en el
repo, se sube `version` y se anota en `history.yaml`; si es nueva, entrada en `catalog.yaml` y `catalog --check` hasta
completa. Una conversación del Lab no puede escribir config: ahí sólo se crean skills del espacio. Las que la UI no
deja desactivar están en `ALWAYS_ON_SKILLS` (`monitor/src/api/skillsOff.ts`).
