using System;
using System.Collections.Generic;
using System.Linq;

namespace DataFeed.Application.App.Watch
{
    /// <summary>
    /// Regla del trader que GaleCore evalúa cuando llega el dato (WS-0118, D2). La fuente de verdad es la carpeta de
    /// conocimiento del trader (galecore-ai); acá vive una copia evaluable que la CLI empuja al crearla o cancelarla.
    /// Metric: price | gamma_zero | call_wall | put_wall | iv_rank | date | evaluation. Condition: above | below. Una
    /// regla <c>date</c> no compara nada: vence en <see cref="DueAt"/> (UTC); una <c>evaluation</c> (Symbol = instancia
    /// SHADOW) pide un aviso por cada evaluación de esa instancia.
    /// </summary>
    public sealed record WatchRule(string Id, string Symbol, string Metric, string Condition, double Threshold,
        DateTime? DueAt = null);

    /// <summary>Una rueda de EE. UU. en UTC. Las manda galecore-ai (market_clock con feriados): acá no se duplica el calendario.</summary>
    public sealed record WatchSession(DateTime OpenUtc, DateTime CloseUtc);

    /// <summary>
    /// Lo que la API le avisa al Lab del trader. Kind: <c>rule_met</c> (una regla se cumplió, con el valor),
    /// <c>shadow</c> (pasó algo en SHADOW que hay que mirar: abrió, cerró, cerca del stop, sin precio, apertura con
    /// posiciones), <c>day</c> (cierre de la rueda: lecturas y lo más cerca que estuvo cada regla), <c>health</c> (la
    /// vigilancia no puede evaluar algo: sin precio, suscripción caída, ruedas por agotarse; el motivo va en Reason).
    /// </summary>
    public sealed record WatchEvent(string User, string Kind, DateTime At, string? RuleId = null, double? Value = null,
        string? Reason = null, IReadOnlyList<WatchRuleDay>? Day = null);

    /// <summary>Resumen del día de una regla: cuántos datos se evaluaron y el más cercano al umbral.</summary>
    public sealed record WatchRuleDay(string RuleId, int Readings, double? Nearest, DateTime? NearestAt);

    /// <summary>
    /// Reglas de todos los usuarios en memoria, evaluadas por dato (tick, recálculo de GEX, IV rank) o por hora.
    /// Sin reglas no hay nada que evaluar ni a qué suscribirse. Thread-safe: los ticks llegan del socket de DxLink.
    /// </summary>
    public sealed class WatchEngine
    {
        public static readonly string[] GexMetrics = { "gamma_zero", "call_wall", "put_wall" };

        private readonly object _lock = new();
        private readonly Dictionary<string, List<WatchRule>> _rules = new(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<(string User, string Id), (int Readings, double? Nearest, DateTime? At)> _day = new();   // por usuario: dos traders pueden tener la misma regla
        private List<WatchSession> _sessions = new();

        /// <summary>Reemplaza las reglas de un usuario (idempotente). Las ruedas son las mismas para todos: gana la última lista.</summary>
        public void Replace(string user, IEnumerable<WatchRule> rules, IEnumerable<WatchSession>? sessions = null)
        {
            lock (_lock)
            {
                // Las horas llegan con offset en el JSON y se deserializan como hora local de la máquina: se pasan a
                // UTC acá, porque todo se compara contra DateTime.UtcNow.
                var list = rules.Where(Valid).GroupBy(r => r.Id).Select(g => g.First())
                    .Select(r => r with { DueAt = r.DueAt == null ? null : Utc(r.DueAt.Value) }).ToList();
                if (list.Count == 0) _rules.Remove(user); else _rules[user] = list;
                var ids = _rules.SelectMany(kv => kv.Value.Select(r => (kv.Key, r.Id))).ToHashSet();
                foreach (var gone in _day.Keys.Where(k => !ids.Contains(k)).ToList()) _day.Remove(gone);
                if (sessions != null)
                {
                    var s = sessions.Select(x => new WatchSession(Utc(x.OpenUtc), Utc(x.CloseUtc)))
                        .Where(x => x.CloseUtc > x.OpenUtc).OrderBy(x => x.OpenUtc).ToList();
                    if (s.Count > 0) _sessions = s;
                }
            }
        }

        public IReadOnlyList<WatchRule> RulesOf(string user)
        {
            lock (_lock) return _rules.TryGetValue(user, out var l) ? l.ToList() : new List<WatchRule>();
        }

        public IReadOnlyCollection<string> Users()
        {
            lock (_lock) return _rules.Keys.ToList();
        }

        /// <summary>Símbolos con reglas de esa(s) métrica(s): a lo que la API se suscribe o recalcula.</summary>
        public IReadOnlyCollection<string> Symbols(params string[] metrics)
        {
            lock (_lock)
                return _rules.Values.SelectMany(l => l).Where(r => metrics.Contains(r.Metric))
                    .Select(r => r.Symbol).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        }

        /// <summary>Usuarios con reglas de esa métrica sobre el símbolo: a quién avisarle si el dato deja de llegar.</summary>
        public IReadOnlyCollection<string> UsersWith(string symbol, string metric)
        {
            lock (_lock)
                return _rules.Where(kv => kv.Value.Any(r => r.Metric == metric
                    && string.Equals(r.Symbol, symbol, StringComparison.OrdinalIgnoreCase))).Select(kv => kv.Key).ToList();
        }

        /// <summary>Cierre de la última rueda que se conoce (las renueva el Lab con cada push); null si no hay.</summary>
        public DateTime? LastKnownClose()
        {
            lock (_lock) return _sessions.Count == 0 ? null : _sessions.Max(s => s.CloseUtc);
        }

        /// <summary>Apertura de la rueda en curso, o null fuera de rueda.</summary>
        public DateTime? SessionOpen(DateTime utc)
        {
            lock (_lock) return _sessions.FirstOrDefault(s => s.OpenUtc <= utc && utc < s.CloseUtc)?.OpenUtc;
        }

        public bool InSession(DateTime utc)
        {
            lock (_lock) return _sessions.Any(s => s.OpenUtc <= utc && utc < s.CloseUtc);
        }

        /// <summary>
        /// Un dato nuevo de <paramref name="symbol"/>. Por defecto sólo cuenta en rueda (como el supervisor de antes).
        /// Devuelve las reglas cumplidas, que dejan de evaluarse (la carpeta del trader la marca cumplida).
        /// </summary>
        public IReadOnlyList<WatchEvent> OnValue(string symbol, string metric, double value, DateTime atUtc,
            bool requireSession = true)
        {
            if (double.IsNaN(value) || double.IsInfinity(value)) return Array.Empty<WatchEvent>();
            if (requireSession && !InSession(atUtc)) return Array.Empty<WatchEvent>();
            var fired = new List<WatchEvent>();
            lock (_lock)
            {
                foreach (var (user, list) in _rules.ToList())
                {
                    foreach (var r in list.Where(r => r.Metric == metric
                                 && string.Equals(r.Symbol, symbol, StringComparison.OrdinalIgnoreCase)).ToList())
                    {
                        _day.TryGetValue((user, r.Id), out var d);
                        var nearer = d.Nearest == null || Math.Abs(value - r.Threshold) < Math.Abs(d.Nearest.Value - r.Threshold);
                        _day[(user, r.Id)] = (d.Readings + 1, nearer ? value : d.Nearest, nearer ? atUtc : d.At);
                        var hit = r.Condition == "below" ? value <= r.Threshold : value >= r.Threshold;
                        if (!hit) continue;
                        list.Remove(r);
                        fired.Add(new WatchEvent(user, "rule_met", atUtc, r.Id, value));
                    }
                    if (list.Count == 0) _rules.Remove(user);
                }
            }
            return fired;
        }

        /// <summary>Recordatorios con hora vencidos: se disparan una vez y salen.</summary>
        public IReadOnlyList<WatchEvent> Due(DateTime nowUtc)
        {
            var fired = new List<WatchEvent>();
            lock (_lock)
            {
                foreach (var (user, list) in _rules.ToList())
                {
                    foreach (var r in list.Where(r => r.Metric == "date" && r.DueAt <= nowUtc).ToList())
                    {
                        list.Remove(r);
                        fired.Add(new WatchEvent(user, "rule_met", nowUtc, r.Id, null));
                    }
                    if (list.Count == 0) _rules.Remove(user);
                }
            }
            return fired;
        }

        /// <summary>Próximo momento en que hay algo que hacer sin que llegue un dato: un recordatorio, una apertura o un cierre.</summary>
        public DateTime? NextWake(DateTime nowUtc)
        {
            lock (_lock)
            {
                var times = _rules.Values.SelectMany(l => l).Where(r => r.Metric == "date" && r.DueAt != null)
                    .Select(r => r.DueAt!.Value)
                    .Concat(_sessions.SelectMany(s => new[] { s.OpenUtc, s.CloseUtc }).Where(t => t > nowUtc));
                return times.Any() ? times.Min() : null;
            }
        }

        public WatchSession? SessionStartingAt(DateTime fromUtc, DateTime toUtc)
        {
            lock (_lock) return _sessions.FirstOrDefault(s => s.OpenUtc > fromUtc && s.OpenUtc <= toUtc);
        }

        public WatchSession? SessionClosingAt(DateTime fromUtc, DateTime toUtc)
        {
            lock (_lock) return _sessions.FirstOrDefault(s => s.CloseUtc > fromUtc && s.CloseUtc <= toUtc);
        }

        /// <summary>El resumen de la rueda de cada regla de un usuario, y se reinicia para la próxima.</summary>
        public IReadOnlyList<WatchRuleDay> TakeDay(string user)
        {
            lock (_lock)
            {
                if (!_rules.TryGetValue(user, out var list)) return Array.Empty<WatchRuleDay>();
                var days = list.Where(r => r.Metric is not ("date" or "evaluation")).Select(r =>
                {
                    _day.TryGetValue((user, r.Id), out var d);
                    return new WatchRuleDay(r.Id, d.Readings, d.Nearest, d.At);
                }).ToList();
                foreach (var r in list) _day.Remove((user, r.Id));
                return days;
            }
        }

        /// <summary>Si el usuario pidió un aviso por cada evaluación de esa instancia SHADOW (Symbol = instancia).</summary>
        public bool HasEvaluationRule(string instanceId)
        {
            lock (_lock)
                return _rules.Values.SelectMany(l => l).Any(r => r.Metric == "evaluation"
                    && string.Equals(r.Symbol, instanceId, StringComparison.OrdinalIgnoreCase));
        }

        private static DateTime Utc(DateTime t) => t.Kind switch
        {
            DateTimeKind.Utc => t,
            DateTimeKind.Local => t.ToUniversalTime(),
            _ => DateTime.SpecifyKind(t, DateTimeKind.Utc),
        };

        private static bool Valid(WatchRule r) =>
            !string.IsNullOrWhiteSpace(r.Id)
            && (r.Metric == "date" ? r.DueAt != null
                : r.Metric == "evaluation" ? !string.IsNullOrWhiteSpace(r.Symbol)
                : !string.IsNullOrWhiteSpace(r.Symbol) && (r.Condition is "above" or "below")
                  && (r.Metric == "price" || r.Metric == "iv_rank" || GexMetrics.Contains(r.Metric)));
    }
}
