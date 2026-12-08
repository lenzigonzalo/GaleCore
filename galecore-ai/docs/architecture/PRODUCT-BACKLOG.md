# GaleCore-AI — Product and Architecture Backlog

Este documento conserva trabajo acordado que no pertenece al incremento actual. No reemplaza
la arquitectura ni autoriza implementación anticipada.

## Cómo gestionar este backlog

Cada ítem usa:

- **ID estable** para poder citarlo desde handoffs, commits y propuestas;
- **estado**: `CAPTURED`, `READY_FOR_DESIGN`, `READY_FOR_IMPLEMENTATION`, `IN_PROGRESS`,
  `VALIDATED` o `CANCELLED`;
- **target** orientativo, sin convertirlo en una fecha comprometida;
- **encaje con la implementación actual**: lectura no bloqueante de componentes reutilizables,
  fundaciones nuevas justificadas, primer vertical, adopción/migración, compatibilidad e invariantes;
- **entry gate** que indica cuándo corresponde comenzar;
- **acceptance criteria** para evitar cerrar el ítem sólo porque existen archivos nuevos.

Los handoffs deben mencionar los ítems que cambien de estado. Una conversación puede producir
evidencia o una propuesta, pero no cambia silenciosamente una Skill publicada.

El encaje no es un veto a ideas nuevas. Sirve para distinguir una evolución, una fundación nueva
escalable, una dependencia y una tensión real con el plan. No se debe deformar una buena propuesta
para reutilizar código existente, ni esconder una reescritura bajo lenguaje de evolución.

---

## Destino de los ítems (05/10/2026)

Con la propuesta única aprobada, cada `BL-` lleva bajo su título la fila del catálogo (U-xx, `roadmap/README.md`
§1.4) y la pieza del plan donde entra; lo ya hecho figura como «resuelto». El índice está en `roadmap/README.md` §5. Las citas «roadmap §4» dentro de los ítems son del roadmap anterior al 05/10
(está en git) y no indican el plan vigente.

## BL-001 — Skill bundles, lifecycle y experiencia de evolución

> **Destino (propuesta única, 05/10/2026):** en parte resuelto (GC-AI-0015–0017, 0020, 0022, 0025; U-47, U-49, U-50, U-55) · U-16, U-48, U-51 → P1-09 · addendum `work_item.py start` → F0-2 · Jev → U-64, P1-A0 · lifecycle con evals: Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Addendum 2026-09-24 — generador de estrategias acordado por el owner:** se confirma la skill de
desarrollo de estrategias ya prevista en el plan, I4. Su piloto y secuencia viven en
[`roadmap/README.md`](../../../roadmap/README.md), sección I4. Es una capacidad de producto sobre
el catálogo, conocimiento y host existentes; no requiere activar toda la plataforma de evolución
de BL-001 ni crear un agente autónomo. I3 sigue activo. Referencias externas se evaluarán por método,
licencia, datos, dependencias y resultados antes de adoptarlas; no hay instalación ni validación
de una skill externa por este acuerdo. No se abre otro BL para duplicar I4.

**Target:** Phase 4 — Broader read-only intelligence, después de cerrar y evaluar el vertical
GEX de Phase 3.

**Objetivo:** convertir Skills, Protocols, Conventions, ejemplos y evals en assets declarativos
versionados que puedan crearse y evolucionar a partir de evidencia, con revisión humana y sin
automodificación silenciosa.

### Aclaración del owner 2026-09-27: crear capacidades desde la conversación

El valor de GaleCore-AI incluye guiar al usuario para convertir una necesidad en una capacidad
reutilizable y gestionable desde el host. No alcanza con ofrecer un catálogo de Skills ya escritas.
Esto es una experiencia de producto, además de una herramienta para desarrollar el sistema.

Dos recorridos concretos definen la necesidad:

1. Idea de estrategia → formalización según objetivos → datos y pruebas → misma estrategia
   aprobada y ejecutada en SHADOW → seguimiento → creación y gestión conversacional de una tarea
   recurrente → historial persistente consultable para revisión retrospectiva.
2. Análisis macro transversal al portfolio → selección informada de GaleCore, FRED, FMP y
   Alpha Vantage según disponibilidad real → informe con evidencia → guardar el método como
   Skill reutilizable → proponer mejoras → producir artifacts visibles en la interfaz del host.

El sistema debe poder sugerir estas posibilidades y guiar su creación. Guardar un informe no
equivale a crear una Skill; una Skill define un método, un artifact es un resultado y una tarea
recurrente necesita ejecución efectiva además de instrucciones. La recurrencia debe permitir
consultar estado e historial, modificar frecuencia, pausar y cancelar desde la conversación.
Cada ejecución debe identificar la versión del método y, cuando corresponda, la estrategia
canónica evaluada. Ninguna tarea de seguimiento implica autorización para cambiar la estrategia
o ejecutar operaciones reales.

**Estado observado:** el catálogo de GC-AI-0008 contiene `gex_interpretation`,
`regime_interpretation`, `research`, `context_research`, `strategy_design` y `strategy_followup`.
Eso aporta piezas del recorrido; no demuestra creación conversacional de Skills, scheduling,
gestión de tareas recurrentes ni presentación integrada de artifacts. La memoria de `knowledge/`
no demuestra por sí sola una base histórica de ejecuciones consultable para este uso.

**Encaje:** ampliar BL-001 para creación y evolución de métodos; relacionar BL-005 para artifacts
y BL-008 para agentes/tareas recurrentes y contexto del usuario. El primer incremento puede
reutilizar mecanismos del host o un scheduler existente, previa verificación de sus capacidades
y límites; no presupone construir una plataforma general ni una interfaz nueva. Un candidato
concreto es el seguimiento recurrente de la misma estrategia de GC-AI-0008, con resultado
persistente, recuperación en otra sesión y controles de pausa/cancelación demostrados.

Esta aclaración registra una necesidad central del producto. Los targets históricos de este
ítem no sustituyen la secuencia vigente en `roadmap/README.md`; la próxima entrega debe ubicarse
allí explícitamente. Este registro no cambia `ACTIVE_WORK_ITEM` ni declara implementadas o
validadas estas capacidades.

### Addendum 2026-10-04 — Routing y presupuesto visibles para desarrollo y producto

**Origen y prioridad:** el owner pide incorporar al pipeline para analizar e implementar cuanto antes, sin alterar
la sesión que trabaja en GC-AI-0024. **Clasificación:** `ROADMAP_DECISION` para la prioridad y
`ARCHITECTURE_DECISION_NEEDED` para el mecanismo. Es el siguiente trabajo tras la entrega en curso, antes de la
pieza 2; no cambia `ACTIVE_WORK_ITEM`, no abre otra sesión ni autoriza editar el worktree activo. Amplía el routing
ya capturado en BL-001; no adelanta todo el lifecycle de skills.

**Problema y resultado buscado:** evitar que el desarrollo autónomo consuma cuota en exploración, contexto o rondas
de revisión sin visibilidad; para el trader, resolver consultas simples con código o un modelo económico y usar uno
más capaz cuando la tarea lo justifique, sin pedirle que nombre modelos. Mostrar elección, motivo, presupuesto y
consumo; una instrucción de ahorrar tokens no equivale a un límite ejecutable.

**Base observada el 04/10 (inspección, sin pruebas nuevas):**
- Workspace: `ENGINEERING.md` §5 define modelos por tarea, presupuesto declarado para corridas largas y una sesión
  por entrega. `.claude/agents/reviewer.md` sigue con Opus/high y `autorun/SKILL.md` repite esa elección. Los hooks
  versionados controlan inicio, lint y git, no un presupuesto acumulado del ciclo. `handoff` ya usa Haiku.
- GaleCore-AI: `config/catalog.yaml` y `harness/catalog.py` permiten `schedulable.model`, turnos y timeout;
  `application/tasks.py` pasa el modelo a `application/model_run.py`. `market_watch` fija Sonnet; `daily_attention`
  hereda el predeterminado del host. `application/route.py` selecciona capacidades, no un modelo por complejidad.
- GC-AI-0024 está desarrollando inventario y registro de tokens por corrida. Consumir su resultado al terminar;
  no duplicar ni modificar ese trabajo desde esta iniciativa. Medición posterior no implica estimación ni freno.

**Encaje:** `ALIGNED_WITH_PREREQUISITE`. Reutilizar catálogo, runner, eventos, hooks y agentes; verificar primero qué
controla realmente el host. Dos entregas pequeñas, con responsabilidades separadas:

1. **Desarrollo (workspace):** alinear autorun/agentes con la política vigente; establecer modelo y esfuerzo por
   tarea, alcance y presupuesto visible al inicio. Acumular el gasto de la tarea, subagentes y reintentos; limitar
   rondas y exploración sin progreso. Al agotar el presupuesto, guardar avance y explicar qué falta antes de seguir
   gastando. Retomar en otra sesión no reinicia el presupuesto ni vuelve a cargar todo el historial. Analizar cuándo
   conviene una sesión nueva frente a delegación, sin crear subagentes por defecto.
   **Sesiones por trabajo (owner, 04/10):** una sesión por work item o entrega, nombrada con el trabajo, abierta al
   terminar la anterior a partir de su handoff para no arrastrar contexto. Comprobar primero qué permite el host
   (sesión interactiva nueva y su nombre, corrida sin interfaz por work item, sesión en la nube) y quién la abre:
   automática sólo si el host la soporta y se ve en qué sesión está cada trabajo; si no, el agente deja el
   comando listo para que la abra el owner.
2. **Producto (GaleCore-AI + adapter del host):** política de selección por capacidad, complejidad y riesgo; código
   para consultas determinísticas cuando alcance; modelo económico para trabajo simple y escalamiento justificado
   para análisis difícil. Mantener una sola frontera de invocación y conservar contratos/validaciones. El usuario
   pide el trabajo; el sistema aplica la política y registra la elección, también en las corridas programadas.

**Análisis previo acotado (primera entrega):** comprobar con el host instalado qué permite elegir modelo/esfuerzo,
delegar, observar tokens durante la ejecución y cancelar. Distinguir la sesión interactiva principal de procesos
controlados por el runner: no prometer cambiar o detener el modelo del chat si el host no lo permite. Comparar el
control nativo disponible con un wrapper mínimo; proponer el camino más simple y su limitación. Estimar consumo
como rango según contexto, llamadas y corridas previas, declarando incertidumbre; nunca inventar una cifra exacta.

**Decisiones a concretar al abrir el trabajo:** unidad y valores de presupuesto (tokens, tiempo, turnos, llamadas;
USD sólo con tarifas verificadas y facturación aplicable), modelos disponibles, condiciones de escalamiento,
umbral de aviso y de detención, y alcance por tarea/sesión/día. Una suscripción también consume cuota aunque no se
facture cada llamada. Si sólo se observa consumo al terminar, declararlo: usar límites soportados y no afirmar un
tope duro de tokens. Una caída de proveedor o falta de cuota no habilita un modelo más caro sin política previa.

**Demostraciones y aceptación:**
- Desarrollo: tarea pequeña con modelo explícito y consumo visible; repetición o exceso de presupuesto provocado
  de forma acotada se detiene y deja un handoff recuperable. Sin lanzar una corrida costosa para probar el freno.
- Producto: pedido simple y pedido complejo en lenguaje normal eligen rutas distintas por la política, sin que el
  usuario nombre modelos; comprobar calidad del resultado, no sólo menor consumo. Mostrar un escalamiento y un
  presupuesto agotado; registrar modelo efectivo, motivo, duración, tokens disponibles y reintentos, incluidos
  fallos. Si una medición no está disponible, indicar desconocido, nunca cero ni ahorro supuesto.
- Recuperación: nueva sesión retoma el trabajo y su presupuesto restante sin repetir investigación ya guardada.
- Separar evidencia de configuración, ejecución real y limitaciones del host. Conservar revisiones proporcionales
  al riesgo y aprobación del owner; abaratar no elimina controles financieros ni autoriza nuevas acciones.

**Entry gate:** terminar la entrega activa y leer lo que GC-AI-0024 dejó implementado/revisado; abrir entonces el
work item correspondiente y registrar la solución viable antes de ampliar. La prioridad está aprobada por este
pedido; los umbrales y mecanismos todavía no. **Fuera:** nuevo host, plataforma multiagente general, cambios en
GaleCore o producción, compra de planes/proveedores y rediseño del front. Políticas de ingeniería viven en el
workspace; políticas de producto y su ejecución en GaleCore-AI/host; GaleCore conserva datos, riesgo y ejecución.

### Addendum 2026-09-28 — harness que amplía capacidades y aprende del uso

**Origen:** el owner pide entender y tradear mejor, hacer más rápido el trabajo, crear skills y
agentes desde la conversación, unificar su descubrimiento y rutear modelos/agentes según el pedido.
**Clasificación:** `BACKLOG_CANDIDATE`, `ALIGNED_WITH_PREREQUISITE`. Amplía BL-001; relaciona BL-006
(herramientas/host) y BL-008 (delegación y preferencias). El informe de producto vive en
`roadmap/README.md` §1; la secuencia §4 conserva la prioridad y no cambia el item activo.

**Base inspeccionada:** catálogo y métodos en el checkout GC-AI-0009 (`config/catalog.yaml`),
registros de investigación/seguimiento y `.claude/agents/{reviewer,handoff}.md` del workspace.
Estos últimos son agentes de ingeniería: no demuestran creación conversacional de agentes
financieros ni routing automático de producto. La recurrencia actual sólo ejecuta `strategy_followup`.

**Primer recorrido candidato:** un análisis útil → método versionado y descubrible → nueva ejecución
desde otra sesión → feedback asociado al resultado → mejora propuesta y probada contra el caso
anterior. Si el trabajo requiere delegación, definir un agente con objetivo, skills, herramientas,
salida y límites, usando las capacidades reales del host. Selección de modelo sólo cuando el host
la permita, con motivo y consumo disponible registrados; no inventar ahorro ni construir otro host.

**Entry gate:** caso real elegido, capacidades de delegación/modelos del host verificadas y entrega
ubicada en la secuencia. **Aceptación:** el trabajo se recupera y reutiliza sin reconstruir instrucciones;
el método/agente utilizado queda identificado; feedback y resultados sustentan una revisión explícita.
No hay autopublicación silenciosa de mejoras, migración de skills existentes ni plataforma universal
como prerrequisito. El alcance semanal no incluye automáticamente toda esta evolución.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE`.

La base existente ya incluye assets YAML/Markdown canónicos, loaders, schemas Pydantic, hashes,
wrappers Python, evals y packaging verificado. El primer incremento no crea un registry o CMS: usa
`gex-analysis` y una segunda Skill read-only real sobre los loaders actuales para descubrir qué
parte del bundle necesita generalizarse.

El refactor admisible es eliminar una factory específica sólo después de que dos Skills diferentes
usen el mismo camino declarativo. La ubicación `config/skills/`, los consumers actuales y los hashes
de traces se preservan hasta demostrar una migración compatible.

**Invariante anti-rewrite:** evolucionar el bundle desde los assets ejecutables actuales; no mover
directorios ni reemplazar loaders antes del E2E y la evaluación exigidos por el entry gate.

### Problema que resuelve

La implementación actual tiene assets en `config/` y wrappers Python de compatibilidad. Sirve
para el vertical GEX, pero todavía no define el producto completo para:

- crear Skills sin escribir una clase Python por Skill;
- separar metodología, metadata, contratos, ejemplos y evals;
- descubrir Skills desde distintos hosts;
- proponer mejoras a partir de interacciones y resultados;
- comparar una versión candidata contra la versión publicada;
- publicar, revertir y auditar cambios;
- mostrar al usuario qué metodología produjo cada resultado.

### Dirección de diseño a validar

Durante Phase 3 se mantiene la ubicación actual. Después del gate, evaluar un bundle como:

```text
skills/
└── gex-analysis/
    ├── skill.yaml
    ├── SKILL.md
    ├── examples/
    │   ├── positive-gamma.json
    │   ├── negative-gamma.json
    │   └── insufficient-data.json
    ├── evals/
    │   └── cases.yaml
    ├── knowledge/
    │   └── interpretation-notes.md
    └── CHANGELOG.md
```

Responsabilidades propuestas:

| Asset | Responsabilidad |
|---|---|
| `skill.yaml` | Identidad, versión, estado, triggers, capabilities, contracts, protocols, guardrails y referencias a archivos |
| `SKILL.md` | Metodología e instrucciones canónicas para humanos y modelos |
| `examples/` | Ejemplos estructurados y versionados para prompting, revisión y regresiones |
| `evals/` | Casos y expectativas usados para medir calidad; no son instrucciones del modelo |
| `knowledge/` | Conocimiento complementario opcional, con alcance y fuentes explícitas |
| `CHANGELOG.md` | Cambios de metodología y razones de cada versión |
| Python | Loaders, schemas, assurance y adapters; sólo lógica determinística que no debe depender del modelo |

La decisión entre `config/skills/` y un directorio principal `skills/` queda diferida hasta
validar el formato con más de una Skill. No mover el vertical GEX sólo por estética.

### Lifecycle propuesto

```text
interacciones + evals + outcomes + correcciones humanas
                         ↓
                 findings estructurados
                         ↓
                SkillChangeProposal
                         ↓
                    DRAFT vNext
                         ↓
             evals + comparación con current
                         ↓
                   revisión humana
                         ↓
              PUBLISHED o REJECTED
```

Reglas:

1. Las interacciones producen evidencia y propuestas; nunca modifican directamente una Skill
   publicada.
2. Una versión `DRAFT` no afecta ejecuciones normales.
3. Toda publicación conserva autor, versión base, diff, evidencia, resultado de evals y decisión
   humana.
4. Los traces históricos continúan resolviendo la versión y el hash utilizados originalmente.
5. Una versión anterior puede recuperarse sin reescribir evidencia histórica.
6. Repetición no equivale automáticamente a calidad: crear una Skill requiere un caso reusable,
   ownership claro y evaluación.

### Formas de creación

1. **Manual:** un experto solicita una Skill y revisa su draft.
2. **Necesidad repetida:** varias sesiones muestran el mismo trabajo y generan una propuesta de
   extracción.
3. **Workflow exitoso:** una secuencia repetible y evaluada se propone como Skill o Workflow,
   manteniendo separados ambos conceptos.
4. **Mejora metodológica:** errores, correcciones humanas o outcomes generan una propuesta sobre
   una Skill existente.

### Objetos futuros a diseñar

- `SkillBundleManifest`;
- `SkillVersion` y estados `DRAFT | PUBLISHED | DEPRECATED | ARCHIVED`;
- `SkillChangeProposal` o especialización de `MethodologyChangeProposal`;
- `CognitiveFinding` con referencias a runs/evals/outcomes;
- `SkillEvaluationResult`;
- `SkillRegistry` de lectura;
- proyección host-native generada desde el bundle canónico;
- política de publicación, deprecación, rollback y compatibilidad.

Estos nombres son propuestas, no contratos aprobados.

### Experiencia de usuario buscada

Para analizar:

```text
Analizá el contexto de opciones actual de SPY.

Metodología utilizada
✓ GEX Interpretation 1.3.0
✓ IV Context 1.1.0
✓ Facts Discipline 1.0.0

Validación
✓ Facts vigentes
✓ Evidencia verificada
✓ Sin números inventados
```

Para administrar inteligencia:

```text
Skills
├── Published
│   ├── GEX Interpretation 1.3.0
│   └── IV Context 1.1.0
├── Drafts
│   └── Options Market Context 0.1.0
└── Proposals
    └── Clarificar interpretación de call wall
```

El usuario debería poder probar una Skill, ver metodología y evidencia, ejecutar evals, comparar
versiones y proponer un cambio sin editar Python. La edición directa de archivos sigue disponible
para desarrollo y revisión técnica.

### Entry gate

No iniciar este ítem hasta que:

- Phase 3 tenga un E2E interactivo reproducible;
- exista evidencia de que los assets GEX fueron realmente consumidos por el host;
- se haya ejecutado una evaluación cognitiva con y sin assets;
- se conozcan al menos una segunda Skill real y sus diferencias respecto de GEX;
- se haya revisado qué partes del loader actual son reutilizables.

### Acceptance criteria

- [ ] Existe un formato de bundle aprobado y documentado.
- [ ] Dos Skills reales diferentes se cargan sin factories Python específicas.
- [ ] El bundle completo tiene identidad, versión y hash reproducible.
- [ ] Los adapters host-native se generan o referencian el mismo source of truth.
- [ ] Ejemplos y evals tienen contratos separados de las instrucciones.
- [ ] Una interacción puede producir un finding y una propuesta, nunca una publicación automática.
- [ ] Una versión draft puede evaluarse contra la publicada sobre los mismos casos.
- [ ] La publicación requiere revisión humana y deja trazabilidad.
- [ ] Se puede revertir a una versión anterior sin perder historia.
- [ ] Los traces identifican la versión y el hash efectivos.
- [ ] La interfaz muestra Skills publicadas, drafts, propuestas, calidad y evidencia.
- [ ] La documentación explica límites: mejorar evals no demuestra rentabilidad financiera.

### Riesgos a vigilar

- proliferación de Skills demasiado específicas;
- duplicación de conocimiento entre Skills;
- optimización excesiva contra los evals conocidos;
- promoción de preferencias de una sesión a metodología global;
- diferencias entre el bundle canónico y las proyecciones de cada host;
- confundir frecuencia de uso con validez metodológica;
- introducir un CMS o plataforma de workflows antes de demostrar necesidad.

### Próximo paso cuando se abra

Realizar un design checkpoint usando `gex-analysis` y una segunda Skill read-only. Comparar dos
alternativas: `SKILL.md` con frontmatter como fuente única, o `skill.yaml` que referencia
`SKILL.md`. No implementar registry, UI ni proposals antes de elegir el bundle mínimo mediante
esas dos Skills reales.

### Addendum 2026-10-04 — `work_item.py start` no deja el item activo

**Origen:** owner, 04/10, al abrir la pieza 2 («anotalo en el backlog del tooling pq nos hace perder tiempo»).
**Observado:** `tools/work_item.py start galecore-ai GC-AI-0026` creó rama, worktree y claim e imprimió el comando de
sesión, pero no tocó `ACTIVE_WORK_ITEM` del workspace ni el del repo. Al abrir `claude -n GC-AI-0026 "retoma el
handoff"`, el hook `SessionStart` mostró el item anterior (GC-AI-0025, desde la copia de su worktree, en
`IN_PROGRESS` aunque en `main` estaba `CLOSED`) y la sesión retomó lo que no era. Se corrigió a mano.
**Mejora acotada:** `start` escribe los dos punteros (o lo dice si no hay archivo del item todavía) y crea el borrador
desde `WORK-ITEM-TEMPLATE.md`; el hook avisa si el puntero apunta a un item `CLOSED` en `main`.
**Límites:** tooling del workspace; no cambia el ciclo de estados ni quién cierra.

### Addendum 2026-10-04 — Jev (modelo de decisión): más adelante

**Origen:** buzón `2026-10-04-ahora-esta-de-moda-jev-y` (owner, 04/10). **Decisión del owner (reiterada 04/10):** se
ve más adelante porque es pago. Cuando se abra: comparar contra Haiku con salida estructurada en el routing (pieza 1b
ya hecha) y en prender/apagar por contexto (pieza 3). No instalar el plugin sin decidir.

---

## BL-002 — Metadata de unidades/escala en el contrato GEX de GaleCore

> **Destino (propuesta única, 05/10/2026):** U-01, U-09 (calidad del dato) → P1-D1. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** después del cierre de GC-AI-0001; requiere un work item propio y un cambio en GaleCore.

**Origen:** GC-AI-0001, Increment 4 (D2/D7). GaleCore publica `callGex`/`putGex` en millones de USD y
`netGex` en billones (`NetGEX = (CallGEX + PutGEX) / 1000`), sin declararlo en el contrato HTTP.
GaleCore-AI conoce esa relación por lectura del código fuente, no por contrato.

**Objetivo:** que GaleCore-AI deje de depender de conocimiento derivado del código fuente de GaleCore
para interpretar escalas, y que `near_zero` pueda validarse sobre facts normalizados.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE` por requerir un cambio contractual aditivo en
GaleCore y un work item cross-repo posterior a GC-AI-0001.

La respuesta GEX, el DTO `GaleCoreGexAnalysisResponse`, el mapper a `GexFacts`, el contrato cerrado
de métricas/unidades y los tests adversariales ya aíslan el recorrido afectado. El primer incremento
agrega metadata nullable/versionada al response sin cambiar los valores de `CallGEX`, `PutGEX` o
`NetGEX`, y congela su consumo con contract tests. Después puede evaluarse la normalización interna.

Los consumidores actuales de GaleCore continúan leyendo los mismos campos y GaleCore-AI mantiene
`near_zero` fail-closed hasta que la metadata y la normalización estén verificadas.

**Invariante anti-rewrite:** no modificar escalas publicadas ni recalcular GEX en GaleCore-AI; el
cambio extiende el contrato y el mapper existentes.

### Alcance propuesto (no implementar antes del entry gate)

- Agregar metadata explícita de unidades/escala a `GexScope` en `GexAnalysisResponse` (campo nuevo,
  nullable, backward-compatible; los valores actuales de `CallGEX`, `PutGEX` y `NetGEX` no cambian).
- Leer esa metadata en el DTO de GaleCore-AI y usarla para habilitar `call_gex`/`put_gex` como
  `GexMetric` con su unidad declarada.
- Evaluar en un work item separado una normalización canónica de `GexFacts` (misma escala para los
  tres campos) y, recién entonces, reactivar la validación de magnitud de `near_zero` con
  `gex_near_zero_threshold_pct`.

### Entry gate

GC-AI-0001 en `VALIDATED` o `CLOSED`, y acuerdo del product owner para tocar GaleCore.

### Acceptance criteria

- El contrato HTTP de GaleCore declara la unidad de cada campo GEX; un test contractual en
  GaleCore-AI falla si la metadata falta o contradice los valores.
- Ningún factor de escala vive hardcodeado en el validador.
- Los consumidores actuales de `NetGEX` (Monitor, RPF, front) no cambian de comportamiento.

**Addendum 2026-09-23 — review del owner, jornada 3 de AC-08:** la unidad declarada tiene que
incluir la **convención de movimiento**, no solo la escala. GaleCore calcula
`gamma × OI × 100 × spot²` (`GammaExposureHandler.cs:567`), sin el `× 0.01` de la convención "por
movimiento del 1 %" que usan Unusual Whales y SqueezeMetrics: sus "billions" son 100× los de esas
fuentes. El owner no pudo reconciliar el `net_gex` de −822.1 del registro `SPY/2026-09-23.md` con
UW por eso (≈ −8.2 B por 1 %), además de que UW agrega todos los vencimientos con otra fuente de
OI/griegos. Consecuencia para el alcance: la metadata declara escala **y** convención, y un
contract test fija ambas. Pendiente sin reproducir: el owner vio −280 B en el front ese día a una
hora no registrada; con el cache de 600 s y el mismo formateo, no coincide con ningún vencimiento
ni con el agregado de las 20:32 UTC.

---

## BL-003 — Onboarding de mercados, proveedores y conectores

> **Destino (propuesta única, 05/10/2026):** U-60 → Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** después del cierre de GC-AI-0001 y antes de comprometer el primer mercado o proveedor
adicional. La primera aplicación candidata es Argentina, sin asumir todavía fuente, broker ni
instrumento.

**Origen:** conversación de producto del 2026-09-16 sobre expansión a fuentes argentinas, agentes
de desarrollo y evolución coordinada de GaleCore, GaleCore-AI y Monitor.

**Relación con el roadmap:** habilitador transversal para Phase 4–7. No adelanta Strategy
Development, autonomous runtime, PAPER ni LIVE.

### Problema que resuelve

La arquitectura asigna datos, cálculos, estado y ejecución a GaleCore, pero todavía no existe un
playbook repetible para decidir qué cambia cuando se incorpora un proveedor, una fuente, un broker
o un mercado con semántica nueva. Sin ese proceso, cada integración puede filtrar conceptos del
vendor al dominio, duplicar cálculos en GaleCore-AI o exigir cambios innecesarios en todos los
consumidores.

### Objetivo

Definir un workflow de ingeniería que convierta una solicitud como “agregar datos y trading local
de Argentina” en una propuesta trazable de capacidades, contratos, adapters, calidad de datos,
conocimiento cognitivo, UI, pruebas y rollout, preservando ownership y compatibilidad.

El workflow podrá ser consumido en el futuro por un agente de desarrollo del ecosistema, pero no
autoriza un agente autónomo que modifique o despliegue componentes sin revisión humana.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE`.

Puntos de apoyo comprobados:

- GaleCore ya separa proveedores bajo `DataFeed.Infrastructure/Providers/` y posee interfaces para
  FRED y Tastytrade;
- los casos de aplicación se invocan mediante MediatR y son consumidos desde REST, MCP y servicios
  internos;
- GaleCore-AI ya posee `CapabilityDefinition`, `CapabilityRegistry`, dispatcher, DTOs y mappings;
- el Monitor consume APIs y streaming detrás de módulos propios, sin acceso directo al proveedor.

Camino incremental:

1. inventariar un caso read-only y el contrato actual que más se aproxima;
2. incorporar un segundo adapter en paralelo detrás de ese caso, inicialmente para una fuente y un
   tipo de instrumento;
3. agregar selección/configuración de provider sin cambiar la respuesta existente;
4. extender el contrato sólo cuando la nueva semántica no pueda representarse honestamente;
5. actualizar GaleCore-AI y Monitor únicamente por esos campos o significados nuevos.

El refactor admisible es local: extraer una interfaz neutral del caso concreto cuando el segundo
provider demuestre la necesidad. Los handlers, tools y DTOs actuales que nombran Tastytrade/DXLink
son deuda a aislar gradualmente, no motivo para reemplazar toda la capa de aplicación. Los
consumidores existentes deben conservar respuesta y comportamiento durante la incorporación.

**Invariante anti-rewrite:** no crear un framework universal de plugins ni migrar todos los
providers antes de que el primer vertical adicional funcione con contract tests y fallback.

### Dirección de diseño a validar

```text
solicitud de fuente / mercado / broker
→ clasificación del cambio y ownership
→ inventario de capabilities canónicas reutilizables
→ gaps de contratos y semántica de mercado
→ plan por repositorio y consumidor
→ contract/data-quality tests
→ vertical read-only
→ evaluación de conocimiento/skills específicos
→ SHADOW → PAPER → LIVE, sólo cuando corresponda
```

Principios propuestos:

1. Un proveedor nuevo detrás de un contrato estable debería cambiar sólo GaleCore y sus tests.
2. GaleCore-AI cambia únicamente cuando aparecen facts, mappings o semánticas cognitivas nuevas.
3. Los identificadores, monedas, calendarios, sesiones, timestamps, provenance y quality flags son
   parte del dominio canónico, no detalles implícitos del vendor.
4. Credenciales, hard risk, estado operacional, autorización y ejecución permanecen en GaleCore.
5. UI y hosts consumen capabilities canónicas; no integran directamente cada proveedor.
6. El primer vertical de un mercado nuevo es read-only y acotado a una fuente, un tipo de
   instrumento y un resultado verificable.

### Alcance de diseño propuesto

- plantilla de `EcosystemChangeProposal` o artefacto equivalente;
- matriz de impacto por GaleCore, GaleCore-AI, Monitor/host y proveedor externo;
- decisión adapter-only vs. cambio contractual versionado;
- checklist de identidad de instrumento, exchange, moneda, zona horaria, calendario, sesión,
  settlement, unidades, freshness, provenance y calidad;
- estrategia de symbol mapping y aislamiento del vendor;
- contract tests, replay y casos de degradación;
- criterio para crear conocimiento, Skill, Workflow y evals específicos del mercado;
- compatibilidad, migración, observabilidad y rollback;
- gates separados para datos, research, SHADOW, PAPER y LIVE.

### No objetivos

- elegir ahora un proveedor o broker argentino;
- implementar conectividad BYMA, CEDEARs, bonos o ejecución local;
- crear un framework universal de plugins;
- permitir que un agente publique contratos, active estrategias o despliegue integraciones sin
  aprobación;
- duplicar en GaleCore-AI cálculos que pertenecen a GaleCore.

### Entry gate

- GC-AI-0001 está `VALIDATED` o `CLOSED`;
- existe una solicitud concreta de segundo proveedor o mercado;
- están identificados al menos una fuente, un tipo de instrumento y un caso read-only;
- el product owner autoriza un work item de diseño, sin autorizar por ello PAPER/LIVE;
- se revisan las capabilities actuales antes de proponer abstracciones nuevas.

### Acceptance criteria

- [ ] Una solicitud concreta produce una clasificación de ownership y una matriz de impacto por
      componente.
- [ ] El diseño demuestra si puede reutilizar contratos existentes o justifica cambios aditivos o
      versionados.
- [ ] El adapter del proveedor no expone su modelo propietario como dominio canónico.
- [ ] Se documentan identidad, moneda, calendario, sesión, timestamps, unidades, provenance,
      freshness y quality flags aplicables.
- [ ] Existen contract tests y casos reproducibles para datos stale, faltantes, duplicados,
      inconsistentes y proveedor no disponible.
- [ ] GaleCore puede operar y degradar de forma segura sin GaleCore-AI.
- [ ] Toda actualización de GaleCore-AI se justifica por nueva semántica, no por el mero cambio de
      proveedor, e incluye evals cuando corresponda.
- [ ] El host y la UI distinguen mercado, moneda, fuente y calidad sin inferirlos desde texto libre.
- [ ] El rollout read-only se valida antes de habilitar mutaciones o acciones externas.
- [ ] Cualquier paso hacia SHADOW, PAPER o LIVE tiene work item, permisos, hard risk, aprobación y
      evidencia independientes.

### Preguntas abiertas

- ¿Cuál será el primer caso concreto: acciones locales, CEDEARs, bonos, macro argentino u otro?
- ¿La fuente inicial será sólo market data o también broker/execution?
- ¿Qué modelo canónico de instrumento y calendario ya puede reutilizarse?
- ¿El agente de desarrollo será una skill del host, un workflow de ingeniería o ambos?

---

## BL-004 — Historia point-in-time y datasets reproducibles de mercado

> **Destino (propuesta única, 05/10/2026):** U-46 → Después (backtest descartado 04/10). Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** diseñar después del cierre de GC-AI-0001 y antes de usar backtests como evidencia para
Strategy Development. La captura temprana puede abrirse como un incremento acotado cuando el
product owner defina universo, frecuencia, coste y retención.

**Origen:** conversación de producto del 2026-09-16 sobre ausencia de historia propia de opciones
y GEX, uso futuro en backtesting y diferencia respecto de fuentes históricas externas como FRED.

**Relación con el roadmap:** base de datos/evidencia para Phase 5 — Strategy Development. No
autoriza todavía un motor general de backtesting ni cambia el alcance read-only de Phase 3.

### Problema que resuelve

El GEX actual es un cálculo point-in-time construido con spot, cadena de opciones, Greeks live, OI
settled y reglas de cálculo. GaleCore conserva caches operacionales en memoria, pero no un historial
durable de esos snapshots. Guardar únicamente el agregado de `net_gex` permitiría graficar una
serie, pero no reproducir el cálculo, cambiar la metodología, auditar cobertura ni construir un
backtest confiable.

Las series macro externas tampoco son automáticamente point-in-time: algunos valores se revisan.
Un backtest debe distinguir el dato conocido en la fecha evaluada de la revisión disponible hoy.

### Objetivo

Construir en GaleCore una base histórica versionada que permita reconstruir qué información estaba
disponible en cada instante, recalcular derivados y generar datasets congelados y manifestados para
backtests reproducibles, sin trasladar market data autoritativo a GaleCore-AI.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE`.

Puntos de apoyo comprobados:

- `GexAnalysisResponse` ya contiene timestamp, cobertura, vencimientos y detalle por strike;
- `GexAnalysisHandler` produce un snapshot completo antes de colocarlo en su cache en memoria;
- `GammaExposureHandler` ya reúne chain, Greeks y OI en un único recorrido;
- `SkewSnapshotService` demuestra el patrón actual de captura periódica mediante
  `BackgroundService`;
- GaleCore ya cuenta con persistencia EF para metadata y estado operacional.

Primer incremento compatible: agregar un sink de snapshots detrás del resultado GEX completo y
capturar SPY con una cadencia acotada. Debe ser observacional, configurable y fail-open respecto de
la consulta live: una falla de persistencia histórica no cambia ni bloquea la respuesta GEX actual.
El endpoint, cálculo y cache existentes permanecen intactos.

Ese primer incremento sólo crea historia del resultado. La recomputación completa exige después
capturar inputs suficientes cerca de `GammaExposureHandler`; debe añadirse como evolución del sink,
no reescribiendo el motor GEX. El `FileSnapshotStore` de GaleCore-AI no se reutiliza como data lake:
es efímero, tiene TTL y cumple una frontera de assurance diferente.

La migración debe ser aditiva: versionar nuevos snapshots y manifests sin reinterpretar archivos o
resultados históricos. La selección de storage queda detrás de una interfaz hasta medir volumen y
coste con el vertical real.

**Invariante anti-rewrite:** persistir lo que el pipeline ya produce antes de introducir una
plataforma general de eventos, series temporales o backtesting.

### Dirección de diseño a validar

```text
proveedor
→ captura raw inmutable
→ normalización canónica point-in-time
→ derivados versionados (GEX, IV, skew, features)
→ DatasetManifest congelado
→ backtest reproducible
→ evidencia y métricas
```

Capas propuestas:

1. **Raw:** payload o evento recibido, comprimido, con source y timestamps; permite reprocesar.
2. **Normalized:** instrumentos, quotes, cadenas, OI, Greeks, spot y calendarios en contratos
   canónicos.
3. **Derived:** GEX por strike/vencimiento/agregado y otras métricas con versión de cálculo,
   parámetros y hash de inputs.
4. **Dataset:** selección inmutable de particiones, filtros y versiones usada por un experimento.

Todo registro temporal debe distinguir, cuando aplique:

- `effective_at`: cuándo representa el hecho en el mercado;
- `observed_at`: cuándo lo publicó o entregó la fuente;
- `ingested_at`: cuándo GaleCore lo recibió;
- fuente, calidad, cobertura, sesión y versión del contrato/cálculo.

Para opciones deben evaluarse como mínimo cadena e identidad contractual, expiración, strike,
call/put, spot, quote, IV/Greeks, OI y su fecha efectiva, cobertura y campos derivados. El diseño
debe evitar look-ahead, especialmente por el desfase de OI y por revisiones de datos macro.

### Alcance inicial sugerido para decidir

- un símbolo líquido, inicialmente SPY;
- conjunto explícito de vencimientos y strikes;
- snapshots en hitos de sesión o cadencia acotada, no tick history indiscriminado;
- raw + normalized suficientes para recalcular GEX;
- agregado GEX almacenado también para consulta rápida;
- catálogo y manifest de datasets;
- política explícita de retención, compresión, coste y licenciamiento.

La tecnología de almacenamiento queda abierta. Una alternativa a evaluar es separar metadata y
catálogo transaccional de archivos columnares particionados para los datos voluminosos; no se
aprueba todavía PostgreSQL, object storage, Parquet ni un servicio concreto.

### No objetivos

- afirmar que el historial comienza antes de la primera captura real;
- fabricar datos históricos de opciones o reconstruirlos con información futura;
- conservar todos los ticks y símbolos sin justificar coste y uso;
- tratar el valor agregado de GEX como sustituto de sus inputs;
- almacenar market data autoritativo en GaleCore-AI;
- considerar un backtest reproducible como prueba de rentabilidad futura.

### Entry gate

- GC-AI-0001 está `VALIDATED` o `CLOSED`;
- se define el primer caso de backtest que consumirá la historia;
- se acuerdan universo, frecuencia, campos mínimos, retención y presupuesto;
- se verifican derechos de almacenamiento y reutilización del proveedor;
- se documenta la semántica temporal de OI, Greeks, quotes y cualquier serie revisable.

### Acceptance criteria

- [ ] Un snapshot conserva inputs suficientes para recalcular la versión original y una versión
      posterior de GEX sin consultar datos live.
- [ ] Raw, normalized, derived y dataset manifest tienen identidad, schema version y hashes o
      referencias de integridad reproducibles.
- [ ] Effective, observed e ingested time se distinguen y se prueban con casos de desfase.
- [ ] La cobertura y los datos faltantes se conservan; no se convierten silenciosamente en cero.
- [ ] El cálculo derivado registra versión, parámetros y unidades.
- [ ] Un dataset congelado puede reabrirse y producir los mismos inputs de backtest.
- [ ] Las series macro revisables usan vintages point-in-time o declaran explícitamente la
      limitación.
- [ ] Existen políticas de retención, particionado, compresión, borrado y coste medible.
- [ ] Se verifican licencias y restricciones de persistencia/redistribución del proveedor.
- [ ] GaleCore-AI recibe facts/datasets por contratos y no se convierte en data lake.

### Preguntas abiertas

- ¿Qué decisión concreta queremos investigar primero con la historia de GEX?
- ¿Qué frecuencia aporta señal: apertura/cierre, eventos, intervalos o combinación?
- ¿Conviene almacenar todo el chain snapshot o una banda explícita con cobertura verificable?
- ¿Qué historia puede comprarse/importarse para reducir el cold start sin mezclar metodologías?
- ¿Qué storage y coste son aceptables para opciones?

---

## BL-005 — Dashboards declarativos y artifacts interactivos en vivo

**Addendum 2026-10-23 — Mercado / Gamma: muros frente a máximos de las barras (owner, captura tras WS-0057 B):**
dejar para revisar, sin implementar ahora. En la captura del owner, Call Wall 770 y Put Wall 758
caen sobre barras pequeñas mientras una barra put alrededor de 767 domina el perfil, con spot 758,86.
El front dibuja GEX bruto por lado; el backend selecciona Call Wall sólo entre strikes sobre spot
con net GEX positivo y Put Wall sólo bajo spot con net GEX negativo. Por eso no necesariamente
coinciden con las barras más largas. Referencias: GaleCore
`source/galecore-monitor/src/components/chart/GexBarsPanel.tsx` y
`source/galecore-datafeed/DataFeed.Application/App/GammaExposure/GammaExposureHandler.cs`,
`SelectCallWall` / `SelectPutWall`. La consulta posterior tiene otra foto de mercado; no reconstruye la captura.

**Target:** GaleCore, monitor y definición compartida de muros si se decide cambiarla.
**A revisar:** distinguir visualmente máximo GEX por lado y muro filtrado; decidir nombres, ayudas
y qué niveles deben marcarse. La propuesta de mostrar ambos queda pendiente, no aprobada.
**Entrada:** cuando el owner retome este BL y decida el criterio.
**Aceptación:** cada línea se explica con los mismos datos y alcance del perfil; si representa el
máximo de un lado, coincide con su barra máxima; si aplica filtros, los explicita y usa un nombre
distinguible. Evaluar impacto sobre RPF antes de cambiar el cálculo compartido. No cambiar reglas
ni cálculos operativos como parte de un ajuste meramente visual.

> **Destino (propuesta única, 05/10/2026):** U-52, U-56, U-57 → P1-10 · U-53, U-58 → Después · skill «armar tablero»: Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** después de estabilizar capabilities read-only y sus contratos. Puede explorarse en
Phase 4 como experiencia de análisis; controles operacionales requieren gates posteriores.

**Origen:** conversación de producto del 2026-09-16 sobre crear y modificar dashboards mediante
lenguaje natural —por ejemplo agregar GEX, reorganizar paneles o cambiar estilos— manteniendo datos
en tiempo real.

**Relación con el roadmap:** experiencia transversal de host/Monitor. Complementa, pero no
reemplaza, Skills, capabilities, assurance ni las fases de Strategy Development y ejecución.

### Problema que resuelve

El Monitor actual tiene pantallas y componentes codificados de forma fija. Crear cada combinación
de seguimiento requiere desarrollo frontend, aunque muchos pedidos del usuario son composiciones
seguras de widgets y fuentes ya existentes.

Permitir que el modelo genere JavaScript o React arbitrario en producción mezclaría presentación,
permisos y ejecución, dificultaría seguridad, compatibilidad y reproducción.

### Objetivo

Permitir que el usuario cree, modifique, guarde y comparta artifacts visuales en vivo mediante chat,
voz o edición directa, usando una especificación declarativa validada y un registry de widgets y
data bindings aprobados.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_INCREMENTAL` una vez estabilizadas las capabilities read-only.

Puntos de apoyo comprobados:

- Monitor ya tiene componentes reutilizables de GEX, posiciones, riesgo y estrategias;
- Zustand separa stores de GEX, mercado, cuenta y configuración;
- `useMarketSocket` centraliza la conexión live y expone suscripciones por símbolo/leg;
- las pantallas actuales ya manejan estados de conexión, snapshots y fallback de datos.

Primer incremento compatible: agregar una ruta experimental `Dashboard Lab` que renderice un
`DashboardSpec` escrito manualmente con dos widgets existentes, por ejemplo GEX y riesgo de
portfolio. Los widgets se adaptan mediante wrappers pequeños; las páginas fijas continúan siendo el
camino productivo. Después de demostrar equivalencia, se agrega edición visual y recién luego
patches conversacionales.

El refactor admisible es extraer props o adapters de componentes hoy acoplados a una página/store.
No se reemplazan en bloque `App`, navegación, Zustand ni SignalR. Las suscripciones de widgets deben
reutilizar el socket central y reference counting/budgets, no abrir una conexión por widget. Los
specs se versionan de forma aditiva y un fallo del dashboard no afecta las pantallas operacionales.

**Invariante anti-rewrite:** el renderer compone componentes y data bindings existentes; no crea
una segunda UI completa ni introduce código arbitrario generado por el modelo.

### Dirección de diseño a validar

```text
“agregame GEX y riesgo de portfolio”
→ DashboardIntent
→ patch de DashboardSpec
→ validación de schema, permisos y recursos
→ preview + undo/redo
→ renderer de widgets registrados
→ bindings a REST/stream capabilities
```

Un `DashboardSpec` futuro podría describir:

- layout responsive, tabs y grupos;
- widget type y versión;
- capability/data binding, símbolo, timeframe y refresh policy;
- transformaciones presentacionales permitidas;
- formato, color, tipografía y alertas visuales;
- estado de filtros y vínculos entre widgets;
- autor, versión, permisos, timestamps y provenance.

El modelo propone operaciones declarativas como `add_widget`, `move_widget`, `bind_data` o
`set_style`. No ejecuta código arbitrario ni obtiene más permisos que el usuario. Los datos live
continúan llegando desde las capabilities y canales de streaming de GaleCore.

### Alcance propuesto

- schema versionado de dashboard/artifact;
- registry de widgets compatibles y sus contratos de props/datos;
- renderer determinístico;
- edición conversacional y visual sobre el mismo spec;
- preview, diff, undo/redo, historial y rollback;
- persistencia por usuario/workspace, plantillas y sharing con permisos;
- budgets de suscripciones, frecuencia y volumen;
- estados loading/stale/disconnected/error visibles;
- exportación/importación segura del spec;
- separación entre widgets read-only y controles con side effects.

### No objetivos

- ejecutar HTML, JavaScript, SQL o React arbitrario generado por el modelo;
- convertir el dashboard en fuente de verdad financiera;
- ocultar timestamps, calidad, mercado, moneda o provenance por motivos visuales;
- permitir que una personalización de UI evite approval, hard risk o autorización;
- prometer inicialmente cualquier widget o composición imaginable.

### Entry gate

- las capabilities read-only que alimentarán el primer dashboard son estables y versionadas;
- existe al menos un dashboard fijo real que pueda representarse como spec sin pérdida material;
- se define el primer conjunto pequeño de widgets registrados;
- están resueltos autenticación, autorización y límites de suscripción del streaming;
- el product owner aprueba un prototipo separado de los controles PAPER/LIVE.

### Acceptance criteria

- [ ] El mismo `DashboardSpec` produce una vista equivalente después de guardar y recargar.
- [ ] Una instrucción conversacional genera un patch visible y reversible, no código ejecutable.
- [ ] Sólo pueden usarse widgets, data bindings y transformaciones registrados.
- [ ] Cada widget live muestra estado de conexión, freshness, source y errores relevantes.
- [ ] El sistema impone permisos y budgets de suscripción independientemente del modelo.
- [ ] Cambios de estilo no alteran units, valores, provenance ni significado financiero.
- [ ] Specs incompatibles se migran o rechazan explícitamente por versión.
- [ ] Undo/redo, historial y rollback conservan autor y diff.
- [ ] Un widget operacional conserva confirmación, idempotencia, autorización y hard risk de
      GaleCore; el spec no puede relajarlos.
- [ ] El dashboard degrada de forma comprensible cuando GaleCore o el streaming no están
      disponibles.

### Preguntas abiertas

- ¿El artifact vive dentro de Monitor o en un workspace de host separado?
- ¿Qué cinco widgets forman el primer registry útil?
- ¿Los specs son personales, compartidos por equipo o ambos?
- ¿Qué cambios se aplican inmediatamente y cuáles requieren preview/confirmación?
- ¿Hasta dónde se permiten fórmulas visuales sin crear una segunda capa de cálculo financiero?

**Addendum 2026-09-28 — owner, a partir de la vista práctica de GC-AI-0010:** «estaría bueno que por cada estrategia uno
pueda generar este nivel de informes en la misma interfaz, y con el host o el chat desde la interfaz ir iterándolo
(agregando, mejorando, sacando)… un breve dashboard especial para cada estrategia». Primer caso concreto de este BL:
un dashboard por estrategia con la estructura ya validada por el owner (números clave, «qué mirar», posiciones y salidas,
calendario posiciones × eventos, precio contra strikes, contexto de tasas/volatilidad, faltantes; registro con fuentes al
pie). Referencia visual: https://claude.ai/artifact/G7L8oniVGHvQfFupAQzS8R. Criterios del owner: tablas y gráficos
primero, texto mínimo. Costo: la actualización de números debe ser determinista (plantilla + datos de la API de GaleCore
y de `knowledge/`), sin modelo; el modelo sólo al iterar la plantilla o al escribir interpretación opcional. Responde la
primera pregunta abierta con una recomendación: vivir en el monitor de GaleCore (lee GaleCore local en vivo; un artifact
de claude.ai no alcanza `localhost`). Iterarlo con un chat dentro de la interfaz depende del «host propio», fuera del
plan. Dentro de la secuencia activa sólo entra la vista generada por script de la skill del paso 3 y del reporte del
paso 4 (roadmap §4); actualizarla por la tarea programada requiere ampliar el scheduler (hoy sólo `strategy_followup`).

### Addendum 2026-09-30 — guía para armar tableros (idea, sin prioridad)

Aclaración del owner: no pide un sistema para crear paneles desde el chat. Hoy ya se puede editar el front de GaleCore
con Claude Code. La idea es **abaratar y agilizar** ese proceso con una skill de «armar un tablero» que:
- parta de los datos que ya están declarados (mapa de fuentes, API de GaleCore);
- oriente sobre qué conviene (gráfico, tabla o número suelto, y qué tipo de gráfico);
- discuta el para qué, antes de construir.

Así se gastan menos tokens por tablero y el resultado es más consistente. **No se prioriza:** queda como idea. El owner
prioriza lo que lo haga mejor trader y más rentable, empezando por los agentes especializados (roadmap §4, Parte 2).


### Addendum 2026-09-30 — el front como interfaz de configuración y conocimiento; el host en la interfaz

Idea del owner (sólo local por ahora): que el monitor muestre también lo de GaleCore-AI:
- perfil;
- skills y sus versiones;
- análisis guardados;
- feedback pendiente;
- estrategias como proyecto (addendum de BL-007).

El patrón existe: el adaptador local de registros + la pestaña Inteligencia (GC-0001). Primero **sólo lectura**; editar
desde la interfaz pasa por los mismos comandos versionados del CLI, nunca por un segundo camino. «Compartido» entre
personas depende de BL-008 (hoy `knowledge/` es local de cada uno). Toca el monitor de GaleCore: se coordina con quien lo
lleva (rama + paquete, como GC-0005).

**Meta final del owner:** que el host viva en la interfaz. Opciones y costo:
- terminal de Claude Code embebida, local, con el plan: bajo;
- chat propio con el SDK de agentes: medio-alto; en producción con varios usuarios, API pagada por uso;
- host completo en la nube: alto.

Recomendación: primero las vistas, después el host. Sin prioridad en el plan.

### Addendum 2026-10-03 — propuesta de front integral para trading y GaleCore-AI

**Origen:** el owner pide una propuesta completa para una web con chat, configuración y memoria de IA,
gráficos interactivos, estrategias SHADOW/LIVE, métricas de pruebas y cartera, agentes y sus flows.
Usa TradingView para precios y Tastytrade para operar; tiene poco tiempo y prioriza cruces de información.

Propuesta para analizar: [Front integral de GaleCore](../../../roadmap/proposals/FRONT-GALECORE-INTEGRAL.md).
**Clasificación:** `BACKLOG_CANDIDATE`, `ALIGNED_WITH_PREREQUISITE`; extiende este BL y relaciona BL-007/BL-008.
La UI reutiliza monitor, Settings/space, métricas y eventos SHADOW y capacidades de GaleCore-AI.
Chat integrado necesita un host/proveedor comprobado; flows necesitan instrumentación real; performance
de cartera requiere historia/flujos/costos; LIVE gestionado requiere órdenes y reconciliación.
Primer vertical sugerido: atención diaria → detalle de estrategia/instancia → métricas y descartes reales;
prueba temprana y separada de un pedido desde el chat integrado. Borrador, sin fechas ni prioridad aprobadas.
Preserva identidad de versiones, aislamiento de cuentas, permisos y separación de SHADOW/cuenta real/LIVE.
No se cambia el roadmap, el item activo ni se autoriza implementación o ejecución financiera.

### Addendum 2026-10-13 — hallazgos del owner en el watchlist

**Origen y evidencia:** reporte del owner mientras usa el front; pendiente de reproducción independiente.
**Target:** monitor de GaleCore, trabajo local. Dos pendientes:

- Con el watchlist abierto no se puede escribir en la caja de texto. Debe permitir escribir y enviar un mensaje con el watchlist abierto.
- Durante el cierre de mercado el watchlist muestra `-`. Debe mostrar el último precio disponible, con la fecha del dato y su hora si la fuente la informa; si no hay dato disponible, indicarlo explícitamente.

**Estado:** el owner pidió corregirlos ahora; implementación y evidencia en [GC-0013](../../../GaleCore/docs/engineering/work-items/GC-0013-watchlist-foco-ultimo-precio.md). Este addendum queda como procedencia; el seguimiento vive en ese work item.

### Addendum 2026-10-21 — vistas del chat que piden renderer nuevo (WS-0057 G, sin prioridad)

Del caso tecnológicas (`docs/engineering/evidence/2026-10-21-revision-respuesta-tecnologicas.md` del workspace). WS-0057 G
resolvió lo que el chat ya tenía (tablas, color, scroll, enlaces a archivos, criterio en el núcleo y la skill). Quedan,
y sirven para más de un tipo de pedido: (1) gráficos chicos de precio con medias y volumen por símbolo, con fecha común
y niveles (empresas, ETF, seguimiento técnico); (2) dispersión de dos métricas por grupo, que marque denominadores
negativos y períodos incompatibles (comparaciones y selección); (3) eventos próximos como línea de tiempo en el chat
(calendario, cartera, balances); (4) detalle desplegable dentro de la respuesta; (5) CMF y otros indicadores de
volumen como cálculo de GaleCore con parámetros, período y fuente (hoy sólo es un script del caso).

---

## BL-006 — Federación MCP, trust y routing de tools externas

> **Destino (propuesta única, 05/10/2026):** U-61 → Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** design checkpoint después del cierre de GC-AI-0001, al validar el primer host que no
pueda consumir directamente los assets y adapters locales o al incorporar el primer MCP externo.

**Origen:** conversación de producto del 2026-09-16 sobre cómo conectar desde un host o ChatGPT
Work a GaleCore y GaleCore-AI, y qué ocurre cuando se agrega un MCP que no pertenece a GaleCore.

**Relación con la arquitectura:** desarrolla las decisiones abiertas de v5 sobre interfaz externa
de assurance, provenance y packaging de Work. No cambia la regla de que MCP es transporte y no
ownership, Skill, metodología ni garantía de confianza.

### Problema que resuelve

GaleCore ya proyecta algunas capabilities mediante un servidor MCP. GaleCore-AI dispone de un core
de preparación y aceptación/assurance con adapter CLI, pero no de un servidor MCP. La arquitectura
todavía no define si un host futuro se conecta a dos endpoints, si GaleCore-AI expone únicamente
assurance, ni cómo se clasifican datos y acciones provenientes de servidores MCP externos.

Sin una política explícita, un MCP externo podría confundirse con una fuente autoritativa de
GaleCore, saltar contracts o risk gates, ampliar permisos del agente, introducir contenido no
confiable o convertir a GaleCore-AI en un proxy general innecesario.

### Objetivo

Definir una federación de tools y resources donde el host pueda descubrir GaleCore, GaleCore-AI y
MCPs externos, manteniendo identidad de origen, contracts, allowlists, provenance, permisos y
límites de side effects en cada llamada.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE` por depender del host real y su mecanismo de
autenticación/MCP.

Puntos de apoyo comprobados:

- GaleCore ya registra un servidor MCP HTTP y sus tools reutilizan los mismos handlers MediatR que
  otros transportes;
- GaleCore-AI separa los application services `prepare_gex_snapshot` y
  `accept_gex_interpretation` del adapter CLI;
- `CapabilityRegistry`, preflight y las clases semánticas ya ofrecen una base para allowlists;
- trace, provenance y `EvidenceRef` ya existen para el vertical actual.

Primer incremento compatible: mantener GaleCore MCP y CLI sin cambios, elegir un único host y
envolver `prepare/accept` con un adapter MCP delgado sólo si ese host lo necesita. El E2E debe
compararse con el CLI para probar que ambos transportes ejercitan los mismos services, validators y
snapshots. La integración de un MCP externo comienza con una sola tool `PURE_QUERY` y provenance no
autoritativo.

El refactor admisible es extender metadata de capability/trace con server, tool y trust, además de
configurar routing en el adapter del host. No se duplica el core, no se mueve el agent loop al MCP y
no se convierte GaleCore-AI en gateway. Las descripciones actuales de tools GaleCore que mencionan
DXLink/Tastytrade pueden aislarse gradualmente junto con BL-003 si aparece otro provider; BL-006 no
las reescribe por anticipado.

**Invariante anti-rewrite:** CLI, import Python, REST y MCP siguen siendo adapters reemplazables
sobre los mismos application services y contracts.

### Topología de referencia a validar

```text
                            ┌→ GaleCore MCP
User → Host / Work → Router ├→ GaleCore-AI assurance MCP (opcional)
                            └→ External MCPs permitidos
```

Responsabilidades propuestas:

- **GaleCore MCP:** facts y cálculos autoritativos; estado y acciones sólo con autenticación,
  autorización, idempotencia, revalidación, approval y hard risk según su clase.
- **GaleCore-AI MCP opcional:** descubrir assets compatibles y exponer operaciones acotadas como
  preparar un contexto y validar/aceptar un output. No ejecuta el modelo del host, no guarda
  credenciales de broker y no reemplaza GaleCore.
- **MCP externo:** aporta conocimiento, documentos, datos o tools de terceros dentro de un trust
  explícito. No obtiene autoridad operacional por estar conectado.
- **Host:** mantiene la conversación y selecciona tools dentro de las allowlists efectivas; no
  convierte resultados externos en hechos verificados por sí solo.

El patrón preferido a evaluar es conexión directa del host a cada servidor con contratos claros.
GaleCore-AI no debe convertirse por defecto en gateway o proxy de todas las capabilities de
GaleCore. Un gateway unificado sólo se justificaría por una necesidad concreta de despliegue,
seguridad o compatibilidad del host.

### Clasificación propuesta de MCPs externos

1. **Knowledge/research:** noticias, papers, documentos o calendarios. Pueden alimentar una
   interpretación con cita, origen y timestamp, pero su contenido es no confiable hasta aplicar la
   política de evidencia correspondiente.
2. **Market/financial data:** si el dato será autoritativo, reproducible o usado por riesgo y
   ejecución, debe normalizarse o verificarse mediante una integración controlada de GaleCore. Una
   lectura directa del host permanece externa/no verificada.
3. **Compute:** puede producir evidencia auxiliar, pero no sustituye un cálculo canónico de
   GaleCore sin contrato, versionado y validación.
4. **State mutation/external action:** no puede saltar autorización. Trading, broker, órdenes,
   posiciones y switches operacionales deben pasar por GaleCore. Otros side effects requieren una
   policy explícita del host y aprobación proporcional al riesgo.

Los nombres definitivos de niveles de trust quedan por diseñar. Hasta que exista verificación
independiente, el output entregado por el host no debe etiquetarse `GALECORE_VERIFIED`.

### Alcance propuesto

- inventario y namespacing de servidores, tools y resources;
- identidad de server/tool, versión de schema y origen por llamada;
- allowlists por AgentDefinition, Skill, usuario, environment y clase de capability;
- clasificación `PURE_QUERY | COMPUTE | STATE_MUTATION | EXTERNAL_ACTION` también para tools
  externas;
- autenticación y ownership de credenciales fuera del core de GaleCore-AI;
- timeouts, retries, rate limits, budgets, cancelación e idempotencia;
- provenance y EvidenceRef para resultados externos;
- aislamiento de contenido no confiable y defensas contra instrucciones embebidas en tool output;
- trace del routing, argumentos saneados, resultado, error y decisión de trust;
- comparación E2E entre dual-MCP, adapter HTTP/CLI y un gateway sólo si un host lo requiere;
- mecanismo concreto y soportado para ChatGPT Work antes de comprometer packaging.

### No objetivos

- registrar automáticamente cualquier MCP disponible en internet;
- tratar la descripción de una tool como prueba de seguridad o calidad;
- duplicar todas las tools de GaleCore dentro de GaleCore-AI;
- permitir acceso del modelo a secretos o credenciales de broker;
- marcar datos externos como `GALECORE_VERIFIED` sin verificación real;
- habilitar mutaciones o acciones por el solo hecho de que un servidor MCP las exponga.

### Entry gate

- GC-AI-0001 está `VALIDATED` o `CLOSED`;
- existe un host objetivo concreto y se conocen sus mecanismos reales de MCP/auth;
- se elige un MCP externo o caso de assurance concreto para el vertical;
- se documentan datos, permisos, credenciales y side effects requeridos;
- el product owner aprueba un work item acotado, inicialmente read-only cuando sea posible.

### Acceptance criteria

- [ ] Cada tool invocada conserva server, tool, versión, clase de capability y provenance en el
      trace.
- [ ] Un resultado externo no puede convertirse silenciosamente en fact autoritativo de GaleCore.
- [ ] Las allowlists se aplican fuera de la obediencia del modelo y el agente no puede ampliar sus
      propias capabilities.
- [ ] El output de una tool externa se trata como contenido no confiable y no puede modificar
      instrucciones, permisos ni políticas.
- [ ] Las credenciales pertenecen al host, GaleCore o al adapter autorizado; nunca al core
      cognitivo ni al prompt.
- [ ] `STATE_MUTATION` y `EXTERNAL_ACTION` conservan idempotencia, autorización, approval y
      revalidación según su riesgo.
- [ ] El MCP opcional de GaleCore-AI, si se implementa, envuelve los mismos application services y
      validators usados por CLI/import, sin crear otro core.
- [ ] El host puede reemplazarse sin reescribir contracts, assets o assurance.
- [ ] Existe un E2E reproducible del vertical elegido con casos de timeout, schema inválido,
      provenance insuficiente, tool no permitida y contenido adversarial.
- [ ] La integración con Work se declara implementada sólo después de probar el mecanismo real
      soportado por ese host.

### Preguntas abiertas

- ¿El primer MCP de GaleCore-AI debe exponer sólo `prepare/accept` o también assets como resources?
- ¿El host objetivo admite múltiples servidores MCP con autenticación independiente?
- ¿Qué fuentes externas pueden ser evidencia auxiliar y cuáles deben incorporarse a GaleCore?
- ¿Hace falta un gateway/BFF para Work o alcanza una conexión dual?
- ¿Cómo se revocan, versionan y auditan permisos de tools externas?

**Addendum 2026-09-24 — conversación con el owner sobre MCPs de brokers y datos:**

*Dicho por el owner (24/09):*

- El host objetivo es Claude Code; como mucho, sesiones de Claude lanzadas desde una interfaz.
  Esto responde en parte el entry gate "existe un host objetivo concreto".
- El tema se queda en este ítem y **fuera de I3**. I5 es el **primer caso propuesto**, no un
  compromiso.
- Cuando se aborde, el primer paso es acotado: **un solo broker, leer posiciones y compararlas
  contra la cuenta**. Antes de eso no se construye una plataforma de conectores ni una interfaz
  propia.

*Regla vigente (no es propuesta):* las órdenes y el control operativo pasan por GaleCore (clase 4
de arriba). Que un broker exponga tools en el host no prueba que funcionen ni autoriza usarlas.

*Propuestas (mías, sin aprobar) — lo que queda por diseñar y probar:*

- Cómo se permiten las lecturas externas: el análisis asistido (cartera, macro, investigación)
  podría usar un MCP conectado guardando en `knowledge/` server, tool, timestamp y el valor tal
  como vino, porque no se puede volver a consultar igual. Lo que decide o ejecuta sin IA sigue
  saliendo sólo de GaleCore.
- Cómo se bloquean técnicamente las escrituras: en los permisos del host, sin depender de lo que
  obedezca el modelo. El mecanismo concreto está sin elegir ni probar.
- Un dato de MCP pasa a adapter de GaleCore (`BL-003`) cuando lo necesitan el runtime o el riesgo,
  o cuando se usa seguido y hace falta reproducirlo.
- El opt-in por usuario lo darían los conectores de la cuenta de cada usuario en el host. Si una
  interfaz propia lanzara sesiones, pasaría la configuración MCP de cada usuario; la custodia de
  tokens va a `BL-008`.

*Verificado y no verificado:*

- **Observado:** en una sesión de Claude Code (extensión de VS Code, 24/09) se ven tools con
  prefijo `mcp__claude_ai_IoL__*` y `mcp__claude_ai_Interactive_Brokers_IBKR__*`. Entre los nombres
  hay tools que escriben: IoL `place_order`, `cancel_order`, `place_caucion`, `subscribe_fci`,
  `redeem_fci` y `buy_ggal_at_50_cents` (no se sabe qué hace); IBKR `create_order_instruction`.
  AlphaAdvantage, Daloopa y LSEG aparecen como servidores que piden autenticación.
- **No verificado:** que alguna de esas tools responda desde Claude Code (no se llamó ninguna); que
  los conectores de claude.ai funcionen en Claude Code igual que en claude.ai; que los datos
  coincidan con la cuenta; qué frescura y límites tienen; que las tools que escriben estén o
  puedan quedar bloqueadas por permisos del host. **Hoy no hay ningún bloqueo configurado ni
  probado.**

---

**Addendum de BL-006, 2026-10-13 — routing MCP de brokers vs GaleCore decidido:** el owner aprobó el criterio
(`docs/decisions/D-0002-mcp-de-brokers-vs-galecore.md`): se elige por de quién es el dato, no por liviano/pesado. Mercado
y cálculos por GaleCore; cuenta real por MCP sólo en lectura mientras GaleCore no la tenga; lo repetido lo incorpora
GaleCore; ninguna orden desde el chat. Queda abierto el bloqueo técnico de escrituras en el host.

---

**Addendum de BL-006, 2026-09-26 — primer caso externo de análisis propuesto:**

El owner necesita demostrar asistencia para estrategias con contexto de mercado, memoria y
retroalimentación; mencionó FRED, Alpha Vantage y SEC EDGAR como fuentes. El régimen actual sólo
consulta GEX, skew, VIX y VVIX. El host puede consultar una fuente externa directamente para análisis
asistido; no necesita esperar a que GaleCore la exponga. `ALIGNED_WITH_PREREQUISITE`: reutilizar
research/knowledge y catálogo; falta verificar acceso real y registrar el recorrido. El proveedor
FRED interno de GaleCore no integra por sí solo una capacidad macro en GaleCore-AI.

La propuesta de secuencia vive en `roadmap/README.md` del workspace, §4 «Corrección propuesta para
el entregable al partner (26/09/2026)», con el hallazgo en GC-AI-0006: análisis SPY + FRED antes del
despliegue completo de I4, sin esperar al caso de broker de I5. Es propuesta, no cambio aprobado de
estado o prioridad. MCP o adapter API se elige por acceso probado; no hay una tool FRED callable
verificada en esta sesión. No implica que FRED cubra consenso, geopolítica o toda explicación de
precios. Riesgo y ejecución automáticos conservan la autoridad de GaleCore.

---

## BL-007 — Portfolio de estrategias, adecuación contextual y asignación adaptativa

> **Destino (propuesta única, 05/10/2026):** estrategia como proyecto resuelta (GC-AI-0026, U-29) · 9 mejoras de `strategy_design` (U-21…U-24, U-30) → P1-06 · «qué mueve hoy» (U-03) → P1-05 · «tengo 5.000 USD» (U-34, U-35) → P1-04 · multiinstancia (U-27) → P1-07 · políticas automáticas (U-63) → Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** diseño durante Phase 5 — Strategy Development; ranking read-only y SHADOW antes de
Phase 6. Activación automática, PAPER y LIVE requieren gates posteriores independientes.

**Origen:** conversación de producto del 2026-09-16 sobre cómo validar edge, administrar múltiples
estrategias y utilizar o activar las que mejor correspondan al contexto macro, financiero, de
noticias, eventos, expectativas, valuación y portfolio.

**Relación con el roadmap:** extiende Strategy Quality y Portfolio Fit desde una estrategia aislada
hacia un portfolio de estrategias. Se apoya en Phase 5 para evidencia/StrategyProposal, Phase 6 para
propuestas controladas y Phase 7 para PAPER/LIVE. No convierte un análisis narrativo en autorización.

### Problema que resuelve

Una estrategia puede tener evidencia de edge y aun así no ser adecuada para el contexto actual o
para un portfolio que ya concentra riesgos similares. Con varias estrategias aparecen decisiones
diferentes: cuáles están desplegadas, cuáles son elegibles, cuáles pueden abrir riesgo nuevo, qué
capital/risk budget recibe cada una y cómo se gestionan posiciones existentes cuando cambia el
contexto.

Un único agente que produzca un régimen general y encienda estrategias directamente sería difícil
de auditar, propenso a churn y contrario a la separación entre interpretación, policy,
autorización y ejecución.

### Objetivo

Construir un control plane de portfolio de estrategias que combine evidencia histórica y reciente,
contexto multidimensional, adecuación por estrategia, correlación y riesgo de portfolio para
producir decisiones reproducibles de elegibilidad y asignación, inicialmente como recomendación y
después bajo políticas de automatización explícitamente aprobadas.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_NEW_FOUNDATION` con prerrequisitos explícitos.

Puntos de apoyo comprobados:

- `StrategySpec` ya define reglas, gates, límites y modos elegibles de forma inmutable/versionada;
- `StrategyDeployment` y `StrategyInstance` separan contrato, despliegue y estado operativo;
- `MetricResolver` y `GenericGateEvaluator` resuelven métricas y producen `NO_TRADE` de forma
  determinística;
- `ShadowRiskValidator`, switches, evaluation logs y operational events proporcionan límites y
  trazabilidad iniciales;
- GaleCore-AI ya separa Strategy Quality de Portfolio Fit en el caso de uso E2E.

La fundación nueva necesaria es el nivel portfolio: contexto versionado, evaluación comparable de
adecuación, correlación entre estrategias, risk budgets y un plan de asignación. No existe hoy un
allocator ni un contrato de context/fitness. Además, el runtime conserva múltiples instancias en su
store pero su acceso `ActiveInstance()` selecciona una sola; multi-strategy real debe validarse en
SHADOW antes de cualquier automatización.

Primer incremento compatible:

1. dos `StrategySpec` SHADOW versionadas, sin ejecución simultánea automática;
2. un `MarketContextSnapshot` pequeño con facts determinísticos ya disponibles;
3. una matriz read-only que muestre hard eligibility, context fit, evidencia y riesgo compartido;
4. una recomendación explicada de `preferir | mantener | no habilitar`, sin cambiar switches;
5. comparación retrospectiva y registro de decisiones antes de introducir allocation o activation.

Después puede agregarse un orchestrator determinístico en GaleCore que evalúe varias instancias y
produzca un `AllocationPlan`; GaleCore-AI aporta assessments y explicaciones estructuradas. Los
nombres de contratos son propuestas hasta el design checkpoint.

**Invariante anti-rewrite:** extender StrategySpec/Deployment/Instance y los evaluators actuales;
no reemplazar cada estrategia por un agente ni crear un segundo trading runtime en GaleCore-AI.

### Modelo estructural a validar

```text
Datos y eventos
→ Context specialists / workflows
→ MarketContextSnapshot multidimensional
→ Strategy eligibility (hard gates, GaleCore)
→ StrategyFitnessAssessment (contexto + evidencia, GaleCore-AI)
→ Portfolio optimizer/policy (GaleCore)
→ AllocationPlan / StrategyActivationProposal
→ approval o policy preaprobada
→ revalidación GaleCore
→ StrategyInstances
```

No usar un único label `bullish | neutral | bearish` como verdad universal. El contexto debería
preservar dimensiones independientes, por ejemplo crecimiento, inflación, liquidez, volatilidad,
correlación, crédito, valuación, positioning y riesgo de eventos, cada una con horizonte,
freshness, confidence y evidencia.

Especialistas futuros pueden cubrir macro, noticias/eventos, macro-finance, valuación,
microestructura, volatilidad y portfolio. Pueden ser Skills/Workflows ejecutados por un mismo host o
AgentDefinitions separadas sólo cuando la responsabilidad y los evals realmente lo justifiquen.

### Objetos conceptuales propuestos

- `MarketContextSnapshot`: facts e interpretaciones contextuales versionadas por horizonte;
- `StrategyEdgeEvidence`: evidencia a favor/en contra, estabilidad y límites del supuesto edge;
- `StrategyApplicabilityProfile`: condiciones donde la estrategia pretende funcionar o abstenerse;
- `StrategyFitnessAssessment`: adecuación contextual explicada, con incertidumbre y evidencia;
- `EligibilityResult`: resultado determinístico de data quality, gates, permisos y readiness;
- `AllocationPlan`: risk budget/capital propuesto por estrategia y restricciones de portfolio;
- `StrategyActivationProposal`: cambio operativo propuesto, todavía no autorizado;
- `StrategyPortfolioState`: deployments, instances, allocations, posiciones y decisiones vigentes.

Estos objetos no deben colapsarse en un score opaco. Hard eligibility, estimación de edge,
portfolio fit, asignación y autorización son decisiones distintas.

### Validación de edge

El edge no es un booleano permanente. Su evidencia debe contemplar, según la estrategia:

- hipótesis económica y mecanismo plausible;
- dataset point-in-time y prevención de leakage/look-ahead;
- costos, slippage, liquidez y capacidad;
- separación train/validation/out-of-sample y walk-forward;
- sensibilidad a parámetros y estabilidad por subperiodos/regímenes;
- benchmarks y costo de oportunidad;
- correlación y marginal contribution to risk frente al portfolio;
- SHADOW/PAPER y divergencia entre comportamiento esperado y observado;
- decay, drift y criterios explícitos de suspensión/revisión.

La selección entre muchas estrategias también debe evaluarse fuera de muestra: optimizar el selector
contra los mismos datos de las estrategias produciría meta-overfitting.

### Niveles de automatización

1. **Advisory:** matriz y recomendación; el humano cambia estado/asignación.
2. **Supervised:** el sistema crea propuestas; el humano aprueba cada cambio.
3. **Policy automation:** una policy previamente aprobada permite cambios dentro de límites,
   cooldowns y modos definidos; GaleCore revalida y registra.
4. **LIVE autonomy:** diferida hasta P-LIVE, seguridad, reconciliación y evidencia suficiente.

Desplegada, habilitada, autorizada para riesgo nuevo y actualmente con posiciones son propiedades
distintas. Pausar nuevas entradas no debe abandonar la gestión de posiciones existentes.

### Ownership propuesto

| Componente | Responsabilidad |
|---|---|
| GaleCore | Facts, métricas, hard gates, estado de instances, portfolio risk, allocator/policy, autorización y ejecución |
| GaleCore-AI | Metodologías de research, context synthesis, edge assessment, fitness explanation, assurance y evals |
| Host | Orquestar specialists/workflows, mantener la sesión y presentar propuestas |
| Interfaz | Matriz de estrategias, contexto, evidencia, allocations, approvals, overrides y audit trail |

### Experiencia de interfaz buscada

Una vista `Strategy Portfolio` debería mostrar por estrategia:

- versión, modo, deployment e instance state;
- evidence/readiness y salud del edge;
- hard eligibility y motivos de bloqueo;
- context fit por horizonte, con confidence y evidence;
- exposición/correlación/marginal risk;
- allocation vigente y propuesta;
- posiciones abiertas y semántica de pausa;
- última decisión, policy, actor y trace.

El usuario debe poder simular “qué cambiaría si…” antes de aplicar una propuesta, comparar contra
mantener la asignación actual y ver por qué una estrategia fue preferida, limitada o excluida.

### No objetivos

- prometer o certificar rentabilidad futura;
- permitir que un LLM cambie switches, allocation o órdenes directamente;
- depender de un único score macro universal;
- activar/desactivar estrategias en cada cambio menor de contexto;
- optimizar sólo por retorno histórico ignorando riesgo, correlación, costes y estabilidad;
- modificar `StrategySpec` desplegadas en lugar de crear versiones nuevas;
- habilitar PAPER/LIVE como parte del primer vertical.

### Entry gate

- GC-AI-0001 está `VALIDATED` o `CLOSED`;
- existe historia/dataset suficiente para el primer análisis, vinculada a BL-004;
- al menos dos estrategias reales tienen StrategySpec y evidencia comparable;
- cada estrategia funciona de forma segura e independiente en SHADOW;
- se define semántica de deployment, enabled, accepting-new-risk, paused y position-management;
- se acuerdan objetivo del selector, benchmark, frecuencia de decisión, cooldown y límites;
- el product owner aprueba primero un work item read-only/advisory.

### Acceptance criteria

- [ ] Strategy Quality, context fit, portfolio fit, hard eligibility, allocation y autorización se
      representan como decisiones separadas y trazables.
- [ ] Cada assessment contextual conserva horizonte, timestamp, provenance, evidence y confidence.
- [ ] Un selector baseline determinístico puede compararse contra la recomendación cognitiva.
- [ ] El sistema incluye un benchmark de “mantener asignación actual” y penaliza turnover/churn.
- [ ] La evaluación del selector usa periodos no utilizados para ajustar las estrategias ni el
      selector.
- [ ] Missing/stale/conflicting data produce abstención o degradación explícita, no una selección
      aparentemente segura.
- [ ] El portfolio allocator respeta límites duros aunque todos los assessments favorezcan una
      estrategia.
- [ ] Pausar nuevas entradas preserva la gestión segura de posiciones ya abiertas.
- [ ] Todo cambio operativo genera una propuesta versionada, revalidación y audit trail; LIVE exige
      los controles P-LIVE.
- [ ] El primer E2E usa dos estrategias SHADOW y no requiere reemplazar el runtime existente.

### Preguntas abiertas

- ¿Context fit debe vivir dentro de StrategySpec, en un perfil separado o dividido entre hard gates
  y evidencia adaptable?
- ¿Qué objetivo optimiza el allocator: retorno ajustado por riesgo, drawdown, utilidad, estabilidad
  o una combinación declarada?
- ¿Con qué frecuencia puede cambiar allocation y qué cooldown evita churn?
- ¿Qué fuentes de noticias/eventos son evidencia y cuáles pueden convertirse en facts de GaleCore?
- ¿Qué decisions requieren aprobación por cambio y cuáles podrían quedar dentro de una policy
  preaprobada en SHADOW/PAPER?

**Addendum 2026-09-25 — GC-0004 (I3), propuesta de multiinstancia en SHADOW:** el owner pidió ver varias
estrategias en SHADOW a la vez y decidió **no** ampliar el runtime ahora ni abrir un incremento previo a I4; se
retoma cuando haya que comparar dos propuestas concretas (coincide con el primer E2E de este ítem: dos specs
SHADOW). Lo que implica, medido en el código al cierre de I3 (rama `feature/GC-0004-shadow-durable`, GaleCore):
- el invariante "una sola instancia RUNNING" está garantizado en memoria (`ShadowRuntimeStore.ActiveInstance`,
  `_deployGate`) y en la base (índice único parcial `ix_strategy_instances_single_running`); fue pedido por la
  revisión interna R1-M3 y Codex C1-M3 — pasaría a "una RUNNING por spec" con una migración nueva;
- el loop de entrada evalúa una instancia por tick; tendría que evaluar todas, cada una con su máximo de posiciones;
- ya existe: valuación de todas las posiciones abiertas de cualquier instancia, métricas por versión de spec y
  `POST /App/Runtime/Instances/{id}/Stop` (I3); la pestaña SHADOW muestra una instancia (la RUNNING) y no lista
  las posiciones de instancias paradas;
- riesgo: más llamadas a Tastytrade/DXLink por minuto (instancias × símbolos) compitiendo con RPF y GEX, y más
  filas en el plan Free de GaleCore Dev.
**Postergados, no descartados** (owner, 25/09), como capacidades futuras: una spec de prueba de acciones (hoy choca
con la prohibición de posiciones long direccionales de `GaleCore/CLAUDE.md`; requeriría una decisión explícita) y
una multi-ticker de spreads. Toca GaleCore.

**Addendum 2026-09-30 — caso de uso del owner: «tengo 5.000 USD, ¿qué hago con esto?»:** conversación sobre
la versión de la estrategia SHADOW que opera muchas posiciones. El owner: «imaginate que tengo 5000 usd ahora y digo
bueno que hago con esto... ahí debería haber un gestor de portafolios, un gestor de riesgos, sino diría che qué es lo
más rentable y le meto los 5000 usd a 1 sola posición total en ese momento es la óptima». Lo que el ítem tiene que
resolver con este caso:

- **Gestor de riesgo:** cuánto se puede perder por operación y en total, y cuánta reserva se deja para ajustes,
  rolls y oportunidades (hoy: `profile:v4`, 5 % por operación, 15 % sumado; usados como reales en testing).
- **Gestor de portafolio:** dónde y cuándo se pone ese riesgo. En el tiempo (escalera de entradas y vencimientos), entre
  estrategias y subyacentes poco correlacionados, y rebalanceo según resultados. Diez PCS de SPY diversifican el tiempo,
  no el mercado.
- **Por qué no «todo a la óptima»:** la óptima es una estimación ruidosa; vender prima tiene cola negativa (muchas
  ganancias chicas, pérdidas grandes raras) y la concentración expone todo el capital a un solo evento o momento.
- **Insumo:** la escalera SHADOW de `spy_prima_varianza_30_45d` 1.0.4 (hasta 10 posiciones, una entrada por día,
  30/09) genera la data para calibrar con números (frecuencia de stops, peso de eventos macro, reserva usada).
- **Resultado esperado del ítem:** ante «tengo X USD», una propuesta de reparto con límites, reserva y justificación,
  que cita perfil, estrategias vigentes y evidencia; nunca una orden. Cruza con BL-008 (cartera integral).


### Addendum 2026-09-30 — la estrategia como «proyecto»

Idea del owner: que cada estrategia sea un objeto con todo lo suyo:
- versiones y decisiones (aprobaciones por hash);
- investigación, análisis y evidencia;
- seguimiento y memoria de lo que pasó;
- métricas por versión (GaleCore);
- spec y tests (GaleCore);
- feedback;
- convenciones o instrucciones propias.

Y poder «entrar en su contexto» para hablar de ella. Casi todas las piezas existen, dispersas en `knowledge/strategies/`,
`research:`, `followups/`, `evidence:` y `feedback:`. Faltan un índice que las agrupe bajo el nombre de la estrategia y
un paso que cargue ese contexto en la sesión. Encaje posible: la entrega 6 (pedir sin nombrar, con antecedentes);
«hablemos de la estrategia X» es un caso de ese pedido. Decisión de alcance pendiente del owner; no cambia el plan.

---

### Addendum 2026-10-04 — Mejoras propuestas a la skill de diseño de estrategias (`strategy_design` 0.3.1)

**Origen:** owner, 04/10, durante GC-AI-0026: «la skill hoy está muy pobre, requiere mejoras; si ves mejoras en
estrategia, diseño, parámetros, proponelas». Propuesta de Claude, sin aprobar; orden sugerido por valor.
**Observado:** la skill es un procedimiento (proponer → check → save → approve → deploy) más que un método de diseño;
`spy_prima_varianza_30_45d` 1.0.5 tiene 24 reglas pero sus pendientes siguen siendo «sizing por riesgo y kill switch»
y la reproducción; no hay vista de parámetros ni dice en qué contexto se prende.

1. **Tabla de parámetros aparte de las reglas:** cada parámetro con valor, unidad, rango razonable, de qué depende,
   qué dato lo fundaría y su estado (fundado / hipótesis / decisión del owner). Es lo primero que el owner mira.
2. **Contexto de aplicación («en qué historia funciona»):** condiciones de prender/no prender en términos de la
   historia del mercado (gamma, skew, VIX/VVIX, eventos del calendario), enlazadas al proyecto (`project add --kind
   story`) y evaluables por la pieza 3.
3. **Riesgo contra el perfil:** pérdida máxima por operación ((ancho − crédito) × 100) contra el límite del perfil
   (500 USD), suma con lo abierto, número máximo de posiciones y kill switch explícito, antes de cualquier SHADOW nuevo.
4. **Escenarios sin backtest:** payoff y griegas al entrar, qué pasa con gap de −3 % / −5 % y con salto de vol,
   probabilidad implícita de tocar el strike, desde la cadena de GaleCore (no web).
5. **Árbol de gestión:** objetivo, stop, tiempo (DTE), roll/ajuste como decisiones con disparador y acción, no prosa.
6. **Por qué esta estructura:** comparación corta con alternativas (PCS / CCS / iron condor / no operar) para la misma
   tesis; prepara la estructura nueva de la pieza 3.
7. **Diff entre versiones:** al guardar una versión, qué cambió respecto de la aprobada y por qué (cita la decisión).
8. **Por qué falla:** criterios de apagado y revisión por operación cerrada (alimenta la pieza 5).
9. **Separar método y despliegue:** la skill de diseño (método, 1–8) y el procedimiento de SHADOW (pasos 7–10 de hoy)
   en dos partes; la ficha de una página para el owner (tabla) como salida estándar.

**Límites:** no cambia el plan; entra pieza por pieza (2, 3 y 5 del roadmap §4) o como versión nueva de la skill con
su `history.yaml`.

### Addendum 2026-10-04 (noche) — «Qué mueve hoy a este instrumento»

**Origen:** owner, 04/10, al definir en qué historia funciona la venta de prima (guardado verbatim en
`project:spy_prima_varianza_30_45d`, kind story): «hay que dimensionar si hay una historia que el mercado esté
priorizando por sobre datos que van a salir y el mercado no suele reaccionar … hoy qué mueve a este ticker, a este ETF,
a esta empresa, a este mercado, a esta economía … eso es lo que tenemos que agilizar y entender».
**Propuesta:** que la historia del mercado (pieza 1) y el contraste (pieza 3) digan, por instrumento, qué lo mueve hoy
(el driver que el mercado prioriza) y a qué datos del calendario reacciona o no (reacción observada en los últimos
datos), para distinguir prima sobrepagada en entorno neutro de prima alta por riesgo latente. Encaja como mejora de
`market_story` + `daily_contrast` y como punto 2 de las mejoras de `strategy_design` (arriba).
**Límites:** no abre item; el owner decide si va antes o después de la pieza 4.

### Addendum 2026-10-20 — Hub agéntico de estrategias: SHADOW → PAPER → LIVE

**Origen:** conversación del owner con Codex tras evaluar WS-0050 y revisar el circuito actual:
«mi objetivo es trabajar en desarrollar estrategias rentables, en gestionar el portafolio, y hacerlo de forma
agéntica»; estrategias desarrolladas por agentes que nacen en SHADOW y pueden avanzar solas a PAPER y LIVE
mediante umbrales de éxito. Pedido explícito: «Dejalo esto guardado como BL».

**Estado:** `CAPTURED`. **Target:** ecosistema completo (GaleCore-AI, backend y frontend de GaleCore), después
del cierre de Producto 1; prioridad y piezas a decidir. Este addendum conserva una propuesta de evolución,
no una segunda secuencia vigente ni autorización de implementación, promoción o ejecución real.
Las referencias a fases históricas de BL-007 no sustituyen el roadmap vigente.

**Resultado buscado:** un hub donde el usuario define hipótesis, criterios de éxito y mandato de portafolio;
los agentes investigan, desarrollan, prueban y siguen estrategias; el sistema ejecuta dentro del mandato y
rinde cuentas. «Finalizado» significa un circuito completo para una familia concreta de estrategias,
incluyendo pausa y retiro, no soporte universal ni garantía de rentabilidad.

**Autonomía objetivo:** mandato previo con instrumentos, capital, riesgos, presupuesto de investigación y
condiciones de ejecución real. Dentro de ese alcance puede existir promoción automática hasta LIVE sin
aprobar cada operación. El desarrollador no puede modificar los umbrales de evaluación, los permisos ni los
límites para hacer pasar su estrategia. Cambios de mandato y excepciones quedan en manos del owner.

**Encaje:** reutilizar proyectos, investigaciones, specs, hashes, crítica/aprobación, runtime SHADOW,
persistencia y vistas existentes. Completar sus límites observados antes de ampliar familias. BL-001 cubre
evolución de capacidades; BL-008, cartera integral; BL-030, riesgo integral; BL-031, evaluación histórica.
Este addendum conecta sus resultados en el ciclo de vida, sin duplicar sus implementaciones.

**Cortes candidatos para incorporar al único roadmap cuando el owner lo priorice:**

| Corte | Entrega y criterio de salida propuestos |
|---|---|
| 1. Cierre de P1 y uso del SHADOW existente | Terminar compromisos vigentes; usar una familia soportada y observar entradas, descartes, salidas, detención y recuperación. La prueba SHADOW en vivo sigue con su alcance vigente de Producto 2; no reabre P1. |
| 2. Contrato ejecutable completo | Hipótesis, datos, señales, construcción, tamaño, gestión, salidas, límites y evaluación versionados. Ninguna regla indispensable se presenta como automática si sólo está declarada; incompatibilidades bloquean activación o requieren excepción explícita. |
| 3. Laboratorio de evaluación | Experimentos reproducibles, datos versionados, comparación, costos y supuestos de ejecución; evaluación histórica cuando haya datos adecuados. Informe con incertidumbre, límites y razones para continuar o descartar. |
| 4. PAPER fiable | Integración con el entorno de prueba disponible del broker, órdenes, fills parciales, cancelaciones, reconexión y conciliación; diferencias con LIVE declaradas. Fallos recuperables y estado consistente. |
| 5. LIVE acotado | Mismo contrato, permisos y límites obligatorios, trazabilidad y detención. Circuito real autorizado y conciliado antes de automatizar su promoción. |
| 6. Ciclo de vida automático | Promoción, permanencia, pausa y retiro por versión, con evidencia suficiente. Decisiones reproducibles y explicables, independientes del agente creador. |
| 7. Portafolio agéntico | Asignación de capital, concentración, riesgos compartidos, redundancia, reservas y prioridad. Límites globales respetados incluso con entradas concurrentes. |
| 8. Desarrollo agéntico continuo | Investigación e implementación aisladas, pruebas, evaluación separada, reemplazos versionados y reversibles. Sin alterar silenciosamente versiones en operación. |

**Evaluación y promoción:** SHADOW comprueba comportamiento con mercado observado; PAPER comprueba integración
operativa; LIVE aporta ejecución y costos reales. Ninguna etapa por sí sola acredita ventaja económica.
Los criterios se fijan antes de evaluar resultados y combinan comportamiento, fiabilidad operativa, evidencia
económica contra referencia y suficiencia de muestra/condiciones. Registrar variantes ensayadas para no
ocultar selección y sobreajuste. No fijar un umbral universal del tipo «ganar un mes». Incluir no promoción,
pausa y retiro; las posiciones abiertas conservan una política explícita de gestión.

**Responsabilidades:** GaleCore-AI investiga, diseña, desarrolla y explica; GaleCore calcula, ejecuta,
concilia y aplica límites; el frontend muestra etapas, evidencia, asignaciones e incidentes. El motor de
promoción aplica políticas verificables sobre evidencia guardada; la recomendación del modelo no reemplaza
la autorización efectiva.

**Primer vertical recomendado:** una familia de opciones ya soportada, desde idea hasta LIVE, resolviendo
sus faltantes concretos antes de extender el catálogo. **Entry gate:** owner prioriza el diseño dentro del
roadmap vigente y define el mandato; cualquier permiso operativo posterior conserva su gate específico.
**Aceptación global propuesta:** una estrategia completa el ciclo autorizado con identidad de versión,
evidencia reproducible, conciliación, límites de cartera, recuperación y retiro; el usuario puede explicar
por qué avanzó o se detuvo y qué ejecutó. Éxito funcional, utilidad y rentabilidad se evalúan por separado.

## BL-008 — Gestión integral del portfolio y espacio financiero personal y compartido

> **Destino (propuesta única, 05/10/2026):** briefing resuelto (U-11) · supervisor de posiciones (U-31, U-32) → P1-01 · capital (U-17, U-34) → P1-04 · U-36, U-59, U-61 → Después · coherencia del perfil: se verifica en C0. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Clasificación del feedback:** `BACKLOG_CANDIDATE`; requiere decisiones de producto y arquitectura
antes de implementar identidad, colaboración y ejecución programada.

**Target:** capacidad transversal de producto. Primer candidato: revisión patrimonial read-only
desde un host validado, como ampliación futura de inteligencia de consulta. Orden respecto de
SHADOW pendiente de decisión del owner; este registro no cambia la secuencia vigente.

**Origen:** conversación con el owner del 2026-09-22. Se busca gestionar el conjunto del portfolio,
comprender posiciones y sus fundamentos, investigar empresas y contexto macro, y desarrollar
métodos propios. Dos usuarios iniciales —el owner y su padre— necesitan espacios separados y la
posibilidad de compartir métodos e investigaciones explícitamente. Los importes y tenencias
personales no se registran como configuración del producto ni como fixtures del backlog.

### Problema y objetivo

El recorrido actual de régimen → investigación de estrategias → SHADOW no define por sí solo la
gestión del patrimonio: posiciones manuales, efectivo, renta fija, aportes, objetivos, monedas y
tesis de inversión. BL-007 administra un portfolio de estrategias; no sustituye esa visión integral.
La visión de WS-0001 deja el alcance multiusuario pendiente de definición.

Permitir que cada usuario trabaje con GaleCore-AI y un host compatible sobre su portfolio completo:
entender qué tiene y por qué, identificar exposiciones compartidas, investigar alternativas,
conservar decisiones y revisar resultados. Poder crear, evaluar y reutilizar métodos personales,
compartir versiones y coordinar trabajo recurrente con permisos y evidencia trazables.

El objetivo económico es personal y revisable, no una promesa de rentabilidad del producto ni una
cuota mensual que obligue a asumir riesgo. Aportes, retiros, resultados realizados/no realizados,
costos y efectos de moneda deben distinguirse mediante cálculos autoritativos.

### Alcance propuesto y ownership

| Parte | Responsabilidad propuesta |
|---|---|
| GaleCore | Integraciones, normalización de instrumentos y monedas, posiciones, flujos, valuación, exposición y resultados; preferencias financieras durables según v5 §3.11; credenciales, autorización y controles operacionales |
| GaleCore-AI | Métodos de revisión patrimonial, análisis fundamental y macro, tesis, escenarios, propuestas, skills y workflows versionados, evidencia y evaluación de outputs |
| Host / experiencia de trabajo | Conversaciones, proyectos, selección y coordinación de agentes, presentación, revisión y ejecución de tareas dentro de los permisos efectivos |
| Identidad y colaboración | Fundación transversal por diseñar: propietarios, membresías, ámbito de datos/assets, aislamiento, permisos y revocación; ubicación técnica de cada estado a resolver explícitamente |

Capacidades buscadas:

- Consolidar cuentas y activos, incluido efectivo o reservas declaradas fuera de brokers, con
  cobertura y procedencia explícitas. Una cartera parcial no se presenta como patrimonio completo.
- Registrar objetivos, horizontes, liquidez, aportes previstos, restricciones y fundamentos de
  posiciones. Distinguir razones declaradas por el usuario de hipótesis sugeridas por el modelo.
- Relacionar investigación de empresas, macro, noticias y calendario con posiciones y decisiones;
  conservar fuentes, fechas, supuestos e invalidaciones. Contexto favorable no equivale a edge.
- Crear y probar skills personales mediante BL-001; compartir una versión o derivar una variante
  sin cambiar silenciosamente métodos ajenos. Compartir metodología no comparte cuentas ni datos.
- Mantener proyectos, investigaciones, registros y permisos por usuario o espacio compartido.
- Definir agentes y tareas recurrentes con propietario, objetivo, contexto, capabilities,
  versiones efectivas, horario/zona, presupuesto, destino, fallos y cancelación observables.
  Evaluar primero capacidades del host; un runtime propio necesita justificación separada.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_NEW_FOUNDATION`, con prerrequisitos de datos, identidad y host.

Evidencia de código inspeccionada al capturar:

- `config/skills/regime-analysis/skill.yaml` declara metodología, versión, capabilities y contrato
  de output: aporta un patrón de asset, no una skill patrimonial ya implementada.
- `src/galecore_ai/application/record_regime.py` conserva facts, identidad de snapshot y assets
  efectivos; `record_accepted` restringe explícitamente la persistencia a `REGIME_SKILL_ID`.
  Es una base conceptual de trazabilidad, no un registro genérico ni multiusuario demostrado.

Primer vertical propuesto: un usuario obtiene una revisión de cartera read-only desde un host,
basada en un snapshot consolidado por GaleCore, registra tesis y preguntas pendientes y recupera
la revisión en otra sesión. Puede empezar con cobertura parcial declarada y crecer hacia varias
cuentas; la consolidación multicuenta debe probarse antes de afirmarla como capacidad completa.

La extensión necesita contratos propios de portfolio y revisión, y una decisión sobre persistencia
e identidad. Evaluar qué partes del almacenamiento actual son reutilizables; no ensanchar el
contrato de régimen ni asignar registros históricos a usuarios por inferencia. Cualquier migración
debe preservar lectura, hashes y versiones existentes, con asignación de propietario explícita.

La experiencia compartida y la recurrencia se prueban en incrementos posteriores acotados. No se
exige construir toda la plataforma para entregar la primera revisión, pero tampoco se declara
aislamiento por disponer solamente de carpetas separadas o instrucciones al modelo.

**Invariantes:** cálculos y controles en GaleCore; permisos impuestos fuera del modelo; versiones
y evidencia históricas recuperables; ninguna skill, agente o tarea concede autoridad operacional.

### Relación con el plan y backlog

- **BL-001:** lifecycle de skills; este ítem agrega contexto personal, variantes y colaboración,
  sin duplicar el sistema de publicación y evals ni omitir sus gates.
- **BL-003 / BL-006:** proveedores y federación MCP. IBKR, IOL y A3 son candidatos, no integraciones
  comprometidas. Determinar por caso si basta un adapter GaleCore o hacen falta contratos,
  mappings, conocimiento y UI nuevos. Datos autoritativos y acciones conservan sus fronteras.
- **BL-004:** historia y datos disponibles en cada momento cuando el análisis los requiera.
- **BL-005:** vistas personales y compartidas sobre un modelo común de identidad y permisos.
- **BL-007:** usa contexto patrimonial para portfolio fit; su selector mantiene sus propios gates.
- **v5 §§3, 7 y 11:** preserva ownership y hosts intercambiables; propone explicitar la misión
  patrimonial y concretar coordinación/recurrencia sin convertir GaleCore-AI en un host obligatorio.
- **WS-0001 / roadmap:** al aprobar el diseño, alinear VISION y PROJECT y decidir la ubicación de
  este recorrido en la única secuencia vigente. Consulta patrimonial no requiere por naturaleza
  PAPER/LIVE ni dos estrategias SHADOW, pero adelantarla requiere una decisión explícita de orden.

### Entry gate

- El owner autoriza un incremento acotado y su lugar en la secuencia; GC-AI-0002 conserva su alcance.
- Se define el primer usuario, conjunto de cuentas/activos, moneda de referencia, objetivo de
  revisión y cobertura mínima, sin incorporar datos privados al código o documentación pública.
- Se inspeccionan capacidades reales de balances, posiciones, flujos y valuación; faltantes se
  convierten en dependencias GaleCore explícitas, no en cálculos improvisados del modelo.
- Se elige un host y se valida su acceso a assets, datos, contexto y resultados persistidos.
- Se acuerdan identidad, autorización y almacenamiento para el incremento; compartir exige
  demostrar aislamiento, acceso y revocación antes de usar información privada de otro usuario.
- Cada incremento selecciona criterios de abajo y sus dependencias; no se declara completado el
  alcance integral a partir de una primera revisión individual.

### Acceptance criteria

- [ ] Una revisión multicuenta identifica cobertura, posiciones, efectivo, moneda, fecha y fuente;
      exposiciones equivalentes entre instrumentos/cuentas se relacionan sin doble conteo.
- [ ] Los resultados distinguen aportes, retiros, rendimiento, costos y moneda, o explicitan qué
      métrica no puede calcularse con la historia disponible.
- [ ] El usuario recupera en otra sesión objetivos, fundamentos, análisis y decisiones originales,
      con datos y versiones; lo desconocido no se completa con razones inventadas.
- [ ] Un análisis de empresa y uno macro relacionan evidencia con la cartera, conservan supuestos
      y límites y producen preguntas o propuestas revisables, sin autorizar operaciones.
- [ ] Dos usuarios usan una skill compartida sobre sus cuentas; una variante personal no altera
      la del otro y la adopción de una actualización queda registrada.
- [ ] Consultas, búsquedas de memoria, registros y tareas rechazan acceso cruzado no autorizado;
      compartir/revocar un asset no expone datos privados ni hereda permisos de broker.
- [ ] Una tarea programada deja resultado o fallo observable, propietario, permisos, versiones y
      evidencia; puede cancelarse y no ejecutarse con permisos revocados. El recorrido interactivo
      permanece utilizable sin habilitar trabajo autónomo.
- [ ] La revisión se compara con el proceso manual o host directo: cobertura, omisiones, tiempo y
      utilidad observada. La evaluación no confunde calidad técnica con rentabilidad.
- [ ] Los registros de régimen anteriores siguen legibles y verificables; cualquier migración
      queda documentada y no reescribe evidencia histórica.

### No objetivos de esta captura

- Cambiar prioridades, abrir otro work item o ampliar el contrato de GC-AI-0002.
- Implementar de una vez todos los brokers, mercados, agentes, un SaaS o un host propio.
- Ejecutar trading desde un MCP externo eludiendo GaleCore ni habilitar PAPER/LIVE o asignación
  automática por disponer de tareas programadas.
- Convertir datos privados, preferencias u objetivos de un usuario en metodología global.

### Decisiones abiertas

- ¿Qué capacidades patrimoniales deben preceder o seguir al próximo incremento SHADOW?
- ¿Cómo se separan identidad, cuentas, espacios compartidos y propiedad de investigaciones?
- ¿Qué estado durable pertenece a GaleCore y qué persistencia requieren los assets/proyectos?
- ¿Qué host se valida primero y qué contrato permitirá trasladar contexto entre hosts?
- ¿Cómo se comparten versiones, se derivan variantes y se revoca acceso sin filtrar información?
- ¿Qué revisión concreta justifica primero fuentes de empresas, macro, noticias y calendario?
- ¿Qué tareas necesitan recurrencia, qué aprobación las habilita y cuándo se justifica un runtime
  propio frente a la capacidad del host?

### Addendum 2026-09-29 — Atención diaria, capital disponible y seguimiento de posiciones

**Ideas aportadas por el usuario — texto completo, sin resumir ni modificar.**
El orden de implementación acordado se consulta en el roadmap §4.

```text
● Acá va el plan completo. Lo organizo en capas — de lo más atómico a lo más compuesto — con modelo, actores y dependencias para cada
  pieza.

  ---
  Fuentes disponibles y sus límites reales

  ┌──────────────────────┬──────────────────────────────────────────────┬───────────────────┬────────────────────────────────────┐
  │        Fuente        │                  Qué cubre                   │      Límite       │               Acceso               │
  ├──────────────────────┼──────────────────────────────────────────────┼───────────────────┼────────────────────────────────────┤
  │ GaleCore API (:5000) │ TastyTrade: balance, posiciones, opciones    │ Sin límite        │ httpx desde GaleCore-AI, ya está   │
  │                      │ SPY, GEX                                     │ (local)           │ wired                              │
  ├──────────────────────┼──────────────────────────────────────────────┼───────────────────┼────────────────────────────────────┤
  │ FRED                 │ Treasury rates, Fed Funds, inflación, macro  │ Sin límite        │ API pública, httpx directo         │
  ├──────────────────────┼──────────────────────────────────────────────┼───────────────────┼────────────────────────────────────┤
  │ FMP MCP              │ Calendario económico, noticias, earnings     │ ~250 calls/día    │ MCP disponible en sesión           │
  │                      │                                              │ free              │                                    │
  ├──────────────────────┼──────────────────────────────────────────────┼───────────────────┼────────────────────────────────────┤
  │ Alpha Vantage MCP    │ News sentiment, datos históricos,            │ 25 calls/día free │ MCP disponible en sesión           │
  │                      │ indicadores                                  │                   │                                    │
  ├──────────────────────┼──────────────────────────────────────────────┼───────────────────┼────────────────────────────────────┤
  │ GaleCore-AI          │ Historial régimen, research, perfil          │ Sin límite        │ CLI o lectura directa              │
  │ knowledge/           │                                              │ (local)           │                                    │
  └──────────────────────┴──────────────────────────────────────────────┴───────────────────┴────────────────────────────────────┘

  Sobre web scraping para noticias: no vale para agentes automáticos. Cada página cuesta tokens de contexto, es frágil y lento. FMP
  calendar cubre FOMC, CPI, NFP, Fed speakers — que es el 90% de lo que necesitás saber. AV news sentiment da un pulso de sentimiento
  con las 25 calls diarias. Para V1 es suficiente. El scraping lo reservamos para cuando el usuario pide investigar algo específico y
  no hay otra fuente.

  ---
  Capa 1 — Skills atómicas (bloques de construcción)

  Hacen una sola cosa, no sintetizan, no razonan. Modelo: Haiku.

  S-1: fetch-market-context

  Qué hace: trae calendario económico próximos 7 días + VIX actual + tasa treasury 3M
  Fuentes: FMP MCP (calendar) + AV MCP (VIX) + FRED API (httpx directo, gratis)
  Actores: Host llama MCPs, sin intervención de GaleCore ni del usuario
  Output: JSON { events: [{date, name, impact}], vix: float, treasury_3m: float }
  Cuándo se usa: llamada por A-1, A-2, A-3

  S-2: fetch-account-status

  Qué hace: trae balance TastyTrade, posiciones abiertas con DTE y P&L, buying power
  Fuentes: GaleCore API :5000 (TastyTrade está ahí)
  Actores: Host → GaleCore (HTTP) → TastyTrade
  Output: { idle_cash: float, positions: [{symbol, strikes, dte, pnl_pct}], buying_power: float }
  Cuándo se usa: llamada por A-1, A-2, A-3, M-1, M-2

  S-3: fetch-regime-context

  Qué hace: lee el último régimen de knowledge/regime/SPY/, calcula si está fresco (≤2 días hábiles)
  Fuentes: filesystem local
  Actores: Host lee archivos directamente
  Output: { regime: {gamma, tail_pricing, date}, fresh: bool, days_old: int }
  Cuándo se usa: llamada por A-1, A-2, A-3, M-3

  S-4: score-risk-window

  Qué hace: dado el output de S-1, puntúa el riesgo de la semana
  Lógica: FOMC/CPI/NFP esta semana → alto; Fed speaker → medio; semana limpia → bajo
  Actores: Host solo (sin MCPs, solo lógica sobre el JSON de S-1)
  Modelo: Haiku
  Output: { risk: "low|medium|high", reason: "CPI el miércoles" }

  ---
  Capa 2 — Agentes de análisis (síntesis y razonamiento)

  Orquestan varias skills, razonan sobre los datos, proponen. Modelo: Sonnet.

  A-1: capital-ocioso-agent

  El caso de uso que describiste.

  Flujo:
  1. Llama S-2 → ¿hay idle cash > umbral (configurable, ej. $1000)?
  → Si no hay capital ocioso: termina, informa
  2. Llama S-1 y S-4 → ¿qué riesgo tiene la semana?
  3. Llama S-3 → ¿cuál es el régimen? ¿está fresco?
  4. Razona (Sonnet):
    - Si risk=alto O régimen stale → propone conservador: "mové a T-bills, $X al 4.8% = $Y por 30 días"
    - Si risk=bajo Y régimen gamma positivo → evalúa PCS: calcula strikes (SPY spot - 5%), spread 5pts, crédito estimado, max loss,
  prob OTM
    - Compara PCS vs treasury en retorno esperado ajustado por riesgo
  5. Formula propuesta concreta para el usuario (llama E-1)
  6. Espera confirmación del usuario — nunca ejecuta sin ella
  7. Con confirmación → llama E-2 para colocar la orden en TastyTrade

  Actores: Host orquesta → GaleCore-AI razona → GaleCore ejecuta (solo con OK del usuario)
  Cuándo corre: on-demand (/capital-ocioso) o disparado por M-1
  Modelo: Sonnet para el paso 4, Haiku para el resto

  ---
  A-2: daily-briefing-agent

  Flujo:
  1. Llama S-1, S-2, S-3 en paralelo
  2. Sintetiza (Sonnet): qué pasó overnight, eventos del día, estado de cuenta, régimen vigente
  3. Una línea de acción: "esperá el CPI antes de hacer algo" / "semana limpia, spread abierto al 76% del profit"

  Actores: Host orquesta → MCPs + GaleCore + knowledge/
  Output: texto para leer en 2 minutos
  Cuándo corre: on-demand (/briefing) o scheduled 8:30 ET
  Modelo: Haiku para fetches, Sonnet para síntesis final

  ---
  A-3: position-manager-agent

  Flujo:
  1. Llama S-2 → posiciones con DTE ≤ 10 días
  2. Si no hay: termina
  3. Para cada posición: evalúa P&L actual + régimen (S-3) + riesgo semana (S-4)
  4. Propone por posición: cerrar / rollear (a qué fecha y strike) / dejar vencer
  5. Presenta al usuario para confirmación

  Actores: Host → GaleCore (posiciones) → GaleCore-AI (evaluación) → usuario confirma
  Cuándo corre: daily si hay posiciones abiertas (disparado por M-2)
  Modelo: Sonnet

  ---
  Capa 3 — Monitores (Haiku, scheduled, no interrumpen al usuario)

  Corren solos. Solo notifican o disparan agentes. No toman decisiones.

  M-1: idle-capital-monitor

  Hace: llama S-2, chequea si idle_cash > $1000
  Si sí: notifica al usuario "tenés $X ocioso, ¿corro el análisis?" y dispara A-1
  Schedule: diario 9:00 ET
  Modelo: Haiku

  M-2: position-expiry-monitor

  Hace: llama S-2, chequea posiciones con DTE ≤ 10
  Si hay: notifica y dispara A-3
  Schedule: diario 9:30 ET
  Modelo: Haiku

  M-3: regime-freshness-monitor

  Hace: llama S-3, chequea freshness
  Si stale: "el régimen tiene 3 días, GaleCore necesita estar corriendo para actualizarlo"
  Schedule: diario 9:00 ET
  Modelo: Haiku

  ---
  Capa 4 — Skills de ejecución (siempre con confirmación del usuario)

  E-1: propose-trade

  Hace: toma los parámetros de un trade y lo formatea legible
  Ejemplo: "Vender PCS SPY 480/475 vto. 20 dic · crédito $0.42 · max loss $458 · prob OTM 84% · capital requerido: $500/spread"
  No ejecuta nada. Solo presenta.
  Modelo: Haiku

  E-2: execute-trade (fase 2, no V1)

  Hace: con confirmación explícita del usuario, llama GaleCore API para colocar la orden en TastyTrade
  Nunca corre autónomamente. Requiere un "sí" textual del usuario en el turno anterior.
  Modelo: cualquiera (una sola llamada HTTP)

  ---
  Routing de modelos

  ┌─────────────────────────────────────────┬────────┬────────────────────────────────────────────────────────┐
  │                  Tarea                  │ Modelo │                     Justificación                      │
  ├─────────────────────────────────────────┼────────┼────────────────────────────────────────────────────────┤
  │ Fetch de datos, monitores, checks       │ Haiku  │ Determinístico, 0 síntesis, barato                     │
  ├─────────────────────────────────────────┼────────┼────────────────────────────────────────────────────────┤
  │ Análisis, síntesis, propuestas de trade │ Sonnet │ Balance costo/calidad para razonamiento financiero     │
  ├─────────────────────────────────────────┼────────┼────────────────────────────────────────────────────────┤
  │ Research profundo, strategy design      │ Opus   │ Solo cuando el usuario pide análisis estratégico nuevo │
  └─────────────────────────────────────────┴────────┴────────────────────────────────────────────────────────┘

  ---
  Secuencia de implementación

  Fase 1 (base): S-1, S-2, S-3, S-4  ← skills atómicas, sin ellas nada funciona
  Fase 2 (el caso real): A-1 + E-1    ← capital-ocioso funcional, sin ejecución aún
  Fase 3 (automatización): M-1, M-2, M-3 + schedules
  Fase 4 (completar flujos): A-2, A-3
  Fase 5 (ejecución): E-2 con TastyTrade

  ---
  Dónde vive cada pieza

  ┌──────────────────────┬──────────────────────────────────────┬───────────────────────────────────────┐
  │        Pieza         │                Dónde                 │            Quién la invoca            │
  ├──────────────────────┼──────────────────────────────────────┼───────────────────────────────────────┤
  │ Skills S-1..S-4, E-1 │ .claude/skills/ (SKILL.md)           │ Agentes o usuario vía /nombre         │
  ├──────────────────────┼──────────────────────────────────────┼───────────────────────────────────────┤
  │ Agentes A-1..A-3     │ .claude/agents/ (.md)                │ Host como subagente                   │
  ├──────────────────────┼──────────────────────────────────────┼───────────────────────────────────────┤
  │ Monitores M-1..M-3   │ .claude/agents/ + cron via /schedule │ Scheduler autónomo                    │
  ├──────────────────────┼──────────────────────────────────────┼───────────────────────────────────────┤
  │ E-2                  │ .claude/skills/                      │ Solo A-1 con OK explícito del usuario │
  └──────────────────────┴──────────────────────────────────────┴───────────────────────────────────────┘

  ¿Arrancamos por Fase 1 y 2 en un work item?
```

**Evaluación y priorización posteriores del asistente (no sustituyen las ideas anteriores):**

**Actualización posterior (29/09):** el owner autorizó la integración en el plan; el orden vigente
vive en `roadmap/README.md` §4 del workspace. La captura y recomendación originales de abajo se
conservan como antecedente, no como secuencia alternativa. Atención diaria empieza en SHADOW;
cuenta real y capital disponible van después de la base, en incrementos separados.

**Origen:** el owner pide evaluar y priorizar una propuesta de skills de datos (S-1..S-4),
análisis de capital disponible/briefing/posiciones (A-1..A-3), monitores (M-1..M-3) y propuesta/
ejecución (E-1/E-2). **Clasificación:** `BACKLOG_CANDIDATE`, `ALIGNED_WITH_PREREQUISITE`.
Se conserva en BL-008; enlaza BL-001 (creación y evolución), BL-006 (host/conectores), BL-007
(adecuación y riesgo), BL-015 (acceso de cuenta). No autoriza implementación ni modifica §4.

**Base inspeccionada:** GC-AI-0012 (fuentes) y GC-AI-0013 (perfil) figuran CLOSED en main;
GC-AI-0014 (orden por tipo de uso) es el activo según el puntero del workspace.
`config/sources.yaml` registra FMP economics-calendar denegado y acceso externo dependiente
del host. `capabilities/contracts.py` no registra balances/posiciones de cuenta, aunque
`DataController.cs` de GaleCore tiene endpoints de lectura. BL-015 registra 403 en Dev, no
un diagnóstico vigente de producción. `contracts/task.py` sólo acepta `strategy_followup`;
`application/followup.py` corre sin modelo. El scheduler actual no demuestra ejecución
autónoma de análisis con modelo ni disponibilidad de los MCP de una sesión interactiva.

**Secuencia recomendada, no aprobada:**

1. Completar el incremento activo. Usar «qué merece mi atención hoy» como primer caso de las
   entregas 3–4 del harness: método versionado, perfil, fuentes, datos frescos, faltantes y
   resultado recuperable. Reutilizar GC-AI-0007/0008 y el material de GC-AI-0010 (suspendido),
   sin reabrirlo implícitamente. Una vista SHADOW se identifica como tal y no representa la cuenta.
2. Si el objetivo elegido es capital disponible real, comprobar primero lectura autenticada
   de balances/posiciones de una cuenta delimitada y acordar la semántica de capital disponible.
   Un capital de referencia del perfil no sustituye un saldo ni buying power. Este acceso es
   una dependencia de GaleCore, no requiere activar todo BL-008 ni implementar multiusuario.
3. Convertir el recorrido útil en tarea recurrente con la entrega 5, tras demostrar ejecución
   sin sesión interactiva, acceso a fuentes/modelo, presupuesto, destino, fallos y pausa/cancelación.
   Checks de frescura/umbrales van en código; no requieren un agente ni modelo por chequeo.
4. Incorporar evaluación de posiciones contra las reglas/tesis aprobadas; después alternativas
   de asignación y construcción de operaciones, con datos y cálculos autoritativos suficientes.
   E-2 queda para un incremento de ejecución explícitamente autorizado, fuera de esta captura.

**Primer resultado observable:** pedido natural → perfil y antecedentes → estado/exposición
con origen y fecha → cambios y condiciones que requieren atención → pendientes explícitos →
registro con versiones recuperable en otra sesión. Sin calendario verificado no se informa
«semana sin eventos»; ausencia de datos no habilita una recomendación de inversión.
Medir utilidad por omisiones, tiempo de revisión, frescura y alertas duplicadas, no por número
de agentes ni rentabilidad inferida de un informe. La automatización agrega evidencia de
corrida por horario y destino accesible del resultado, no sólo un archivo de configuración.

**Ownership y límites:** métodos/contratos en GaleCore-AI (`config/skills`, catálogo y services),
datos operacionales/cálculos/riesgo/autorización en GaleCore, modelo y conectores en el host,
resultados/perfil en `knowledge/`. `.claude/` sólo adapta al host; no duplica métodos canónicos.
Los umbrales propuestos ($1000, 10 DTE, frescura de dos días, spot menos 5 %) son propuestas
sin validar, no reglas globales. Una etiqueta de eventos no prueba edge ni retorno esperado.
Un «sí» textual aislado no reemplaza aprobación de una propuesta identificada, revalidación e
idempotencia de ejecución. No se añaden proveedores pagos ni se asume acceso ilimitado.

---

### Addendum 2026-10-04 — Coherencia entre el espacio del trader y los registros locales

**Origen:** revisión conversada con el owner sobre si la base de ingeniería alcanza para avanzar por verticales;
pedido de dejar detalladas las conexiones pendientes para no omitirlas. Captura, no aprobación de una migración.
**Clasificación:** `ARCHITECTURE_DECISION_NEEDED`; encaje `ALIGNED_WITH_PREREQUISITE`.
**Target propuesto:** pieza 2 del plan vigente (estrategia y cartera como proyecto), antes de ampliar los consumidores
de perfil, objetivos y memoria. Toca GaleCore y GaleCore-AI; el workspace conserva el plan y las decisiones comunes.

**Observado en código y evidencia existente (sin nueva prueba en vivo):**
- GC-AI-0021 documenta escritura y lectura reales del espacio en GaleCore Dev: 20 piezas importadas y una segunda
  importación sin escrituras. GaleCore tiene entidad, migración y endpoints autenticados de `TraderSpaceItem`.
- `src/galecore_ai/application/space.py`: `local_pieces` toma el perfil local; `sync` publica contenido diferente en
  GaleCore; `context` lee el espacio remoto. `adapters/cli.py` conecta esos caminos con `space import`.
- `application/knowledge.py` (`KnowledgeBase.profile`) y `adapters/profile_store.py` siguen usando
  `knowledge/profile/v<N>.json`; guardar una investigación comprueba el perfil local vigente.
- Los resultados completos, evidencias, feedback e historial de tareas siguen en `knowledge/`; publicar piezas o
  resúmenes en el espacio no equivale a migrarlos ni a sincronizar todo el conocimiento.

**Riesgo inferido, todavía no reproducido:** editar el perfil en el monitor puede dejar al inicio de sesión y a los
métodos leyendo versiones distintas; una importación posterior puede volver a publicar el perfil local sobre la
edición remota. La protección específica de pedidos de agentes no demuestra coherencia del perfil.

**Próximo paso acotado y decisión pendiente:** reproducir edición desde el monitor → lectura desde una sesión nueva →
uso por un método → nueva importación, con un usuario/dato de prueba. Definir qué fuente manda por tipo de objeto,
quién escribe y qué ocurre ante conflicto o falta de conexión. Reutilizar el cliente, los endpoints y los stores
existentes; no asumir que hace falta otra base ni una migración general. Registrar la decisión en el ADR que
corresponda según `ENGINEERING.md` §1; BL-009 conserva la taxonomía general de conocimiento, sin duplicarla acá.

**Resultado esperado del incremento que lo aborde:** monitor y método consumen la misma versión efectiva del perfil;
una importación no revierte silenciosamente una edición; el resultado conserva la referencia usada y se recupera
desde otra sesión. Si la fuente autoritativa no está disponible, se declara el estado y no se usa silenciosamente
una copia distinta. Se preservan las referencias, hashes e historia existentes.

**Límites:** no cambia prioridades, no abre un work item, no migra datos, no habilita cuenta real ni declara resuelto
el aislamiento multiusuario. Las fuentes faltantes siguen en BL-017; unidades/cortes/frescura en BL-002, BL-011 y
BL-013; la cobertura del OI y su medición en BL-014. Cada vertical aborda sólo lo que afecta su resultado.

## BL-009 — Taxonomía de conocimiento entre GaleCore y GaleCore-AI, y skill de ruteo

> **Destino (propuesta única, 05/10/2026):** Después (caso concreto). Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** después de cerrar GC-AI-0002; primero un ADR de taxonomía, después la skill.

**Origen:** conversación con el owner del 2026-09-22, a partir del `partial` de ese día. Al
investigar cómo se calcula el GEX aparecieron cuatro lugares con conocimiento del dominio y
ninguno alcanzable por el host: los campos en prosa `_note` / `_por_que_existe` /
`_lo_que_la_banda_no_dice` dentro de `galecore_rules_gex.json`, `GaleCore/research/got/`,
`GaleCore/decisiones/` y la propia skill. La duda del owner fue si, con el host pasando por
GaleCore-AI, ese material debería migrar acá.

**Objetivo:** una taxonomía explícita de qué tipo de conocimiento vive en cada repo, con una skill
que la aplique al crear cada artefacto nuevo, para no seguir decidiéndolo caso por caso mientras
los dos repos coexisten.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE`. No toca código: es un ADR más una skill de proceso
en el tooling del workspace. La convención de `GaleCore/decisiones/README.md` (plataforma →
GaleCore, proceso → workspace, IA → `GaleCore-AI/docs/decisions/`) y la de `research/` como
antesala de la plataforma ya existen; la taxonomía las recoge en vez de reemplazarlas.

**Invariante anti-rewrite:** no mover `research/` ni los ADRs existentes de repo. La migración que
sí contempla es acotada: la prosa interpretativa embebida en los JSON de reglas.

### Alcance propuesto (no implementar antes del entry gate)

- ADR de taxonomía con los cuatro tipos distinguidos por consumidor: parámetro ejecutable,
  medición empírica, decisión, instrucción al modelo.
- Criterio de residencia y su fundamento, incluida la razón por la que `research/` no migra.
- Skill de ruteo que, ante un artefacto nuevo, indique destino y formato citando el ADR.
- Corrección puntual detectada: `PutSkewCalculator.LevelThreshold = 1.30` es una `const` de C#
  mientras `max_dte` es configuración JSON; dos parámetros del mismo análisis con residencia
  distinta y sin razón visible.
- **Restricción medida el 2026-09-22 al versionar los registros:** `research/regime/` es la ruta
  fija desde la que el loop lee y escribe (default de `GALECORE_RECORDS_DIR`), y a la vez está
  dentro del árbol de un repo de código. Trackearla en una rama propia hace que los archivos
  desaparezcan del disco al cambiar de rama, y el loop del día siguiente escribe sobre un
  directorio vacío. Un directorio de datos vivos no puede depender de en qué rama está parado el
  repo: el ADR debe decidir dónde vive un store de datos generados, no sólo dónde viven los
  documentos. (Sin efecto sobre la integridad: verificado que la conversión de finales de línea
  no rompe el `entry_hash`, que se calcula sobre el YAML parseado y no sobre los bytes.)

### Entry gate

GC-AI-0002 en `VALIDATED` o `CLOSED`, y el ADR de taxonomía aprobado por el owner.

### Acceptance criteria

- El ADR decide la residencia de los cuatro tipos y queda citado desde ambos repos.
- La skill produce destino y formato para un artefacto nuevo, y falla explícitamente cuando el
  caso no encaja en la taxonomía en vez de elegir por defecto.
- Ningún criterio de residencia queda sólo en esta conversación o en un handoff.

**Addendum 2026-09-23 — pedido del owner:** la parte de **proceso** de la skill de ruteo se
adelantó sin esperar el entry gate: `ENGINEERING.md` §1 ahora dice dónde va lo que surge
trabajando (backlog único, addendum antes que `BL-` nuevo, work item, ADR, pendientes, handoff) y
la skill `/donde-va` del workspace lo aplica. No decide nada nuevo: transcribe convenciones ya
vigentes. Lo que sigue abierto en este ítem es la **taxonomía del conocimiento de dominio** (los
cuatro tipos y su residencia), que §1 marca como "Sin regla todavía" y la skill deriva al owner.
Cuando el ADR se apruebe, se agrega como filas de §1; la skill no cambia.

---

## BL-010 — Procedencia de hechos como asset versionado

> **Destino (propuesta única, 05/10/2026):** en parte en roadmap §1.5 (fuente, fecha, supuestos); el resto Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** primer incremento después de GC-AI-0002; depende del ADR de BL-009.

**Origen:** el `partial` del 2026-09-22. La interpretación aceptada trató los call/put walls como
referencias de cobertura; la investigación propia de GaleCore tiene medido lo contrario (argmax
sobre un solo strike, nunca más del 19 % del GEX absoluto de su lado, saltos intradía, y sin
diferencia frente a cualquier strike del mismo delta sobre 926 observaciones 2013-2025). Los ocho
checks la dejaron pasar correctamente: los números eran exactos y no había recomendación de
trading. Lo que falta no es un guardrail, es que el host tenga a la vista qué está medido sobre
cada hecho.

**Objetivo:** que cada familia de hechos llegue al host con su procedencia declarada, versionada y
hasheada junto al resto de los assets efectivos.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE`. Reutiliza el cargador de assets, el hasheo y el
`effective_assets` del snapshot; agrega una clase de asset, no un mecanismo nuevo.

**Invariante anti-rewrite:** el asset **cita, no copia**. La medición sigue viviendo donde se
produjo; el asset lleva la afirmación, sus límites y un puntero verificable. Dos copias de una
medición son peor que una sola mal ubicada.

### Alcance propuesto (no implementar antes del entry gate)

- `config/facts/<familia>.yaml` por familia de hechos (gex, put_skew, vix/vvix): cómo se calcula,
  qué asume, qué corte usa, qué está medido sobre el hecho y con qué resultado, y qué no puede
  afirmarse a partir de él.
- Supuestos que hoy no están declarados en ningún lado que el host lea: el signo del GEX asume
  dealer largo calls y corto puts; el OI viene del candle del cierre anterior; los griegos y la IV
  son del proveedor (DXLink), no calculados por GaleCore; el skew se mide sobre la expiración de
  mayor DTE del rango, no sobre el frente.
- Check de integridad: la ejecución falla si un puntero de procedencia no resuelve.
- Regla 11 en la skill de régimen: no afirmar sobre un hecho algo que su procedencia declara no
  soportado. No es automatizable como guardrail; es criterio de review.

### Entry gate

GC-AI-0002 cerrado y el ADR de BL-009 aprobado (define dónde vive la medición citada).

### Acceptance criteria

- El `prepare` expone la procedencia de cada familia de hechos y su hash entra en
  `effective_assets`.
- Un puntero roto falla cerrado, como el resto de la verificación de assets.
- Una interpretación que contradiga una limitación declarada es un hallazgo de review con cita,
  no una discusión de criterio.
- La prosa migrada desde los JSON de reglas deja un puntero en origen; no quedan dos versiones.

---

## BL-011 — Recetas de corte versionadas para los hechos de mercado

> **Destino (propuesta única, 05/10/2026):** U-01, U-09 → P1-D1. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED`

**Target:** Phase 5/6. **La decisión de cuáles son las recetas conviene tomarla antes**, porque
determina si los registros ya escritos siguen siendo comparables.

**Origen:** conversación del 2026-09-22. El owner planteó que un host con contexto de lo que se
está trabajando debería pedir el corte de datos adecuado — GEX corto para una estrategia 0DTE,
30-45 días para swing, agregado completo para un panorama macro — en vez de recibir siempre el
mismo corte fijo.

**Objetivo:** que el corte de datos sea parte del contrato y del registro, elegido entre recetas
nombradas y versionadas, sin perder comparabilidad entre registros.

### Encaje con la implementación actual

**Clasificación:** `ALIGNED_WITH_PREREQUISITE`. La cañería ya existe y está sin usar:
`GammaExposureRequest` acepta `MaxDTE`, `TargetDte`, `AllExpirations`, `IncludeZeroDte` e
`IncludeByExpiry`, y el desglose por vencimiento ya llega y se parsea en
`GaleCoreGexExpiryScope` (`byExpiry[]`), pero `by_expiry` no se usa en ningún lado de `src/`: el
mapper de régimen toma sólo el agregado y lo descarta. Hoy el corte está congelado en la skill
(agregado 0-60 DTE más skew sobre la expiración de mayor DTE del rango).

**Invariante anti-rewrite:** recetas acotadas y versionadas, no parámetros libres. Si el host elige
parámetros arbitrarios, dos registros del mismo análisis dejan de ser comparables y se pierde la
premisa del registro evaluable. La comparabilidad pasa a ser verificable: dos registros son
comparables si y sólo si comparten receta y versión.

### Alcance propuesto (no implementar antes del entry gate)

- Recetas nombradas, cada una un asset con su hash y su procedencia propia: p. ej. `gex_0dte`
  (0-1 DTE), `gex_swing` (target 30-45), `gex_macro` (agregado más `byExpiry`).
- Los límites medidos no son los mismos por receta: el hallazgo del wall vale para todas, pero el
  OI atrasado un día pesa mucho más en 0DTE que a 45 días. La procedencia (BL-010) es por receta.
- La receta elegida y su justificación entran en el registro.
- Paso previo de adecuación del pedido: su salida correcta es una pregunta o una negativa
  explícita, nunca un ajuste silencioso de parámetros.

### No objetivos de esta captura

- Permitir parámetros libres elegidos por el modelo.
- Cambiar el corte de la serie AC-08 en curso: cambiarlo antes de cerrarla la invalida.

### Entry gate

GC-AI-0002 cerrado, BL-010 implementado (una receta sin procedencia propia no aporta) y decisión
del owner sobre el conjunto inicial de recetas.

### Acceptance criteria

- El registro declara receta y versión; `query` permite distinguir registros comparables.
- Un pedido cuyo corte no corresponde al contexto produce pregunta o negativa registrada.
- Las recetas son un conjunto cerrado y versionado; agregar una es un cambio de asset revisado.

**Addendum 2026-09-23 — review del owner, jornada 3 de AC-08:** el corte fijo actual **incluye el
0DTE del mismo día en una lectura post-cierre**, cuando esos contratos ya vencieron y su gamma a
DTE 0 está degenerada. Observado (no archivado) en `/App/Gex/Analysis` de SPY a las 20:56 UTC: el vencimiento
2026-09-23 aporta −435.7 de un agregado de −822.5 (53 %); sin él, ≈ −386.8. Afecta igual a los
registros del 21 y 22 (mismo corte), así que la serie es consistente entre sí pero comparte el
sesgo. Consecuencia para el alcance: toda receta declara qué hace con el vencimiento del día según
el momento de la lectura (intradía vs post-cierre), y el cambio va en GaleCore (`IncludeZeroDte`
ya existe en `GammaExposureRequest`). No se aplica a la serie AC-08 en curso (ver no objetivos).

---

## BL-012 — Acceso del host a GaleCore por MCP

> **Destino (propuesta única, 05/10/2026):** Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED` (pedido del owner, 2026-09-24)

**Origen:** el owner notó que el host consulta GaleCore "a mano" (CLI de GaleCore-AI, `curl`, scripts)
y preguntó si no debería existir un MCP de GaleCore bien detallado.

**Lo que hay (verificado 24/09):** GaleCore ya expone un servidor MCP en `/mcp`
(`DataFeed.Api/Infrastructure/McpTools.cs`, `app.MapMcp("/mcp")` en `Program.cs`) con ~11 tools de
datos crudos: cotización, trade, griegas, trade+quote+greeks, cadena de opciones, candles, GEX por
strike, IV Rank/Percentile, IV por plazo. **No está conectado** a Claude Code en este workspace.

**Lo que falta o hay que revisar:**
- No cubre lo que el trabajo usa hoy: `/App/Gex/Analysis` (el GEX global de la estrategia), put
  skew, el runtime SHADOW (`App/Runtime/*`: specs, instancias, evaluaciones, eventos), cuenta.
- Algunas descripciones podrían estar desactualizadas (dicen "Black-Scholes" y "expiración regular
  más cercana" donde el GEX de la estrategia es global con griegas de DXLink): verificar.
- Autenticación (ApiKey o JWT), solo lectura por defecto, y cómo se registra en el host.
- Relación con GaleCore-AI: las capabilities de GaleCore-AI (procedencia, frescura, validación) vs un
  acceso directo del host por MCP. v5 §6 ya distingue REST y MCP; hay que decidir qué va por cada uno
  para no tener dos caminos a los mismos datos con garantías distintas.

**Pregunta para el owner:** ¿el MCP de GaleCore pasa a ser la forma principal en que el host lee
datos, con GaleCore-AI validando lo que se afirma? Se decide al contrastar con el plan (no entra en I2).

**Relación:** `BL-006` (tools externas y confianza), v5 §6.

## BL-013 — Hora de bid/ask en las cotizaciones de DXLink

> **Destino (propuesta única, 05/10/2026):** P1-D1. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED` (decisión del owner en GC-0002, 2026-09-24)

**Origen:** Codex C1 de GC-0002 pidió rechazar las cotizaciones de opciones sin hora del proveedor.
En vivo (24/09), DXLink manda todos los Quote con `eventTime` 0, así que esa regla dejaría al runtime
SHADOW sin poder cotizar ninguna pata. El owner decidió aceptar la hora desconocida como limitación
declarada (protección: sin fills ni cierres fuera de sesión; hora vieja o futura sí se rechaza) y
capturar acá la mejora de fondo.

**Qué es:** pedir a DXLink los campos de hora de la cotización (`bidTime`/`askTime`, o `time` del
evento) en la configuración del feed de Quote, mapearlos en `QuoteModel`/`QuoteEvent` y usarlos en
`MediatorRuntimeMarketData.GetQuoteAsync` para que `DataFreshness` pueda medir la edad de cada pata.

**Riesgo:** el streaming DXLink lo usa todo GaleCore (RPF, GEX, monitor); cambiar el FEED_SETUP es un
cambio transversal y necesita verificar que ningún consumidor dependa del formato actual.

**Entry gate:** GC-0002 cerrado y decisión del owner de abrirlo como work item de GaleCore.

## BL-014 — Cobertura del OI en el GEX (¿falta o es cero?)

> **Destino (propuesta única, 05/10/2026):** P1-D1 (medir el efecto + PR del fix con ok del owner). Índice: `roadmap/README.md` §5.

**Estado:** `DIAGNOSED` (24/09, mismo día). Dos causas: (1) **bug**: la ventana de 2 días de candles
dejaba sin OI a strikes sin operaciones recientes (call 515 OI 97 → 0); fix listo en GaleCore
`fix/gex-oi-lookback`, Codex APPROVE, PR a la espera del owner (GC-0003); (2) **no bug**: strikes de $1
recién listados y calls muy dentro del dinero con OI 0 real (verificado contra IBKR). Pendiente: medir el
impacto en el GEX global sobre la misma foto del mercado. Captura original abajo.

**Estado original:** `CAPTURED` (decisión del owner en GC-0002, 2026-09-24)

**Origen:** Codex C2 de GC-0002 pidió exigir cobertura de OI por lado en el net GEX del gate. Con los
contadores nuevos de `GammaExposureResponse` (`CallOiRequested/Received`, `PutOiRequested/Received`),
en vivo el 24/09 ~18:00 UTC el GEX de SPY (vencimiento 2026-11-20) recibió OI para **50 de 168 calls y
44 de 124 puts** de la banda de |delta| 0.02–0.98, igual en cuatro corridas. `TryParseValidOpenInterest`
descarta el OI ≤ 0, así que no se distingue un OI cero real de un candle que no llegó. El owner eligió
mantener en el gate la regla mínima (griegas completas + OI de los dos lados) y declararlo.

**Qué es:** averiguar si el OI faltante es cero real o dato perdido (candles sin OI, cupo de
suscripción, lotes que vencen), y según eso: registrar el cero como dato, o reintentar/marcar el
faltante. Después, definir con evidencia qué cobertura exige el gate.

**Relación:** mismo cálculo que `BL-002` (escala) y `BL-011` (corte post-cierre). Afecta a todo
consumidor del GEX de GaleCore, no sólo al runtime.

**Entry gate:** GC-0002 cerrado y decisión del owner.

## BL-015 — 403 de Tastytrade en los endpoints de cuenta que llama `RpfLoopService`

> **Destino (propuesta única, 05/10/2026):** P1-D1 (diagnóstico); arreglo con la cuenta real. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED` (owner, 2026-09-25; observado en GC-0004)

**Origen:** corridas de GC-0004 en GaleCore Dev, 25/09. En sesión de mercado, cada tick de `RpfLoopService`
falla con `AccountPositionsHandler Error: … 403 (Forbidden)` y `AccountBalancesHandler Error: … 403 (Forbidden)`
("RpfLoop: fallo evaluando SPY; emito estado de error"). Conteo en los logs locales de la API de esa sesión
(`%TEMP%/gc0004-*-api.log`, fuera de git): 68 de posiciones y 85 de balances; **cero** en las corridas fuera de
sesión del 24/09 (`run0`, `run0b`, `env1`), porque el loop sólo evalúa en sesión. Los datos de mercado (quotes,
cadenas, GEX) funcionaron en las mismas corridas; el runtime SHADOW no se ve afectado.

**Qué se sabe y qué no:**
- **Sólo hay evidencia en desarrollo:** API local contra el proyecto Supabase GaleCore Dev. Sin usuario en la
  request (el loop corre sin token), `AccountPositionsHandler` resuelve la credencial de sistema y, si no la
  hay, cae a la configuración (`Tastytrade:AccountNumber` y el refresh token de user-secrets); GaleCore Dev no
  tiene la fila `is_system` de `accounts` (verificado el 25/09: `accounts` vacía, 0 filas; en producción la
  credencial de sistema sale de esa fila, según `GaleCore/CLAUDE.md`). Hipótesis sin verificar: la credencial o el
  número de cuenta que usa el loop en local no tienen acceso a esa cuenta.
- **Producción: sin evidencia en ningún sentido.** No se revisaron logs del VPS; no se supone que ocurra ni que
  no ocurra.

**Qué es:** determinar qué credencial y qué número de cuenta usa el loop en cada entorno, si el 403 existe en
producción (logs del VPS en sesión) y, si es sólo del entorno local, documentar cómo configurarlo o que el loop
lo informe como estado esperado en vez de error por tick.

**Entry gate:** decisión del owner de abrirlo como work item de GaleCore. No es de I3 ni lo bloquea. Toca GaleCore.

## BL-016 — Mejoras visuales de la pestaña SHADOW del monitor

> **Destino (propuesta única, 05/10/2026):** P1-10. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED` (owner, 2026-09-25)

**Origen:** recorrido del owner de la pestaña SHADOW (GC-0004, I3) contra GaleCore Dev: "requiere mejoras
visuales pero anda". Evidencia de cómo se ve hoy: `GaleCore/docs/evidence/gc-0004/walk1/walk-3-shadow.png`.

**Qué es:** las mejoras concretas las define el owner al abrirlo. Observado al hacer el recorrido headless, para
considerar: las horas de las tablas salen en la hora local del navegador y el reloj del encabezado en ET; con
varias instancias o versiones, la pantalla muestra sólo la RUNNING (ver addendum de `BL-007`). Las métricas
siguen calculándose en la API (el front no calcula).

**Entry gate:** GC-0004 cerrado y lista de mejoras del owner. Toca GaleCore (monitor).

## BL-017 — Fuentes externas pendientes en GaleCore: CBOE, EDGAR, Tesoro, series de FRED y BLS

> **Destino (propuesta única, 05/10/2026):** U-04, U-07, U-68 → P1-D2 · U-06 (noticias) → Después. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED` (owner, 2026-10-03: «dejá detallado cómo retomar lo de CBOE y EDGAR después»)

**Origen:** Producto 1, fase 1b (roadmap §4). El calendario macro y el de la Fed ya están en GaleCore (GC-0006,
`Data/Fred/ReleaseDates` y `Data/Fed/FomcMeetings`). Las otras fuentes se postergan hasta que un caso real las pida, para
seguir con los agentes del usuario (fase 2).

**Qué falta y para qué:**

| Fuente | Para qué | Tamaño | Endpoint propuesto |
|---|---|---|---|
| **CBOE**: historia diaria de VIX, VVIX y SKEW | Percentiles de régimen, `tail_score` con historia propia, backtests | Chico (3 CSV con el mismo formato) | `Data/Cboe/History?index=VIX\|VVIX\|SKEW&from=` |
| **SEC EDGAR**: presentaciones (8-K, 10-Q, 10-K) y fundamentales XBRL | Análisis fundamental (NVDA y otras), estrategias de acciones, curador | Medio (3 endpoints, User-Agent obligatorio, ≤10 req/s, de ticker a CIK) | `Data/Sec/Filings?ticker=`, `Data/Sec/Facts?ticker=&concept=` |
| **Tesoro** (Fiscal Data y curva diaria) | Tasa libre de riesgo oficial; subastas en la tabla de eventos | Chico a medio | `Data/Treasury/YieldCurve?from=`, `Data/Treasury/Auctions?from=&to=` |
| **Series de FRED** | Investigación de contexto (tasas reales, breakevens, spreads de crédito) | Chico (`FredApiProvider` ya tiene series y observaciones) | `Data/Fred/Series/{id}`, `Data/Fred/Series/{id}/Observations?from=` |
| **BLS** | Empleo, CPI y PPI de la fuente oficial, con detalle por componente | Chico (mejor con clave gratuita) | `Data/Bls/Series?ids=&from=` |

**Cómo retomar (la receta ya se probó con GC-0006):**
1. **Rama desde `master` de GaleCore**, una por fuente (`feature/GC-00NN-<fuente>`), en un worktree
   `.worktrees/galecore/GC-00NN`. Es aditivo: no toca endpoints existentes y puede subir con un PR chico.
2. **Proveedor** en `DataFeed.Infrastructure/Providers/<Fuente>/`, siguiendo el modelo de `Fed/FedCalendarProvider.cs` y
   `Fred/FredApiProvider.GetReleaseDatesAsync`. Una fuente caída o que cambió de forma lanza `UpstreamSourceException`,
   que el middleware devuelve como 502 `UPSTREAM_SOURCE_UNAVAILABLE`; nunca una lista vacía. La URL de procedencia va
   sin clave. Las claves y el User-Agent van en la configuración, nunca en el código.
3. **Handler** en `DataFeed.Application/Data/<Fuente>/...`, que devuelve `SourcedResponse<T>` (source, upstreamUrl,
   retrievedAt, asOf, sha256, notes, data). **Endpoint** en `DataController` con el tag `Data.Sources`.
4. **Tests** con respuestas grabadas (`MacroCalendarSourcesTests.cs` es el modelo), incluido el caso «cambió de forma»,
   y una prueba en vivo opt-in (`GALECORE_LIVE_SOURCES=1`).
5. **Merge a `local/integracion`**, `dotnet test` y reinicio de la API Dev desde `GaleCore/` (lo hace el owner).
6. **En GaleCore-AI:** capacidad en `capabilities/contracts.py` y en la ruta de `dispatcher.py`; en `config/sources.yaml`,
   pasar la entrada `requested` (`cboe`, `sec_edgar`, `treasury`, `bls`) a `covers` de `galecore` y borrarla; actualizar
   los `data_needs` del catálogo que la nombren; `catalog --check` y `tests/unit/test_data_map.py`.
7. **Caso real** que la use de punta a punta (por ejemplo, un análisis de NVDA para EDGAR o un percentil de VIX para CBOE).

Contrato completo y acceso probado el 30/09: `docs/engineering/HANDOFF-GALECORE-FUENTES.md` del workspace (§3, §5, §7).

**Entry gate:** un caso concreto que necesite la fuente (una skill, un agente o una estrategia), o tiempo libre entre
entregas. No requiere decisión nueva del owner: el alcance ya está aprobado (Producto 1, fase 1b).

**Addendum 15/10 — modelo de decisión (Sistema 1) con las noticias y los 8-K.** El owner quiere tener noticias, 8-K y
demás «de última», y con ellas un modelo de decisión que responda preguntas cerradas sobre texto (análisis: WS-0006,
`knowledge/research/2026-10-05-modelos-de-decision.md`; U-64). Hoy no paga: el harness ya filtra por código antes del
modelo (`tasks.py`: atención diaria, oportunidades e historia no llaman al modelo sin novedad) y hubo ~29 corridas con
modelo en dos semanas; las condiciones numéricas (GEX, régimen, liquidez, datos corruptos) siguen en código. Paga
cuando entren noticias/8-K en volumen. Diseño a llevar entonces: por texto, pregunta cerrada («¿toca lo abierto o una
estrategia? sí / no / información insuficiente»), opciones fijas, acción derivada en código, confianza baja → recién ahí
Sonnet o el owner, cada decisión registrada (formato de P1-01). Orden: primero Haiku con salida forzada (sin proveedor
nuevo); Jev/Clef/Decisions API sólo si hace falta probabilidad calibrada por opción. Se abre junto con la fuente de
noticias o EDGAR; también aplica si el chat del hub clasifica listas largas pagando Sonnet.


**Addendum 15/10 (b) — estado y fuentes para los avisos de la cartera real (WS-0036).** Verificado en la API Dev el
15/10: las cinco fuentes de la tabla ya tienen endpoint en GaleCore (`Data/Cboe/IndexHistory`, `Data/Sec/{Company,Facts,Filings}`,
`Data/Treasury/{YieldCurve,Auctions/Upcoming}`, `Data/Fred/Series`, `Data/Bls/Series`). Lo que pide ahora el owner es
avisar lo que puede mover drásticamente la cartera real (exposición por factor × evento) y para eso faltan:

| Fuente | Para qué (ejemplo del owner) |
|---|---|
| Calendario de balances de empresas | «Mañana presenta Nvidia»: avisar si pesa en lo que tenemos |
| Composición de ETF (pesos) | Exposición por factor: cuánto de SPY es tecnología o una empresa |
| Bancos centrales fuera de la Fed (BoJ, BCE…) | «Japón mueve tasas»: carry y equity |
| Agenda de discursos de la Fed (chairman) | «Mañana habla el chairman»: riesgo de evento |
| Noticias (U-06) | «Pasó esto»: lo que no está en ningún calendario |
| Riesgo global: GDELT (noticias del mundo cada 15 min), GPR y EPU | Termómetro y lupa de riesgo geopolítico; buzón 14/10 «para analizar después, no decidido» |

**Regla del owner (15/10):** si es una API, va a GaleCore con la receta de arriba; si es un MCP, se conecta a la cuenta y
se activa (no se reimplementa). Antes de elegir: ver si es gratis y qué cubre (U-68). Hay MCPs conectados a la cuenta de
Claude que cubren parte (FMP, Alpha Vantage: balances, ETFs, noticias); falta decidir si se usan y cómo entran sin romper
«los datos vienen de GaleCore».

**Addendum 19/10 — qué quedó de WS-0042 (balances y noticias).** Hecho: calendario de balances, consenso, sector y
dividendos (tajada 1, 16/10) y EPU declarada (19/10: `USEPUINDXD` por `macro.fred_series`; se lee el promedio de 30 días
contra el de 12 meses porque el día suelto es muy ruidoso). Queda acá, sin fecha, lo que el owner decidió no abrir
todavía (análisis de valor y esfuerzo en `docs/engineering/work-items/WS-0042-fuentes-balances-y-noticias.md`):

| Pieza | Fuente y límite | Se abre cuando |
|---|---|---|
| Noticias por ticker (AC-4 de WS-0042) | Finnhub, clave gratuita que saca el owner: 60/min, 1 año de noticias de empresa; **licencia no comercial**, revisarla antes de abrir a otros usuarios. Respaldo: Marketaux (~100/día). Hace falta endpoint con procedencia, caché y límite | Un caso real falla por no saber qué pasó con una empresa |
| Composición de ETF | SSGA publica el xlsx diario de SPY (probado 15/10); QQQ (Invesco) e IWM (iShares) sin probar; un formato por emisor | El owner quiere medir la exposición de la cartera por empresa |
| Agenda de la Fed | RSS de discursos (200); la agenda futura está en HTML | Un caso de aviso de evento la necesita; valor bajo |

---

## BL-018 — Orden de los tres repos pensando en la forma de trabajo final

> **Destino (propuesta única, 05/10/2026):** Después de Producto 1. Índice: `roadmap/README.md` §5.

**Estado:** `CAPTURED` (owner, 2026-10-04: «habría que rever todo eso en algún momento para dejarlo también ordenado»)

**Origen:** al armar el inventario del 04/10, el owner notó que la estructura misma nos frena: desarrollamos el
ecosistema GaleCore (GaleCore-AI + GaleCore back/front) con la forma de trabajo de `galecore-workspace`, y ninguno de los
tres está ordenado para cómo vamos a trabajar al final. Según el owner, eso afecta los resultados: no avanzamos de forma
óptima.

**Qué revisar:**
- **GaleCore (back/front):** tiene archivos, markdowns y piezas de IA que no le corresponden. A primera vista: `agentes/`,
  `catalogo/`, `memoria/`, `estrategias/`, `research/`, `claude.md` y las skills `gc-*` en la raíz del repo, junto a
  `source/`. Decidir qué es de la plataforma, qué es de GaleCore-AI y qué es historia.
- **galecore-workspace:** cosas desordenadas (`archive/`, `docs/`, `INICIO.md`, `tests/`, `tools/` en la raíz junto al
  roadmap y las decisiones). Faltan lógica, ingeniería y arquitectura del propio proyecto: qué vive en el workspace y qué
  en cada repo, cómo se coordinan, cómo se trabaja con agentes. `ENGINEERING.md` §1 tiene la regla de ubicación, pero
  no se aplicó a lo que ya existía.
- **GaleCore-AI:** se está reordenando con el inventario (objetivo, plan de Producto 1 y backlog); tiene que quedar con
  sus propios documentos de repo (README, arquitectura, cómo correrlo) coherentes con eso.

**Resultado buscado:** cada cosa en el repo más chico que la contiene; cada repo con un README que diga qué es y cómo se
trabaja; una sola fuente por tema; nada se pierde (lo viejo pasa a historia con enlace, no se borra sin revisar).

**Entry gate:** después de fijar el objetivo y el plan de Producto 1 (inventario del 04/10,
`roadmap/proposals/INVENTARIO-2026-10-04.md`), para ordenar contra la forma de trabajo final y no contra la de hoy.
Tocar GaleCore se hace en `local/integracion`, sin push.

**Aceptación:** un mapa de cada repo (qué hay, a qué repo pertenece, qué se mueve, qué queda como historia), aprobado
por el owner antes de mover archivos; después del movimiento, los tests de los repos pasan y los enlaces de los
documentos vigentes resuelven.

## BL-019 — Bienvenida: el usuario explicita sus convenciones, objetivos e intereses la primera vez

**Origen:** owner, 12/10 (WS-0028, E1). Convenciones, objetivos y temas de interés son propias de cada usuario; el producto
tiene que garantizar que las explicite, p. ej. con un «hola» en un Lab personal que dispare el setup de primera vez.

**Hoy:** el espacio del usuario (`space put/list/show`) ya guarda objetivos y convenciones por usuario, pero nada detecta
que falten ni las pide. El hook de inicio del Lab sólo imprime lo que hay.

**Alcance propuesto (no implementar antes del entry gate):**
1. El hook de inicio declara «setup incompleto: falta X» cuando el espacio no tiene objetivos, convenciones o temas de interés.
2. Una skill `bienvenida` (se activa con el saludo y ese estado): pocas preguntas, propone el texto de cada pieza y guarda
   sólo lo que el usuario confirma, con `space put` y sus palabras textuales.
3. El perfil de riesgo (capital, límites, mandato) queda **fuera**: la bienvenida remite a él, cambiarlo exige aprobación.
4. Temas de interés: convención de texto libre, sin tipo nuevo en el espacio (revisar si hace falta tras usarla).

**Entry gate:** cerrar la tanda de pruebas de WS-0028; es producto de cara al usuario, no un arreglo de la prueba.

**Aceptación:** proyecto personal nuevo con espacio vacío + «hola» → el setup se completa con lo que el usuario confirma;
una sesión nueva respeta lo guardado sin recordárselo; nada se guarda sin confirmación; el perfil de riesgo no cambia.

**Nota:** el 12/10 se guardó por error una «convención de respuesta» como perfil v10; se movió al espacio
(`convention/formato-de-respuesta`). La v10 queda en el historial del perfil, superada en contenido por la pieza del espacio.

## BL-020 — El harness sabe qué hora es y cuándo abre y cierra cada mercado

**Origen:** owner, 12/10 (WS-0028). **Prioridad: crítica, reduce costos; hacerla antes de cerrar Producto 1.**

**Hoy (verificado 12/10):** la sesión L–V 09:30–16:00 Nueva York está escrita a mano en `contracts/task.py` y la usan sólo
las tareas programadas; `state` dice «mercado cerrado» y `story` evita el GEX en fin de semana. El asistente de una
conversación **no tiene reloj ni calendario**: pide datos en vivo y repite comandos pesados sin saber si el mercado está
abierto. No hay calendario por país, feriados ni medias ruedas.

**Alcance propuesto:** una función de calendario de mercados en GaleCore (país/mercado, zona horaria, horario regular y
extendido, feriados, medias ruedas, próxima apertura/cierre), servida por API. El hook de inicio del Lab y el CLI imprimen
«ahora: <hora local y de cada mercado que opera el usuario> · SPY/IWM: abierto|cerrado, abre/cierra a las …». Las skills
la usan para no pedir datos en vivo con el mercado cerrado (usar el último cierre, fechado) y para elegir qué consultar.
Los mercados que cubre salen de lo que el usuario opera (perfil/espacio), no de una lista fija.

**Aceptación:** con el mercado cerrado una conversación no repite consultas en vivo y declara «último cierre del …»;
feriado y media rueda de EE. UU. correctos; un segundo país configurable sin tocar código de skills; el tiempo y los
comandos por pedido bajan de forma medible frente a la línea base (Q1–Q9 del 12/10).

## BL-021 — El harness guía: no gasta consultas inútiles y exige el «para qué»

**Origen:** owner, 12/10 (WS-0028), aclarado el mismo día. **Hacerlo como plan antes de cerrar Producto 1** (junto con
BL-020 y BL-022; todavía no está en `roadmap/README.md` §3: el plan único lo decide el owner).

**Dos ideas, una sola metodología de respuesta:**

1. **No salir a buscar lo que sabemos que no hay.** Ante un pedido que GaleCore no puede traer ahora (mercado cerrado,
   dato no disponible, feriado), el harness responde sin gastar comandos: «no hay dato en vivo porque el mercado está
   cerrado; el último registrado es X, de tal fecha/hora». Depende de BL-020. Mismo criterio para lo ya consultado en la
   sesión o guardado hoy (no repetir GEX, paquetes ni catálogo) y para archivos o proyectos que no existen.
2. **Guiar, no sólo contestar.** El harness discute el pedido: entiende y pregunta el **para qué** (qué decisión
   toma el usuario con la respuesta), critica lo que no sirve para ese fin, propone el pedido mejor y explica por qué.
   Así el usuario aprende y se acostumbra a tener claro para qué pide algo. Sin bloquear: si el «para qué» no está, responde
   igual con lo mínimo útil y lo pregunta al final.

**Alcance (medir antes de tocar):**
1. Línea base por pedido tipo (Q1–Q10, serie E) desde las trazas de `docs/engineering/evidence/WS-0028/`: comandos,
   tiempo, tokens, costo. En la 2.ª tanda los turnos fueron de 16 a 157 s.
2. «Estado del día» precalculado y fechado (posiciones, exposición, avisos, eventos próximos) que se lee de una vez.
3. Regla de método en `PRODUCT.md`/skills: cuándo se responde con el último dato registrado, cuándo se pregunta el para
   qué, cómo se critica un pedido sin frenar.
4. Rutas baratas por tipo de pedido (modelo, esfuerzo, subagente Haiku) con criterio de calidad fijo.

**Aceptación:** tiempo y comandos por pedido tipo bajan frente a la línea base sin perder los siete ejes del guion;
con el mercado cerrado no hay consultas en vivo y la respuesta dice «último dato: …»; ante un pedido sin propósito claro,
el harness lo pregunta o lo propone sin bloquear; un pedido repetido en el día se responde desde lo ya consultado.

## BL-022 — Retroalimentación automática hacia GaleCore: qué se pidió y no teníamos

**Origen:** owner, 12/10 (WS-0028, E4). Cuando el usuario pide algo que GaleCore no cubre (dato, cálculo, análisis, cruce
de información, acción), el harness **no sale a buscar a la web ni bloquea el trabajo**: dice «esto no está abordado por
GaleCore», sigue con lo que sí hay y deja un registro automático para el desarrollo de GaleCore. Con el tiempo, ese registro
dice qué endpoint, cálculo o análisis construir según la necesidad real (no sólo APIs).

**Hoy:** `feedback add` guarda comentarios del owner sobre un resultado; `inbox add` guarda ideas del owner; el catálogo
declara faltantes estáticos (`data_needs … missing`). Ninguno registra, en tiempo de uso, un pedido concreto sin cobertura.

**Alcance propuesto:**
1. Un registro de faltantes (`gap`) con: qué se pidió en palabras del usuario, para qué (BL-021), qué tipo de faltante
   (dato / cálculo / análisis / cruce / acción), qué se hizo en su lugar, fecha, proyecto y frecuencia.
2. Lo escribe el harness solo (sin pedir permiso) cada vez que declara un faltante; deduplica y cuenta repeticiones.
3. Una vista/consulta para el desarrollo de GaleCore: faltantes ordenados por frecuencia e impacto, listos para convertirse
   en backlog de GaleCore. Los datos de la web no se consultan para llenar el hueco.

**Aceptación:** un pedido sin cobertura produce la respuesta honesta, la continuación del trabajo y un registro único con
contador; el mismo faltante pedido de nuevo suma al contador; ninguna consulta web.

## BL-023 — `state` dice si una estrategia detenida sigue ejecutando salidas

**Origen:** hallazgo 6 de WS-0028 (12/10, Q6). Para ver más adelante; sin fecha.

Ante «¿pauso la estrategia?» una sesión confirmó leyendo código de GaleCore que una estrategia detenida sigue ejecutando
stops y otra lo dio por «sin verificar». Debería salir de `state` (API), no de leer código.

**Aceptación:** `state` indica por estrategia si, detenida, sigue ejecutando salidas/stops sobre sus posiciones abiertas.

## BL-024 — El aviso de evento guarda el precio del subyacente al disparar

**Origen:** hallazgo 8 de WS-0028 (12/10, Q7). Para ver más adelante; sin fecha.

El aviso de evento (p. ej. CPI) no guarda el precio del subyacente cuando se dispara, y después no se puede juzgar cómo
estaba la posición en ese momento.

**Aceptación:** el aviso queda con símbolo, precio y hora al disparar, visibles al analizarlo.

## BL-025 — Estudio de eventos (elecciones, datos macro)

**Origen:** borrador de casos CU-08 (06/10) e idea del buzón del owner sobre las elecciones de medio término; ordenado el
12/10 (D-0011). Se revisa al cerrar Producto 1.

Qué pasó en el mercado alrededor de eventos comparables del pasado (elecciones, CPI, FOMC), con dataset, cálculo y límites
estadísticos explícitos; no es un backtest general.

**Aceptación:** un primer estudio reproducible con fuente, muestra y conclusión limitada a lo que la muestra soporta.

## BL-026 — Transmisión macro y escenarios por horizonte

**Origen:** borrador de casos CU-04/CU-05 (06/10); ordenado el 12/10. Se revisa al cerrar Producto 1.

Explicar cómo un dato macro llega a precios y volatilidad, y escenarios a corto, medio y largo plazo separando lo medido
de lo explicativo.

**Aceptación:** distingue qué está medido y vigilado en GaleCore y qué es explicación.

## BL-027 — Vistas de análisis guardadas y actualizables

**Origen:** borrador de casos CU-18 (06/10); relacionado con U-52/U-53. Se revisa al cerrar Producto 1.

Guardar una vista (tabla o gráfico) y volver a pedirla con datos nuevos.

**Aceptación:** la vista guardada se reabre con el dato actualizado y su fecha.

## BL-028 — Posición en el Lab: payoff, tiempo y volatilidad

**Origen:** borrador de casos CU-19 (08/10; referencia de interacción OptionStrat) y `FRONT-GALECORE-INTEGRAL.md` §25.4.
Se revisa al cerrar Producto 1.

Construir o abrir una posición de opciones y ver cómo cambian riesgo y resultado con precio, tiempo y volatilidad;
comparar alternativas.

**Aceptación:** distingue vencimiento de valuación previa, declara supuestos y no confunde simulación con pronóstico.

## BL-029 — Limpieza de datos de prueba antes de lanzar

**Origen:** owner, 14/10 (WS-0036): «después vamos a tener que borrar todo lo de test, chats también». Se hace al final,
antes de lanzar, porque faltan más pruebas.

Borrar lo creado para probar: estrategias e instancias SHADOW de prueba (`shadow_runtime_test_v1`, `shadow_runtime_test_v2`
y las que se sumen), sus posiciones y evaluaciones; chats y proyectos de prueba del Lab; restos de casos del harness
(`knowledge/`, evidencias de prueba que no sean registro).

**Aceptación:** inventario de lo que se borra revisado por el owner antes de borrar; en Dev primero; nada real ni de
SHADOW productivo; producción sólo con aprobación explícita.

## BL-030 — Gestor de riesgo integral

**Origen:** owner, 16/10 (WS-0037), al ver dos topes distintos en un mismo caso: «el riesgo debería ser por cartera
total y por estrategia [...] tenemos que tener una especie de gestor de riesgo que nos monitoree de forma integral todo
[...] laburarlo como un punto en profundidad e importante». Retoma el «gestor de riesgo» del addendum 30/09 de BL-007 y
cruza con BL-008 (cartera integral). **Prioridad: alta (owner); lugar en el plan, a decidir por el owner.**

**Hoy hay tres juegos de topes que no se hablan** (verificado 16/10):

| Dónde | Por operación | Total | Sobre qué |
|---|---|---|---|
| Perfil del trader v10 (GaleCore-AI) | 5 % | 50 % | Valor real de la cuenta (`netLiq`, owner 15/10) |
| Reglas core de GaleCore (`galecore_rules_core.json`, `risk_limits`) | 1,5 % | 4,5 % («calor de cartera»), máx. 2 posiciones | Valor de la cuenta |
| RPF (`galecore_rules_rpf.json`) | 3,5 % | 7 % | Valor de la cuenta |

El modelo los muestra juntos y el trader no sabe cuál manda (caso `cuenta-real-codex`, 15/10: perfil 5 % y GaleCore 4,5 %).

**Lo que tiene que resolver:** un solo lugar que defina y vigile el riesgo de la cuenta real y de SHADOW por separado
(nunca se mezclan, `PRODUCT.md` «Límites»): tope total de la cartera, tope por estrategia (cada una con su presupuesto dentro del total), tope
por operación y reserva para ajustes; qué tope manda cuando chocan; vigilancia continua (no sólo al preguntar) con aviso
cuando algo se pasa, y vista en el front. Cálculo y vigilancia en GaleCore; criterio y explicación en GaleCore-AI.

**Aceptación:** con la cartera real de hoy, una vista dice riesgo total contra tope, riesgo por estrategia contra su
presupuesto y qué posición lo excede, con una sola fuente de topes; el chat y el Inicio muestran lo mismo.

---

## BL-035 — Panel vivo junto al chat: varias estrategias por proyecto (repensar el «Mapa»)

**Estado:** pendiente, para más adelante; primero análisis de casos de uso, sin implementación ni cambio del orden del plan.
**Origen:** owner, 28/10/2026: «hoy 1 proyecto tiene lugar para 1 estrategia, ¿qué pasa si tenés varias? [...] el Mapa como está hay que rediseñarlo [...] dejate un BL [...] le daría una vuelta de rosca primero analizando casos de uso y qué queremos que sea ese panel vivo a la derecha, con qué fin y qué valor aporta al lado del chat».
**Target:** host del Lab (`galecore-lab/lab-workspaces.js`: `latestMapa`/`readMapa`/`parseMapa` y la instrucción de reescritura del turno), front del monitor (`components/lab/LabMapa.tsx`, `LabFilePanel.tsx`, `pages/Lab.tsx`) y método de ideas y estrategias (`galecore-ai/config/skills/strategy-design/method.md`, «Mapa de la idea»).
**Hoy:** cada proyecto tiene un solo mapa (`memory/mapa-<tema>.md`, 8 partes) que el agente reescribe en cada turno; el Lab toma el último y lo muestra a la derecha; desde el 28/10 el «Mapa» sólo aparece en proyectos de estrategia. Un proyecto de investigación con varias estrategias ligadas no tiene dónde ponerlas: se pisan en el mismo mapa o se pierde cuál es cuál.
**Preguntas a responder antes de diseñar:**

| Pregunta | Opciones a evaluar |
|---|---|
| ¿Qué tipos de proyecto hay? | De una estrategia · de investigación con varias estrategias ligadas · otros (seguimiento de cartera, estudio de un evento) |
| ¿Dónde vive cada estrategia? | Como archivo propio dentro del proyecto (una por archivo), con el proyecto como índice |
| ¿Qué es el panel de la derecha? | Mapa fijo que se reescribe · panel que se abre al clickear (como los archivos y vistas ya hechos) · índice del proyecto con acceso a cada estrategia |
| ¿Para qué está al lado del chat? | Estado vivo de la idea mientras se conversa · referencia rápida · lugar de decisión (pasar a SHADOW, comparar) |
| ¿Qué se reescribe en cada turno? | Sólo la estrategia que el turno trabaja, no todo el proyecto (costo y riesgo de pisar) |

**Entry gate:** cuando el owner priorice el rediseño; antes, repasar con él casos reales de los proyectos que ya existen (uno de estrategia y uno de investigación).
**Aceptación del análisis:** una tabla de casos de uso con qué muestra el panel en cada uno y para qué, aprobada por el owner; recién después el diseño (dónde viven las estrategias, cómo se abren y qué escribe el agente por turno), sin romper los mapas existentes.

---

## BL-041 — Chat y harness en producción: ¿suma frente a Claude sin harness, fuentes y gasto?

**Estado:** `CAPTURED`; sin empezar.
**Origen:** fase 3 de WS-0106; se abrió como WS-0112 (23/11) y el owner la pasó a BL el 03/12 para cerrar frentes.
**Qué:** 5–6 pedidos reales de varios turnos en el Lab de producción y los mismos a Claude sin harness; por pedido,
tiempo, llamadas, tokens y si usó las fuentes en orden (GaleCore primero). Responde: ¿el harness suma?, ¿usa bien las
fuentes?, ¿gasta de más?, y qué se recorta del contexto. El chat arranca con Opus · esfuerzo Medio por defecto
(hallazgo #29 de WS-0106).
**Fuera:** arreglar lo que salga (cada hallazgo es su pieza).
**Entry gate:** cuando el owner la pase a Próximo.
**Aceptación:** una tabla por pedido (con harness / sin harness: tiempo, tokens, fuentes, calidad) y una lista de
recortes o cambios propuestos, revisada con el owner.

---

## BL-040 — Aviso por mail cuando el egress de Supabase o una consulta repetida se pasan de lo normal

**Estado:** `CAPTURED`; sin implementación.
**Origen:** owner, 29/11/2026, tras BF-0023 (el loop de 60 s del Lab leyó ~150 MB/día del Space durante ~1 mes y nadie
se enteró): «quiero que tengamos una alerta o aviso para que si algo gasta más de lo que corresponde, o algo está
corriendo cada 5 minutos de forma innecesaria, nos avise». Se abrió como WS-0115 y el owner la pasó a BL el 03/12.
**Target:** VPS de la API (un script y un timer diario); base de prod `vsbnukptdvsyhujgtook`.
**Qué:** un chequeo **una vez por día** que mira las últimas ~24 h y **manda un mail a los dos owners sólo si hay algo
anormal**: (1) egress estimado del día por encima de ~100 MB (objetivo <5 GB/mes); (2) una misma consulta corrida muchas
veces sin necesidad (p. ej. >300/día de contenido del Space fuera de rueda; BF-0023 hacía 1.440/día). El mail nombra al
culpable en palabras, cuántas veces, MB estimados y la comparación con el día anterior.
**Cómo medir:** foto diaria de `pg_stat_statements` (`queryid, calls, rows`) guardada en el VPS y diferencia con la
anterior; bytes ≈ filas × tamaño medio (Space: `avg(octet_length(content))` por kind). Consultas conocidas:
`5265335122346590372` = `GET Space?kind=`, `5848470632444495166` = `GET Space` completo, `9122856665578635134` = una pieza
por clave. Primero verificar que el rol puede leer `pg_stat_statements` (`pg_read_all_stats`); si no, Management API de
Supabase con token de la org.
**Decisiones del owner antes de codear:** con qué se manda el mail (SMTP de Gmail con contraseña de aplicación, Resend
gratis u otro: es credencial/gasto), las dos direcciones y los umbrales finales.
**Fuera:** panel en el monitor, otros canales, corregir lo detectado (cada hallazgo es su `BF-`).
**Entry gate:** cuando el owner la pase a Próximo.
**Aceptación:** con un día normal no llega nada; forzando un umbral bajo llega un mail que nombra la consulta, sus
llamadas y MB estimados; el timer no deja nada corriendo entre pasadas.

---

## BL-039 — Skills por carpetas y ajustes de Agentes y Programadas (feedback UX del video 11/11)

**Estado:** pendiente; sin implementación ni cambio del orden del plan.
**Origen:** owner, 11/11/2026, video recorriendo Tuqui y una UI web de Claude Code como referencia para el Lab (buzón
`2026-11-11-feedback-ux-video-11-11-recorrido`); pidió dejarlo como BL.
**Target:** GaleCore (monitor): `components/settings/SkillsView.tsx`, `pages/Agentes.tsx` (agentes y programadas).
Sobre todo front: el formato de carpeta de skill (`skill-folder/1`, con sus archivos) ya existe desde WS-0099.
**Hoy:** las skills se listan con filtro y buscador; las que tienen código muestran sus archivos uno por uno, pero se
editan en un solo cuadro de texto («Instrucciones en Markdown»). Los agentes eligen skills, instrucciones, herramientas
y modelo. Las programadas corren todos los días, lunes a viernes, días elegidos o cada 1 h, con modelo.

| Qué | Lo que pidió el owner | Prioridad |
|---|---|---|
| Editor de skill por carpetas | Árbol navegable como las skills de Anthropic (`SKILL.md`, README, `scripts/`, `references/`), editable archivo por archivo; nada de todo en un textarea | Eje de la pieza |
| Lista de skills | Más compacta («este es el tamaño ideal»), filtros Todas/Workspace/Personal/Compartida, menú por fila: probar, editar, compartir, desactivar, historial; importar desde `.zip` | Alta |
| Agentes | Elegir conectores y skills en una ventana con buscador; adjuntar archivos | Media |
| Programadas | Sumar «una vez por mes» y cuánto piensa el modelo | Media |

**Fuera (ideas aparte, no entran acá):** Biblioteca con «Nuevo artefacto» desde plantilla (Informe / Presentación /
One-pager, ligado a skills; el owner lo dijo como nice to have) y vista tipo Claude Code web en el Lab (resumen
automático de la conversación, explorador de archivos grande).
**A verificar al empezar:** si importar `.zip`, adjuntar archivos al agente y «cuánto piensa» en programadas necesitan
un campo o endpoint nuevo; si alguno lo pide, va acotado en el back de GaleCore antes del front.
**Entry gate:** cuando el owner la pase a Próximo.
**Aceptación:** una skill con carpeta se abre como árbol, se edita y guarda un archivo sin tocar los demás, y el
resultado corre igual en el Lab; la lista entra en una pantalla con filtros y menú por fila; un agente se arma
eligiendo conectores y skills desde la ventana con buscador; una programada mensual se guarda y figura con su próxima
corrida; todo mirado en el navegador (:3039) antes de mostrarlo.

---

## BL-038 — Cadena de opciones en vivo en el front

**Estado:** pendiente, para más adelante; sin implementación ni cambio del orden del plan.
**Origen:** owner, 06/11/2026 (idea del buzón `2026-10-30-evaluar-un-panel-junto-al-chat`); el 10/11 pidió dejarla como
backlog y no como pieza.
**Target:** GaleCore (monitor). Sólo front: el back ya existe.
**Hoy:** `GET Tastytrade/OptionChains` (`DataController.cs`) da vencimientos y strikes con el símbolo de streaming de cada
call y put; el socket `MarketDataHub.Subscribe(symbol, includeGreeks)` entrega Trade, Quote y Greeks en vivo por DxLink,
también de opciones; el monitor ya lo consume en el watchlist (`useMarketSocket.ts`) y GEX arma los símbolos de la cadena.
No puede ser un HTML generado por el motor: el HTML del Lab corre aislado, sin sesión, y no se conecta al socket.

**Lo que hay que resolver:** dónde se ve (pestaña en Mercado, panel junto al chat o ambos) y cuántos strikes alrededor
del precio (propuesta: ~20; medir cómo responde DxLink).
**Entry gate:** cuando el owner priorice y decida dónde se ve.
**Aceptación:** elegido un símbolo y un vencimiento, se ve la cadena (calls | strike | puts) con bid, ask, último y delta
actualizándose en vivo, sin recargar; al cambiar de símbolo o vencimiento, o cerrar la vista, se desuscribe lo anterior
(sin fugas en DxLink); con mercado cerrado o socket caído se ve el último dato con su hora y un aviso de una línea; sin
órdenes ni ejecución.

---

## BL-037 — Cartera consolidada de los tres brokers en GaleCore (Tastytrade, IBKR, IOL)

**Estado:** pendiente, para más adelante; sin implementación ni cambio del orden del plan.
**Origen:** owner, 06/11/2026, al chocar con la autorización de IOL por MCP en WS-0091: opera opciones en Tastytrade,
el largo plazo en dólares en IBKR y los pesos en IOL; quiere ver todo en un tablero consolidado de posiciones y que el
Lab lo lea desde GaleCore, sin depender de los MCP («dejalo como backlog»).
**Target:** GaleCore (fuentes externas y credenciales por usuario en el back; tablero en el monitor). El Lab y el
harness leen de GaleCore.
**Hoy:** Tastytrade ya está en GaleCore (posiciones y saldos por usuario, `/Data/Tastytrade/Account/*`, con «cuenta no
vinculada» / «clave inválida» en Conexiones). IBKR e IOL figuran en el catálogo de conexiones sólo como MCP.

| Broker | Cómo se conecta | Costo estimado |
|---|---|---|
| Tastytrade | Ya integrado | Sólo sumarlo al consolidado |
| IOL | API REST oficial (`api.invertironline.com`): usuario/contraseña → bearer de 15 min + refresh; portafolio y estado de cuenta | Bajo; el usuario activa la API en su cuenta |
| IBKR | Flex Web Service (token + query armada en el portal): posiciones, operaciones y saldos, sólo lectura, datos al cierre | Bajo; Client Portal API descartada (gateway corriendo y login diario con 2FA) |

**Lo que hay que resolver:** un modelo único de posición (activo, cantidad, costo, valor, moneda); conversión de pesos a
dólares (MEP o CCL: lo decide el owner); credenciales custodiadas en el servidor, por usuario.
**Corte propuesto:** 1) IOL en GaleCore; 2) IBKR Flex en GaleCore; 3) tablero consolidado y lectura desde el Lab.
**Entry gate:** cuando el owner priorice; antes, la cotización para pesos y las credenciales de cada broker.
**Aceptación:** el tablero muestra las posiciones de los tres brokers con su fuente y hora, en dólares con la cotización
elegida y cada broker identificable; el Lab responde «¿cómo está mi cartera?» con los tres sin usar MCP; sólo lectura,
sin órdenes; un broker caído se dice sin tapar a los otros.

---

## BL-036 — APIs de Argentina: qué fuentes tiene GaleCore y cuáles faltan (A3, por ejemplo)

**Estado:** pendiente; primero relevamiento, sin implementar ni cambiar el orden del plan.
**Origen:** owner, 01/11/2026, al preparar el caso «Argentina» de WS-0071: «tendríamos que ver de sumar las APIs de Argentina, nos faltan la de A3 por ej». Anotado como BL al cerrar WS-0071 (el caso «Argentina» lo recorre el owner aparte).
**Target:** datos de GaleCore (fuentes externas se implementan en GaleCore; el harness no consulta APIs) para los proyectos sobre Argentina: bonos soberanos en dólares, eventos con fecha (licitaciones, elecciones) y ADRs.
**Hoy:** el caso «Argentina» declara como faltante lo que GaleCore no tiene, sin ir a la web. No está relevado qué datos argentinos hay ya conectados.
**Preguntas a responder antes de diseñar:**

| Pregunta | Opciones a evaluar |
|---|---|
| ¿Qué datos argentinos ya hay en GaleCore? | Relevar endpoints y fuentes actuales (calendario, macro, ADRs vía mercado de EE. UU.) |
| ¿Qué falta para bonos, eventos y empresas? | Precios y curvas de bonos locales, mercado de capitales (A3), cauciones, dólar financiero, calendario de licitaciones |
| ¿Cómo se accede a cada fuente? | API con clave o contrato (se le pide al owner), feed público, sólo datos diarios o intradía |
| ¿Qué se necesita primero? | Lo que habilita una estrategia concreta del proyecto, no todas las fuentes juntas |

**Entry gate:** cuando el owner priorice la pieza; antes, el relevamiento de lo que ya hay y la lista de gaps que dejó el caso «Argentina».
**Aceptación del relevamiento:** una tabla de fuentes (tiene / falta / cómo se consulta / si pide clave) aprobada por el owner; recién después, la pieza de integración en GaleCore.

**Addendum 02/11/2026 (owner):** alcance ampliado: cotizaciones, futuros de dólar y agro, expectativas de inflación, dólar blue/MEP/brecha, curva de bonos, REM e información oficial; mapearlo en GaleCore-AI como información disponible y un proyecto «Argentina» en el Lab que hable en pesos. Prioridad: APIs robustas antes que web. Del repo `macro-dashboard` sólo sirve DolarAPI (los proxies FRED y los datos a mano no). GaleCore hoy sólo tiene ARGT (ETF en EE. UU.).

**Relevamiento (probado en vivo el 02/11/2026):**

| Dato | Fuente | Clave | Estado |
|---|---|---|---|
| Dólar oficial, blue, MEP, CCL, cripto, tarjeta (brecha = cálculo) | DolarAPI `dolarapi.com/v1/dolares` | no | OK, en vivo |
| Históricos de dólares, riesgo país, inflación mensual, UVA, letras (TNA/TEM), plazo fijo, FCI | ArgentinaDatos `api.argentinadatos.com/v1/...` | no | OK (comunitaria; riesgo país al día hábil anterior) |
| Reservas, base monetaria, BADLAR, TAMAR, pases, inflación mensual/interanual, **REM: mediana de inflación a 12 meses** (id 29) | BCRA `api.bcra.gob.ar/estadisticas/v4.0/monetarias` (1.610 series) | no | OK (v3 deprecada) |
| Tipo de cambio oficial A3500 y monedas | BCRA `estadisticascambiarias/v1.0/Cotizaciones` | no | OK |
| IPC, EMAE, cuentas nacionales (INDEC) | `apis.datos.gob.ar/series/api` | no | OK |
| Bonos soberanos, letras, ON, CEDEARs, panel líder, opciones, índices (20 min de demora) | BYMA open data `open.bymadata.com.ar/.../bymadata/free/*` (POST) | no | OK; sin documentación oficial, puede cambiar |
| Renta fija OTC (AL30, GD, LECAP, BONCAP, duales), forex, cauciones, REPO, derivados MAE | A3/MAE `api.mae.com.ar/MarketData/v1/mercado/cotizaciones/{rentafija,forex,cauciones,repo,derivados}` | sí (`x-api-key`, `A3_API_KEY` en HKCU; UAT en `A3_API_KEY_UAT`) | OK; `derivados` vino vacío |
| **Futuros de dólar y agro (ex Matba Rofex)** | BYMA `free/rofex` da 401; la clave A3 no abre futuros | — | **falta**: pedir a A3 el acceso a futuros (Primary API) o confirmar si `derivados` los trae |

---

## BL-034 — Configuración de avisos en el monitor: frecuencia y umbrales del supervisor

**Estado:** pendiente, para más adelante; sin implementación ni cambio del orden del plan.
**Origen:** pedido del owner, 27/10/2026, tras revisar qué parámetros del datafeed y de la vigilancia de avisos conviene exponer en Configuración («anotalo en el backlog»).
**Target:** GaleCore-AI (`application/tasks.py`, `application/supervisor.py`, `tools/space_sync.py`) y front del monitor (Configuración, sección «Avisos»). GaleCore sólo en local.
**Encaje:** una sección «Avisos» en Configuración con tres controles; los valores viajan por el espacio del usuario en GaleCore (como los pedidos de Agentes) y `space_sync` los aplica. Junto a «sólo en horario de mercado» de los avisos de strike, que ya está expuesto (`StrikeAlertForm`).
**Hoy:** son constantes. Frecuencia de la tarea `espacio-agentes` = `SYNC_MINUTES = 5` (`tasks.py:62`); cerca del stop = `NEAR_STOP_MULTIPLE = 1.0` (pérdida ≥ 1× el crédito, `supervisor.py:36`); anticipación de eventos = `EVENT_BUSINESS_DAYS = 2` (`supervisor.py:38`).
**Qué se expone:**

| Control | Opciones | Cuidado |
|---|---|---|
| Frecuencia de revisión | 2 / 5 / 15 min | Cambiarla recrea la tarea de Windows; menos de 2 min choca con lecturas lentas (Structures ~31 s) y el lock de 30 min |
| Cerca del stop | 0,5–1,5 × crédito | Validar rango |
| Anticipación de eventos | 1–5 días hábiles | — |

**Qué no se expone (decidido en el análisis):** horario extendido (opciones/SPX no cotizan fuera de la rueda; SHADOW evaluaría distinto que su spec), `NO_PRICE_MINUTES` (técnico: subirlo tapa caídas de fuente), intervalo de velas en Configuración (si hace falta, selector en el propio gráfico), fuente preferida (cada dato tiene una sola fuente), ciclos y caches del runtime de la API (compartidos, límites de Tastytrade, comparabilidad de SHADOW).
**Entry gate:** cuando el owner priorice ajustar los avisos.
**Aceptación:** desde Configuración el trader cambia los tres valores; la siguiente corrida de `space_sync` los usa (la tarea queda con la nueva frecuencia) y el aviso lo refleja; un valor fuera de rango se rechaza con el motivo; sin valores guardados rige lo de hoy.

---

## BL-033 — Permisos de Codex respondidos desde el chat del Lab

**Estado:** pendiente, para más adelante; sin implementación ni cambio del orden del plan.
**Origen:** pedido del owner, 24/10/2026, al cerrar los permisos en el chat para Claude («dejá eso de Codex en BL para no olvidarnos»).
**Target:** host del workspace (`tools/terminal/lab-workspaces.js`) y front del Lab (`Lab.tsx`, la tarjeta de permiso ya existe). GaleCore sólo en local.
**Encaje:** misma tarjeta y mismo endpoint (`POST /chats/<id>/permission`) que Claude; sólo cambia el adaptador del motor (D-0014).
**Hoy:** Claude corre con el Lab como host de permisos (`--permission-prompt-tool stdio`): cada pedido aparece en el chat con Permitir / Permitir y no volver a preguntar / No permitir, en Manual y en Auto, y el modo se cambia en vivo. Codex corre con `codex exec --json` (Auto = `--approve-for-me`, Manual = sandbox `workspace-write` sin aprobación): no hay forma de responder un pedido en medio del turno, así que lo que el sandbox no deja simplemente falla. El cambio de modo en vivo tampoco le llega.
**Entry gate:** cuando el owner priorice usar Codex en el Lab con tareas que piden permiso. Antes, verificar qué superficie de aprobación ofrece Codex para un host (p. ej. `app-server` o `mcp-server` con pedidos de aprobación) en la versión instalada.
**Aceptación:** con Codex, en Manual, un comando o escritura fuera del sandbox se frena y aparece la tarjeta; permitir lo ejecuta y negar sigue sin eso, sin mostrarlo como error; cambiar a Auto en medio de la respuesta se aplica; los casos de `tools/caso.py` con Codex no se cuelgan.
**Ampliado 25/11 (BF-0022, owner: «quiero poder gestionar los conectores desde GaleCore»):** también «✋ Pedir aprobación» por herramienta de conector en Codex, igual que en Claude/claude.ai (hoy Codex sólo ofrece Siempre permitir / Nunca). Evidencia con Codex 0.169.0: `apps.<id>.tools.<tool>.approval_mode="prompt"` en `exec` falla con «MCP tool call requires approval, but approval policy is never» (exec fuerza never); `codex app-server` sí pide aprobación al host (`mcpServer/elicitation/request` → `{action: accept|decline|cancel}`, más `item/*/requestApproval`). Hace falta pasar los turnos de Codex de `exec --json` a app-server (`thread/start`, `turn/start`, streaming) y mapear los pedidos a `chat.permission`; ~2-3 días, toca todo Codex. Aceptación extra: Gmail › Send message en «Pedir aprobación» con Codex muestra la tarjeta en el chat y manda sólo si se permite.

---

## BL-032 — Cambiar modelo o proveedor dentro de una conversación del Lab

**Estado:** pendiente, para más adelante; sin implementación ni cambio del orden del plan.
**Origen:** pedido explícito del owner, 23/10/2026, tras comprobar que el selector queda bloqueado en un chat existente aunque Claude y Codex estén conectados.
**Target:** GaleCore front (monitor) y host del workspace (`tools/terminal/`); registro de producto en GaleCore-AI. GaleCore se trabaja sólo en local.
**Encaje:** evolución del chat existente; reutilizar selector, catálogo y contexto del Lab. No requiere otra capacidad del modelo.
**Hoy:** `Lab.tsx` pasa `locked={!!chatId || busy}` a `LabModelPicker`; el host fija proveedor/modelo al crear `/chats` y no ofrece una operación para cambiarlos. Estar conectado no elimina ese bloqueo.
**Entry gate:** cuando el owner priorice esta mejora; definir antes cómo conservar el contexto al cambiar entre sesiones nativas de Claude y Codex.
**Aceptación:** desde un chat existente, elegir otro modelo o proveedor disponible y continuar con el contexto previo; mostrar qué selección se aplicará al próximo mensaje; bloquear el cambio mientras responde y explicar fallos de disponibilidad sin perder el historial ni afirmar que se aplicó un cambio fallido. Conservar la procedencia del modelo de cada respuesta.

---

## BL-031 — Backtest servido por GaleCore

**Origen:** owner, 16/10 (WS-0039, casos de entrada): «si algo que se pide está, sugerirlo para hacer backtesting [...] si
el dato está, es barato conseguirlo y sirve, usémoslo; si no está, le decimos que no está, no salimos a inventar
datos [...] o le proponemos una alternativa». Pidió dejarlo como pieza con un análisis. **Reabre en parte el descarte
del backtest del 04/10** (BL-004, U-46 «Después»): el lugar en el plan lo decide el owner.

**Qué hay hoy (verificado 16/10):**

| Recurso | Cobertura | Estado |
|---|---|---|
| Velas OHLCV de cualquier símbolo (`market_data.candles`, Tastytrade vía GaleCore) | Diarias e intradía; SPY desde 2021 confirmado, otros símbolos a verificar | Servido por GaleCore, en uso |
| Cadenas EOD de opciones de SPY, QQQ e IWM (`GaleCore/research/data/*_options`) | 2013 → 12/12/2025, con greeks, IV, bid/ask, OI (dataset de Philipp Dubach) | Local, fuera de git, no servido por GaleCore; 2026 sin cubrir; quirks conocidos (`in_the_money` roto, 0DTE degenera greeks) |
| Derivados de esas cadenas (`research/data/derived`: GEX diario, walls, skew25, calibración de probabilidades) | SPY y QQQ | Local, fuera de git |
| Scripts de backtest BT-0…BT-17 (`GaleCore/research/backtesting`, jul-2026) | PCS, IC, CCS, wheel, diagonales, BWB, cartera con cash a T-bill | Ad hoc, rutas fijas a otra máquina; ventana fuera de muestra 2018–2025 declarada agotada |
| Historia de índices Cboe, macro (FRED/BLS), informes a la SEC | Según serie | Servido por GaleCore |

**Qué falta:** un backtest que el chat pueda pedir a GaleCore y que devuelva entradas, salidas y costos de una regla,
sin mirar el futuro; historia point-in-time propia (BL-004); opciones fuera de SPY/QQQ/IWM y de 2026; calendario de
balances histórico; universo histórico de acciones (sin las que dejaron de cotizar, un backtest de penny stocks sale
optimista).

**Riesgos que la pieza tiene que cuidar:** sobreajuste (la lección de BT-0…BT-17: hipótesis declarada antes, una
corrida, veredicto tal cual); llenado al precio medio en vez de un crédito realista; datos EOD tomados como intradía;
supervivencia en acciones. El backtest no reemplaza a SHADOW: SHADOW sigue probando la ejecución hacia adelante.

**Corte propuesto, de lo barato a lo caro:**
1. **Lectura de la historia con velas** (acciones y ETF): una capacidad de GaleCore que, dada una condición sobre
   precio o volatilidad, devuelve cuántas veces se dio y qué pasó N días después, con costo estimado. Cubre impulso,
   rotación de sectores y «cómo se comportó». Es lo que el chat ya ofrece de palabra desde WS-0039.
2. **Backtest de spreads sobre SPY, QQQ e IWM** con el dataset EOD: llevar la maquinaria de `research/backtesting` a un
   servicio de GaleCore que corra una spec del runtime (las mismas reglas que SHADOW), con crédito realista, gestión y
   costos, declarando EOD y el corte en 12/2025.
3. **Historia propia point-in-time** (BL-004) para cerrar 2026 y otros subyacentes.

**Aceptación del paso 1:** desde el chat, «¿cómo le fue a comprar QQQ después de caer 5 % en una semana?» devuelve
una tabla de GaleCore (casos, resultado a 5/20 días, peor caso) con período y fuente, sin cálculo del modelo.
