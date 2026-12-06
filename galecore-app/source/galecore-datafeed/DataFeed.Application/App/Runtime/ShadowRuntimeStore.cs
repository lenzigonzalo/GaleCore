using System.Collections.Concurrent;
using DataFeed.Application.App.Runtime.Contracts;

namespace DataFeed.Application.App.Runtime
{
    /// <summary>
    /// Estado vivo del runtime SHADOW — singleton in-memory.
    /// Patrón: ConcurrentDictionary como RpfStateStore (§4.2).
    ///
    /// Guarda: instancias, posiciones, historial de evaluaciones y eventos.
    /// Thread-safe por ConcurrentDictionary; operaciones compuestas con lock por entrada.
    ///
    /// GC-0004 (I3): con un repositorio conectado (ShadowRuntimeRecovery), cada cambio se guarda en
    /// la base ANTES de quedar en memoria; si la base falla, la excepción sube y la memoria no cambia.
    /// Sin repositorio es el store en memoria de GC-0002 (lo usan los tests del motor).
    ///
    /// GC-0002: no hay borrado. Apagar el runtime pausa entradas y conserva todo lo registrado
    /// (decisión del owner, 24/09). El historial en memoria de evaluaciones y eventos se acota por
    /// instancia para no crecer sin límite (lo completo queda en la base);
    /// cuando se llega al tope se descarta lo más viejo, salvo los eventos de ciclo de vida
    /// (instancia creada, posición abierta o cerrada), que no se descartan nunca.
    /// </summary>
    public class ShadowRuntimeStore
    {
        private readonly ConcurrentDictionary<string, StrategyInstance> _instances = new();
        private readonly ConcurrentDictionary<string, ShadowPosition> _positions = new();
        private readonly ConcurrentDictionary<string, List<EvaluationResult>> _evaluationHistory = new();

        /// <summary>
        /// Tope de evaluaciones guardadas por instancia. Sólo se evalúa en sesión (390 minutos), a un
        /// tick por minuto y por símbolo: con un símbolo alcanza para ~7 sesiones.
        /// </summary>
        public const int MaxEvaluationsPerInstance = 3000;
        /// <summary>Tope de eventos guardados por instancia (los de ciclo de vida no cuentan para descartar).</summary>
        public const int MaxEventsPerInstance = 20000;
        private readonly ConcurrentDictionary<string, List<OperationalEvent>> _events = new();
        private readonly ConcurrentDictionary<string, StrategySpec> _specs = new();
        private readonly ConcurrentDictionary<string, StrategySpec> _specsByHash = new();
        private IShadowRuntimeRepository? _repository;

        /// <summary>true si cada cambio se guarda en la base antes de quedar en memoria.</summary>
        public bool IsDurable => _repository != null;

        /// <summary>Conecta la persistencia. Lo hace ShadowRuntimeRecovery después de recargar lo guardado.</summary>
        public void AttachRepository(IShadowRuntimeRepository repository) => _repository = repository;

        /// <summary>
        /// Carga en memoria lo recuperado de la base, sin volver a guardarlo. Las identidades se
        /// conservan, así que recargar dos veces no duplica nada.
        /// </summary>
        public void Hydrate(ShadowRuntimeSnapshot snapshot)
        {
            foreach (var i in snapshot.Instances) _instances[i.InstanceId] = i;
            foreach (var p in snapshot.Positions) _positions[p.PositionId] = p;
            foreach (var group in snapshot.Evaluations.GroupBy(e => e.InstanceId))
            {
                var list = _evaluationHistory.GetOrAdd(group.Key, _ => new List<EvaluationResult>());
                lock (list)
                {
                    var known = list.Select(e => e.EvaluationId).ToHashSet();
                    // Orden estable: con la misma hora queda el orden en que vinieron (el de la base).
                    var merged = list.Concat(group.Where(e => known.Add(e.EvaluationId))).OrderBy(e => e.EvaluatedAt).ToList();
                    list.Clear();
                    list.AddRange(merged);
                    if (list.Count > MaxEvaluationsPerInstance) list.RemoveRange(0, list.Count - MaxEvaluationsPerInstance);
                }
            }
            foreach (var group in snapshot.Events.GroupBy(e => e.InstanceId))
            {
                var list = _events.GetOrAdd(group.Key, _ => new List<OperationalEvent>());
                lock (list)
                {
                    var known = list.Select(e => e.EventId).ToHashSet();
                    var merged = list.Concat(group.Where(e => known.Add(e.EventId))).OrderBy(e => e.Timestamp).ToList();
                    list.Clear();
                    list.AddRange(merged);
                }
            }
        }

        /// <summary>Eventos que no se descartan al llegar al tope: sin ellos no se puede reconstruir qué pasó.</summary>
        public static readonly IReadOnlySet<string> LifecycleEventTypes =
            new HashSet<string> { "INSTANCE_CREATED", "INSTANCE_STOPPED", "POSITION_OPENED", "POSITION_CLOSED" };

        // ── Specs ──

        // JSON exacto del que salió el hash de cada spec registrada: el deploy lo guarda en la base si la spec no vino de archivo.
        private readonly ConcurrentDictionary<string, string> _specJsonByHash = new();

        public void RegisterSpec(string name, StrategySpec spec, string? specJson = null)
        {
            _specs[name] = spec;
            if (!string.IsNullOrEmpty(spec.ContentHash))
            {
                _specsByHash[spec.ContentHash] = spec;
                if (specJson != null) _specJsonByHash[spec.ContentHash] = specJson;
            }
        }

        /// <summary>
        /// Registra en caliente una spec aprobada (WS-0062 inc.11), bajo el lock del deploy. Mismo nombre y mismo hash: no hace nada.
        /// Mismo nombre y otro hash: si hay una instancia RUNNING de ese nombre con otro hash no pisa nada (conflicto: primero se frena
        /// la vieja); si no, reemplaza la vigente y devuelve el hash que reemplazó. Queda en memoria; se guarda en la base al desplegarla.
        /// </summary>
        public SpecRegistration TryRegisterSpec(StrategySpec spec, string specJson)
        {
            var name = spec.Identity.Name;
            lock (_deployGate)
            {
                var current = GetSpec(name);
                if (current?.ContentHash == spec.ContentHash)
                {
                    RegisterSpec(name, spec, specJson);
                    return SpecRegistration.Registered(null);
                }
                var running = RunningInstances().FirstOrDefault(i => i.SpecName == name && i.VersionHash != spec.ContentHash);
                if (running != null) return SpecRegistration.Conflict(running);
                RegisterSpec(name, spec, specJson);
                return SpecRegistration.Registered(current?.ContentHash);
            }
        }

        /// <summary>
        /// Registra una versión de spec sólo por su hash (una versión vieja reconstruida de la base): la
        /// instancia que la corre la encuentra, pero no reemplaza a la spec vigente de ese nombre.
        /// </summary>
        public void RegisterSpecVersion(StrategySpec spec)
        {
            if (string.IsNullOrEmpty(spec.ContentHash)) throw new ArgumentException("la spec no tiene content hash", nameof(spec));
            _specsByHash[spec.ContentHash] = spec;
        }

        public StrategySpec? GetSpecByHash(string contentHash)
            => _specsByHash.TryGetValue(contentHash, out var s) ? s : null;

        /// <summary>
        /// La spec que ejecuta la instancia: la de su hash (corre exactamente esa versión, AC-04). Una
        /// instancia sin hash —sólo en tests— se resuelve por nombre.
        /// </summary>
        public StrategySpec? SpecFor(StrategyInstance instance)
            => string.IsNullOrEmpty(instance.VersionHash) ? GetSpec(instance.SpecName) : GetSpecByHash(instance.VersionHash);

        public StrategySpec? GetSpec(string name)
            => _specs.TryGetValue(name, out var s) ? s : null;

        /// <summary>
        /// La spec vigente de ese nombre y, si tras un reinicio sólo está registrada por hash (vino del Lab, no de archivo),
        /// la de su instancia: la RUNNING y si no la más reciente.
        /// </summary>
        public StrategySpec? GetSpecOrInstanceSpec(string name)
        {
            var spec = GetSpec(name);
            if (spec != null) return spec;
            return _instances.Values.Where(i => i.SpecName == name)
                .OrderByDescending(i => i.LifecycleState == "RUNNING").ThenByDescending(i => i.CreatedAt)
                .Select(SpecFor).FirstOrDefault(x => x != null);
        }

        public IReadOnlyCollection<StrategySpec> AllSpecs()
            => _specs.Values.ToList().AsReadOnly();

        // ── Instances ──

        public void SetInstance(string instanceId, StrategyInstance instance)
        {
            _repository?.SaveInstance(instance);
            _instances[instanceId] = instance;
        }

        private readonly object _deployGate = new();

        /// <summary>
        /// Despliega, con varias instancias RUNNING a la vez y como mucho una por versión (P1-07): si ya
        /// corre esa misma versión, devuelve esa instancia sin crear otra (dos instancias de la misma versión
        /// evaluarían dos veces y no respetarían su máximo de posiciones). Chequeo y alta bajo el mismo lock:
        /// dos deploys simultáneos no crean dos instancias. El deployment, la instancia y su evento INSTANCE_CREATED
        /// se guardan en una sola transacción; si la base ya tiene esa versión RUNNING (otro proceso), se devuelve
        /// esa instancia y no queda nada de este intento. En memoria nunca hay algo que no esté en la base.
        /// Con expectedHash (la versión que el owner aprobó), bajo el mismo lock la spec vigente de ese nombre tiene que seguir siendo esa:
        /// si otra subida o un reinicio la cambiaron, no se crea nada (HashMismatch).
        /// </summary>
        public DeployResult DeployOrGetRunning(StrategyDeployment deployment, StrategyInstance instance, OperationalEvent created, string? expectedHash = null)
        {
            lock (_deployGate)
            {
                var running = RunningInstances().FirstOrDefault(i => i.VersionHash == instance.VersionHash && i.DeployedBy == instance.DeployedBy);   // una por versión Y por usuario
                if (running != null) return DeployResult.Existing(running);
                if (expectedHash != null)
                {
                    var current = GetSpec(instance.SpecName)?.ContentHash;
                    if (current != expectedHash || instance.VersionHash != expectedHash) return DeployResult.HashMismatch(current);
                }
                // Traza con las instancias paradas de la misma estrategia (WS-0024): la nueva no las reanuda, pero
                // sus posiciones cuentan para sus límites (LimitScope).
                // Una spec registrada en caliente no está en la base todavía: se guarda (con su JSON exacto) antes que el deployment que la referencia.
                if (_repository != null && _specsByHash.TryGetValue(instance.VersionHash, out var runSpec) && _specJsonByHash.TryGetValue(instance.VersionHash, out var runJson))
                    _repository.SaveSpec(runSpec, runJson);
                created.Payload["previous_instances"] = StoppedBefore(instance.SpecName, instance.CreatedAt).Select(i => i.InstanceId).ToList();
                var other = _repository?.Deploy(deployment, instance, created);
                if (other != null)
                {
                    _instances[other.InstanceId] = other;   // como al reiniciar: lo que está RUNNING en la base
                    return DeployResult.Existing(other);
                }
                _instances[instance.InstanceId] = instance;
                RememberEvent(created);
                return DeployResult.Created(instance);
            }
        }

        public StrategyInstance? GetInstance(string instanceId)
            => _instances.TryGetValue(instanceId, out var i) ? i : null;

        public IReadOnlyCollection<StrategyInstance> AllInstances()
            => _instances.Values.ToList().AsReadOnly();

        /// <summary>
        /// Las instancias RUNNING, de la más vieja a la más nueva. Orden determinístico (GC-0004): el de un
        /// ConcurrentDictionary no lo es, y tras un reinicio podría cambiar el orden en que se evalúan.
        /// </summary>
        public IReadOnlyList<StrategyInstance> RunningInstances()
            => _instances.Values.Where(i => i.LifecycleState == "RUNNING")
                .OrderBy(i => i.CreatedAt).ThenBy(i => i.InstanceId, StringComparer.Ordinal).ToList();

        public void UpdateInstanceState(string instanceId, string lifecycleState, string? schedulerState = null)
        {
            // Bajo el lock del deploy/stop: un tick que empezó antes de parar la instancia no la vuelve a
            // RUNNING (con otra versión ya desplegada, serían dos RUNNING).
            lock (_deployGate)
            {
                if (!_instances.TryGetValue(instanceId, out var inst)) return;
                if (inst.LifecycleState != "RUNNING" && lifecycleState == "RUNNING") return;
                // El loop lo llama en cada tick: si el estado no cambió no se toca nada, ni en memoria
                // ni en la base (así no divergen).
                var scheduler = schedulerState ?? inst.SchedulerState;
                if (lifecycleState == inst.LifecycleState && scheduler == inst.SchedulerState) return;
                var updated = inst with { LifecycleState = lifecycleState, SchedulerState = scheduler, UpdatedAt = DateTime.UtcNow };
                _repository?.SaveInstance(updated);
                _instances[instanceId] = updated;
            }
        }

        /// <summary>
        /// Para una instancia RUNNING (GC-0004): deja de evaluar entradas; su versión se puede volver a
        /// desplegar como instancia nueva. Sus posiciones abiertas se siguen valuando hasta
        /// su salida, como con el switch apagado. Idempotente: parar una instancia ya parada no hace nada.
        /// Bajo el lock del registro de posiciones: una entrada en curso no se registra después de parar.
        /// Guarda la instancia y después su evento INSTANCE_STOPPED, cada uno antes de tocar la memoria
        /// (como el deploy: puede quedar la instancia parada sin su evento, nunca memoria sin base).
        /// </summary>
        public StopResult Stop(string instanceId, OperationalEvent stopped)
        {
            lock (_commitGate)
            lock (_deployGate)
            {
                if (!_instances.TryGetValue(instanceId, out var inst)) return StopResult.NotFound();
                if (inst.LifecycleState != "RUNNING") return StopResult.AlreadyStopped(inst);
                var updated = inst with { LifecycleState = "STOPPED", SchedulerState = "STOPPED", UpdatedAt = stopped.Timestamp };
                _repository?.SaveInstance(updated);
                _instances[instanceId] = updated;
                AddEvent(stopped);
                return StopResult.Stopped(updated);
            }
        }

        // ── Positions ──

        public void AddPosition(ShadowPosition position) => UpdatePosition(position);

        // Serializa el cambio del switch del runtime con el registro de una posición nueva: si el
        // switch se apaga, ninguna entrada que ya estaba en curso puede registrarse después (Codex C2).
        private readonly object _commitGate = new();

        /// <summary>Corre <paramref name="action"/> (el cambio del switch) sin que se registre una posición en el medio.</summary>
        public void UnderCommitGate(Action action)
        {
            lock (_commitGate) action();
        }

        /// <summary>
        /// Registra la posición sólo si <paramref name="canOpen"/> sigue siendo true, en el mismo lock
        /// que el cambio del switch. Devuelve false si no la registró. La posición y su evento de
        /// apertura se guardan juntos (GC-0004): o quedan los dos o ninguno.
        /// </summary>
        public bool TryAddPosition(ShadowPosition position, Func<bool> canOpen, OperationalEvent? opened = null)
        {
            lock (_commitGate)
            {
                if (!canOpen()) return false;
                if (GetInstance(position.InstanceId) is { LifecycleState: not "RUNNING" }) return false;   // se paró en el medio
                UpdatePosition(position, opened);
                return true;
            }
        }

        /// <summary>
        /// Guarda la posición y, si viene, su evento de ciclo de vida (apertura o cierre) en una sola
        /// transacción; recién después los deja en memoria.
        /// </summary>
        public void UpdatePosition(ShadowPosition position, OperationalEvent? lifecycleEvent = null)
        {
            _repository?.SavePosition(position, lifecycleEvent);
            _positions[position.PositionId] = position;
            if (lifecycleEvent != null) RememberEvent(lifecycleEvent);
        }

        public ShadowPosition? GetPosition(string positionId)
            => _positions.TryGetValue(positionId, out var p) ? p : null;

        public IReadOnlyCollection<ShadowPosition> AllPositions()
            => _positions.Values.ToList().AsReadOnly();

        public IReadOnlyCollection<ShadowPosition> OpenPositions(string? instanceId = null)
            => _positions.Values
                .Where(p => p.Status == "OPEN" && (instanceId == null || p.InstanceId == instanceId))
                .ToList().AsReadOnly();

        public int OpenPositionCount(string instanceId)
            => OpenPositionCount(new HashSet<string> { instanceId });

        public int OpenPositionCount(IReadOnlySet<string> instanceIds)
            => _positions.Values.Count(p => p.Status == "OPEN" && instanceIds.Contains(p.InstanceId));

        /// <summary>Hora de la última entrada de la instancia (abierta o cerrada); null si nunca entró.</summary>
        public DateTime? LastEntryAt(string instanceId)
            => LastEntryAt(new HashSet<string> { instanceId });

        public DateTime? LastEntryAt(IReadOnlySet<string> instanceIds)
            => _positions.Values.Where(p => instanceIds.Contains(p.InstanceId))
                .Select(p => (DateTime?)p.EntryAt).Max();

        /// <summary>
        /// Las instancias cuyas posiciones cuentan para los límites de <paramref name="instance"/> (WS-0024): ella
        /// y las que se pararon antes de que naciera, de la misma estrategia (mismo SpecName). Parar y volver a
        /// desplegar no deja a la instancia nueva en cero: lo que la vieja dejó abierto sigue contando para el máximo
        /// de posiciones y el espaciado. Las RUNNING de la misma estrategia (otra versión) siguen con su propio límite
        /// (P1-07), también si una se para después: sus posiciones no pasan a la otra.
        /// </summary>
        public IReadOnlySet<string> LimitScope(StrategyInstance instance)
        {
            var ids = new HashSet<string> { instance.InstanceId };
            ids.UnionWith(StoppedBefore(instance.SpecName, instance.CreatedAt).Select(i => i.InstanceId));
            return ids;
        }

        /// <summary>Las paradas de la estrategia hasta <paramref name="asOf"/> (Stop deja UpdatedAt en la hora del stop).</summary>
        private IEnumerable<StrategyInstance> StoppedBefore(string specName, DateTime asOf)
            => _instances.Values.Where(i => i.LifecycleState == "STOPPED" && i.SpecName == specName && i.UpdatedAt <= asOf)
                .OrderBy(i => i.CreatedAt).ThenBy(i => i.InstanceId, StringComparer.Ordinal);

        // ── Evaluations ──

        /// <summary>Registra una evaluación en el historial de su instancia.</summary>
        public void AddEvaluation(EvaluationResult evaluation)
        {
            _repository?.AddEvaluation(evaluation);
            var list = _evaluationHistory.GetOrAdd(evaluation.InstanceId, _ => new List<EvaluationResult>());
            lock (list)
            {
                list.Add(evaluation);
                if (list.Count > MaxEvaluationsPerInstance) list.RemoveRange(0, list.Count - MaxEvaluationsPerInstance);
            }
        }

        /// <summary>Historial de evaluaciones de una instancia, de la más vieja a la más nueva.</summary>
        public IReadOnlyCollection<EvaluationResult> GetEvaluations(string instanceId)
        {
            if (!_evaluationHistory.TryGetValue(instanceId, out var list)) return Array.Empty<EvaluationResult>();
            lock (list) { return list.ToList().AsReadOnly(); }
        }

        // ── Events ──

        /// <summary>Cada evento operativo nuevo: la vigilancia del trader se entera en el momento (WS-0118, D1).</summary>
        public event Action<OperationalEvent>? EventAdded;

        public void AddEvent(OperationalEvent evt)
        {
            _repository?.AddEvent(evt);
            RememberEvent(evt);
            EventAdded?.Invoke(evt);
        }

        private void RememberEvent(OperationalEvent evt)
        {
            var list = _events.GetOrAdd(evt.InstanceId, _ => new List<OperationalEvent>());
            lock (list)
            {
                list.Add(evt);
                if (list.Count > MaxEventsPerInstance)
                {
                    int oldest = list.FindIndex(e => !LifecycleEventTypes.Contains(e.EventType));
                    if (oldest >= 0) list.RemoveAt(oldest);
                }
            }
        }

        public IReadOnlyCollection<OperationalEvent> GetEvents(string instanceId)
        {
            if (!_events.TryGetValue(instanceId, out var list)) return Array.Empty<OperationalEvent>();
            lock (list) { return list.ToList().AsReadOnly(); }
        }

    }
}
