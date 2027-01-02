import React from 'react';
import type { Expiry } from '../../api/trade';
import type { MenuItem } from '../common/ContextMenu';
import { day } from '../trade/format';
import { COLUMN, AXIS } from './chart/scale';
import { Profile, ProfileScope, scopeName } from './layers';
import { Drop } from './TopBar';

/** Qué vencimientos suman las columnas por strike. Si alguno no llegó, lo dice acá mismo. */
export function ProfileFilter({ gex, oi, scope, range, term, profile, onScope }: { gex: boolean; oi: boolean; scope: ProfileScope; range: [number, number]; term: Expiry[]; profile: Profile; onScope: (s: ProfileScope) => void }) {
  if (!gex && !oi) return null;
  const pick = (id: string): MenuItem => ({ label: scopeName(id, range), shortcut: id === scope ? '✓' : undefined, onSelect: () => onScope(id) }), short = profile.waiting.length + profile.failed.length, all = profile.used.length + short;
  return <div className="tm-profile" style={{ right: AXIS, width: COLUMN * (Number(gex) + Number(oi)) }}><Drop label="Vencimientos del GEX e interés abierto" items={[...['setup', '7', '30', 'todos'].map(pick), 'separator', ...term.slice(0, 14).map((t): MenuItem => ({ label: `${day(t.label)} · ${t.dte} d`, shortcut: scope === t.label ? '✓' : undefined, onSelect: () => onScope(t.label) }))]}>{scopeName(scope, range)} ▾</Drop>
    <span className={profile.failed.length ? 'warn' : ''}>{oi && <b>OI</b>}{gex && <b>GEX</b>}{short > 0 && <i title={profile.failed.length ? `No llegaron: ${profile.failed.map(e => day(e)).join(', ')}` : 'Leyendo cadenas'}>{profile.used.length} de {all}</i>}</span></div>;
}
