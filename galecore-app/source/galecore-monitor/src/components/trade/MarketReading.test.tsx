import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { MarketReadingData, ReadingExplanation, ReadingLeg } from '../../api/marketReading';
import { MarketReading } from './MarketReading';

const leg = (id: string, name: string, move: number | null, state: ReadingLeg['state'] = 'comun'): ReadingLeg => ({ id, name, origin: id, move, unit: '%', usual: move == null ? null : 1, strong: 2, rank: 50, state, asOf: '2026-12-24', source: 'x' });
const none = (id: string, title: string): ReadingExplanation => ({ id, title, status: 'no_arranca', side: 0, why: 'Dentro de lo común.', for: [], against: [], sameOrigin: [], missing: [] });
const rates: ReadingExplanation = { ...none('tasas', 'Suben las tasas largas y a la vez caen las acciones'), status: 'se_sostiene', why: 'Bonos largos −4,1 %.', for: [{ text: 'SPY −3,0 %: va para el mismo lado.', origin: 'precio' }], against: [{ text: 'Dólar −1,2 %: no es lo que suele pasar.', origin: 'dólar' }] };
const week = { sessions: 5, from: '2026-12-18', to: '2026-12-28', spy: leg('spy', 'SPY', -3), legs: [leg('bonos', 'Bonos largos', -4.1, 'fuerte'), leg('oro', 'Oro', 0.2)], explanations: [rates, none('cobertura', 'Cambia lo que se paga por cubrirse')] };
const reading: MarketReadingData = {
  generatedAt: '', dataAt: '', session: '2026-12-28', exitOn: null, quality: 'completa', headline: 'En cinco ruedas, suben las tasas largas y a la vez caen las acciones.', detail: 'SPY hizo −3,0 %.', leading: 'tasas', leadingSessions: 5,
  week, last: { ...week, sessions: 1 }, decider: { text: 'Mirá los bonos largos (TLT) y SPY.', symbol: 'TLT', last: 79.67, above: 81.2, below: 78.1, level: 'Fuera de esos precios sería un movimiento fuerte.' },
  event: { name: 'Inflación (CPI)', date: '2027-01-13', time: '08:30', source: 'BLS', beforeExit: false, tests: 'Pone a prueba las tasas.' }, chain: [{ topic: 'Rango', text: 'Hasta el 05/02 cuesta 3,5 %.' }], assumptions: ['Coincidir no es causar.'], missing: [],
};

test('la frase y el próximo evento van a la vista; un clic abre lo que apoya, lo que contradice y qué mirar', () => {
  render(<MarketReading reading={reading}/>);
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(reading.headline);
  expect(screen.getByText('Qué la apoya, qué la contradice y qué mirar').closest('details')!.open).toBe(false);
  expect(screen.getByText('A favor').parentElement!.textContent).toContain('Bonos largos −4,1 %.');
  expect(screen.getByText('En contra').parentElement!.textContent).toContain('Dólar −1,2 %');
  expect(screen.getByText('TLT 79,67')).toBeTruthy(); expect(screen.getByText('Abajo 78,10')).toBeTruthy(); expect(screen.getByText('Arriba 81,20')).toBeTruthy();
  expect(screen.getByText(/13 ene, 08:30 de Nueva York · después de tu salida/)).toBeTruthy();
  fireEvent.click(screen.getByText('Otras explicaciones y medidas')); expect(screen.getByText('Sin cambios')).toBeTruthy(); expect(screen.getAllByText('−4,10 %')).toHaveLength(2);
});

test('sin nada fuera de lo común queda una frase, sin listas vacías', () => {
  render(<MarketReading reading={{ ...reading, headline: 'Nada fuera de lo común: ninguna explicación se destaca.', leading: null, leadingSessions: null, event: null, chain: [], week: { ...week, explanations: week.explanations.map(e => none(e.id, e.title)) } }}/>);
  expect(screen.queryByText('A favor')).toBeNull(); expect(screen.queryByText('En contra')).toBeNull(); expect(screen.queryByText('Qué mirar en la cadena')).toBeNull();
});

test('un dato viejo se nombra y no aparece como cero; con la bolsa cerrada se avisa', () => {
  render(<MarketReading reading={{ ...reading, quality: 'con_reservas', week: { ...week, legs: [leg('oro', 'Oro', null, 'viejo')] } }}/>);
  expect(screen.getByText('Sin contar: Oro')).toBeTruthy(); expect(screen.getByText('Bolsa cerrada · cierre del 28 dic')).toBeTruthy(); expect(screen.getByTitle('Último dato: 24 dic').textContent).toBe('—');
});

test('sin datos queda el motivo; cargando y con error no hay lectura', () => {
  const retry = jest.fn(); const { rerender } = render(<MarketReading reading={{ ...reading, quality: 'sin_datos', headline: 'No se puede leer el mercado: falta la vela de hoy.', detail: '', leading: null, week: null, last: null, decider: null, event: null, chain: [] }}/>);
  expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('No se puede leer'); expect(screen.queryByText('Otras explicaciones y medidas')).toBeNull();
  rerender(<MarketReading reading={null}/>); expect(screen.getByLabelText('Leyendo el mercado')).toBeTruthy();
  rerender(<MarketReading reading={null} error="Tastytrade no respondió." onRetry={retry}/>); fireEvent.click(screen.getByRole('button', { name: 'Reintentar' })); expect(retry).toHaveBeenCalled();
});
