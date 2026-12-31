import { useEffect, useMemo, useRef, useState } from 'react';
import type { Gestion } from '../../api/explore';
import { ExitView, liveSource, Paper, StructureBody, StructureView, TradeChain, tradeError } from '../../api/trade';
import { exitsOf, netted } from '../trade/Desk';
import { Seen, useSeen } from '../trade/DeskMeasures';
import { usd } from '../trade/format';
import { addDays, daysTo, nearestExit } from './dates';
import { classify, expirationsOf, IdeaLeg, legsKey, toFullLegs, toLeg } from './ideas';
import { Field, fieldOf, gainOf, mapDays, previewField, riskOf } from './outcome';

/** Lo que está al frente del gráfico: una idea, la orden preparada o la posición. */
export interface Subject {
  kind: 'idea' | 'orden' | 'posicion'; id: string; legs: IdeaLeg[]; structure?: string;
  /** El precio al que entró o va a entrar; una idea usa el de ahora. */ credit?: number;
  /** El precio que el trader le puso a la idea con − y +. */ limit?: number;
  /** Fecha elegida; null: la que propone el piloto. */ exitOn: string | null; /** Se está arrastrando: todavía no se pide nada. */ moving?: boolean;
}
const EMPTY: IdeaLeg[] = [];
const ONLY_ONE = 'Paper no opera vencimientos distintos: sirve para analizar.';

/** Todo lo que se sabe de lo que está al frente. Las cuentas las devuelve la API cada vez que cambian las patas o la cadena. */
export function useSubject(s: Subject | null, chains: Record<string, TradeChain>, limits: Paper['limits'] | null, sessions: number[]) {
  const legs = s?.legs ?? EMPTY, key = legsKey(legs), expirations = expirationsOf(legs), several = expirations.length > 1, expiration = expirations[0] ?? '', chain = expiration && !several ? chains[expiration] ?? null : null;
  const structure = s?.structure ?? (legs.length ? classify(legs) : ''), dte = expiration ? daysTo(expiration) : 0, still = !s?.moving;
  const body = useMemo((): StructureBody | null => chain && legs.length ? { structure, dte, expiration, delta: .2, width: 5, legs: legs.map(toLeg), limitCredit: s?.limit } : null, [chain, key, structure, dte, expiration, s?.limit]); // eslint-disable-line react-hooks/exhaustive-deps

  const priceKey = `${key}|${s?.limit ?? ''}`;
  const [priced, setPriced] = useState<{ key: string; view: StructureView | null; error: string }>({ key: '', view: null, error: '' });
  useEffect(() => {
    if (!body || !still) return; let on = true;
    const wait = window.setTimeout(() => liveSource.structure(body).then(v => { if (on) setPriced({ key: priceKey, view: v, error: '' }); }, e => { if (on) setPriced({ key: priceKey, view: null, error: tradeError(e) }); }), 150);
    return () => { on = false; window.clearTimeout(wait); };
  }, [body, still]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = priced.key === priceKey && !!key, raw = current ? priced.view : null, building = !!legs.length && !several && (!current || !still);
  const view = useMemo(() => raw && !raw.problem ? netted(raw, s?.credit ?? raw.credit) : raw, [raw, s?.credit]);
  const costs = useRef(0); if (view && !view.problem) costs.current = view.costs / Math.max(1, view.legs.length);

  // La salida es de cada operación: propone la del piloto y el trader la lleva a cualquier rueda antes del vencimiento. Si la regla cae en feriado, la anterior.
  // Ya en Paper sólo se puede adelantar.
  const rule = limits ? dte - limits.exitDte : dte, latest = rule > 0 ? nearestExit(rule, rule, sessions) : Math.max(1, dte), planned = Math.max(1, Math.min(latest, Math.max(1, dte)));
  const wanted = s?.exitOn ? daysTo(s.exitOn) : null, mine = s?.kind === 'idea', maxExit = mine && dte > 1 ? Math.max(planned, nearestExit(dte - 1, dte - 1, sessions)) : planned;
  // Lo que ya está en Paper se muestra con la fecha que tiene, sin acomodarla.
  const exitDays = !legs.length ? null : wanted == null ? planned : mine ? nearestExit(Math.min(maxExit, wanted), maxExit, sessions) : Math.max(1, Math.min(Math.max(1, dte), wanted));
  const chosen = exitDays != null && ((wanted != null && (exitDays !== planned || rule <= 0)) || (mine && rule > 0 && planned !== rule));

  const [out, setOut] = useState<{ key: string; view: ExitView | null; error: string }>({ key: '', view: null, error: '' });
  const outKey = body && still && view && !view.problem && exitDays ? `${key}|${exitDays}|${chain?.asOf}|${s?.credit ?? ''}|${s?.limit ?? ''}` : '', entry = s?.credit == null ? {} : { entryCredit: s.credit };
  useEffect(() => {
    if (!outKey || !body) return; let on = true;
    const wait = window.setTimeout(() => liveSource.exit!({ ...body, exitDays: exitDays!, ...entry }).then(v => { if (on) setOut({ key: outKey, view: v.problem ? null : v, error: v.problem ? `Sin resultado a la salida: ${v.problem}.` : '' }); }, e => { if (on) setOut({ key: outKey, view: null, error: tradeError(e) }); }), 150);
    return () => { on = false; window.clearTimeout(wait); };
  }, [outKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // El mapa: la misma cuenta en varios días. Mientras llega, o mientras se arrastra, se dibuja una aproximación.
  const [map, setMap] = useState<{ key: string; legs: string; field: Field | null }>({ key: '', legs: '', field: null }), mapKey = body && still && view && !view.problem && dte >= 1 ? `${key}|${chain?.asOf}|${s?.credit ?? ''}` : '';
  useEffect(() => {
    if (!mapKey || !body) return; let on = true;
    const wait = window.setTimeout(() => Promise.all(mapDays(dte).map(d => liveSource.exit!({ ...body, exitDays: d, ...entry }))).then(views => { if (on) setMap({ key: mapKey, legs: key, field: fieldOf(mapKey, views) }); }, () => undefined), 200);
    return () => { on = false; window.clearTimeout(wait); };
  }, [mapKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const field = useMemo(() => map.legs === key && map.field ? map.field : s?.kind === 'idea' && chain && legs.length ? previewField(legs, chain, costs.current * legs.length) : null, [map, key, chain, s?.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const exitOn = exitDays == null ? null : addDays(new Date(Date.parse(expiration) - dte * 86_400_000).toISOString().slice(0, 10), exitDays);
  const debit = view ? view.credit < 0 : /debit|long_|reverse/.test(structure), gestion: Gestion | null = limits && { targetPct: limits.takeProfitPct, stopPct: debit ? limits.debitStopPct : limits.stopLossPct, exitDte: limits.exitDte };
  const measured: Seen = useSeen(s?.kind === 'idea' && still && legs.length && gestion ? toFullLegs(legs) : null, gestion ?? {}, chosen && exitOn ? exitOn : undefined);

  const inverse = structure === 'reverse_iron_condor', exits = view && !view.problem && limits && !inverse ? exitsOf(view.credit, limits, view.costs) : null, risk = riskOf(view), gain = gainOf(view);
  // `barred`: no se puede ni armar el borrador. `why`: además, lo que Paper no dejaría enviar; con eso el borrador se puede guardar igual.
  const looks = s?.kind === 'idea' && !!limits, usable = looks && current && !!view && !view.problem;
  const barred = !looks ? '' : several ? ONLY_ONE : !current ? '' : priced.error || (view?.problem ? `No se puede armar: ${view.problem}.` : '')
    || (usable && ((view!.maxGain != null && (gain ?? 0) <= 0) || (exits && exits.tpNet <= 0)) ? 'Precio no operable: la salida con ganancia no cubre los costos.' : usable && risk! > limits!.maxLossUsd ? `Riesgo de ${usd(risk)}, sobre tu límite de ${usd(limits!.maxLossUsd)}.` : '');
  const why = barred || (!usable ? '' : view!.cost?.stopProblem ? `No se puede abrir: ${view!.cost.stopProblem}.` : rule <= 0 && !chosen ? `Vence en ${dte} días: llevá la salida a una fecha antes del vencimiento.` : measured.seen?.size.operable === 0 ? measured.exceeds ?? measured.seen.size.operableWhy.join(' ') : '');
  return {
    subject: s, legs, structure, expiration, expirations, several, dte, chain, body, view: view?.problem ? null : view, building, barred, why, /** La salida que propone el piloto. */ planned, /** La última rueda que se puede elegir. */ maxExit, exitDays, exitOn, /** Hay que decírsela a Paper: la eligió el trader o la regla caía en un día sin rueda. */ chosen,
    outcome: out.key === outKey ? out.view : null, outcomeError: out.key === outKey ? out.error : '', field, exits, risk, gain, measured, inverse,
  };
}
export type Active = ReturnType<typeof useSubject>;
