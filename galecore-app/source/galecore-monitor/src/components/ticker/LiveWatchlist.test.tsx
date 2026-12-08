import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { LiveWatchlist } from './LiveWatchlist';
import { useGexStore } from '../../store/useGexStore';
import { useAppConfigStore } from '../../store/useAppConfigStore';
import { useMarketStore } from '../../store/useMarketStore';
import { fetchMarketDataBatch, searchSymbols } from '../../api/marketdata';
jest.mock('../../api/gex',()=>({fetchGexRules:jest.fn(),fetchGexAnalysis:jest.fn()}));
jest.mock('../../api/marketdata',()=>({fetchMarketDataBatch:jest.fn(),searchSymbols:jest.fn()}));
jest.mock('../../api/space',()=>({fetchSpace:jest.fn(async()=>({items:[],shared:[]})),saveSpaceItem:jest.fn(async()=>undefined)}));
jest.mock('../../api/account',()=>({fetchStrikeAlerts:async()=>({alerts:[],unevaluated:[]})}));
import { fetchSpace, saveSpaceItem } from '../../api/space';
const batch=fetchMarketDataBatch as jest.Mock;
const props={open:true,enabled:true,onClose:jest.fn(),onSelect:jest.fn(),socketStatus:'connected' as const,subscribeSymbol:jest.fn(),unsubscribeSymbol:jest.fn()};

test('arrastrar ordena tickers y grupos, acepta grupos vacíos y persiste al recargar', async () => {
  const {unmount} = render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  const transfer = {setData:jest.fn(), effectAllowed:'', dropEffect:''};
  const row = (name:string) => screen.getByRole('button',{name}).closest('tr')!;
  const dragTo = (from:string, to:string, after = false) => {
    const source = row(from); const target = row(to);
    jest.spyOn(target, 'getBoundingClientRect').mockReturnValue({top:10,height:20} as DOMRect);
    const event = (type:string) => {
      const e = new Event(type, {bubbles:true,cancelable:true});
      Object.defineProperties(e, {dataTransfer:{value:transfer}, clientY:{value:after ? 29 : 11}});
      return e;
    };
    fireEvent(source,event('dragstart'));
    fireEvent(target,event('dragover'));
    const headerTarget = target.classList.contains('watchlist-group');
    const tickerSource = !source.classList.contains('watchlist-group');
    expect(target.className).toContain((after || (headerTarget && tickerSource)) ? 'watchlist-drop-after' : 'watchlist-drop-before');
    fireEvent(target,event('drop'));
    fireEvent(source,event('dragend'));
  };
  dragTo('AAPL','SPY');
  expect(screen.getAllByRole('rowheader').map(el=>el.textContent)).toEqual(['AAPL','SPY']);
  dragTo('AAPL','SPY',true);
  expect(screen.getAllByRole('rowheader').map(el=>el.textContent)).toEqual(['SPY','AAPL']);
  dragTo('AAPL','SPY');
  dragTo('SPY','Instrumentos');
  fireEvent.click(screen.getByRole('button',{name:'Nuevo grupo'}));
  const empty = screen.getByText(/Vacío · arrastrá/).closest('tr')!;
  fireEvent.dragStart(row('SPY'),{dataTransfer:transfer});
  fireEvent.dragOver(empty,{dataTransfer:transfer});
  fireEvent.drop(empty,{dataTransfer:transfer});
  fireEvent.click(screen.getByRole('button',{name:'ETF'}));
  dragTo('SPY','ETF'); // Un grupo contraído también recibe tickers.
  dragTo('Grupo','ETF');
  dragTo('Grupo','Instrumentos',true);
  expect(props.onSelect).not.toHaveBeenCalled();
  await waitFor(()=>expect(saveSpaceItem).toHaveBeenCalled());
  const body = (saveSpaceItem as jest.Mock).mock.calls.at(-1)[2];
  expect(JSON.parse(body.content).groups).toEqual([
    {name:'ETF',symbols:['SPY','AAPL']}, {name:'Instrumentos',symbols:[]}, {name:'Grupo',symbols:[]},
  ]);
  unmount(); localStorage.clear();
  (fetchSpace as jest.Mock).mockResolvedValue({items:[{kind:'preference',key:'watchlist',isOwn:true,content:body.content}],shared:[]});
  render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByRole('rowheader').map(el=>el.textContent)).toEqual(['SPY','AAPL']));
  expect(Array.from(document.querySelectorAll('.watchlist-group')).map(el=>el.textContent)).toEqual(['ETF','Instrumentos','Grupo']);
}, 20000);
beforeEach(()=>{
  jest.clearAllMocks();
  localStorage.clear();
  (fetchSpace as jest.Mock).mockResolvedValue({items:[],shared:[]});
  (saveSpaceItem as jest.Mock).mockResolvedValue(undefined);
  useMarketStore.setState({tickers:{}});
  useAppConfigStore.setState({tickers:['SPY'],loading:false,error:null});
  // Universo sintético de prueba, no una lectura financiera real.
  useGexStore.setState({rules:{} as any,tickers:['SPY','AAPL'],rulesLoading:false,rulesError:null,adHocSymbols:[],selectedSymbol:null,adHocSearch:null});
  batch.mockImplementation(async(symbols:string[])=>symbols.map(symbol=>({symbol,last:101,prevClose:100,open:99,bid:100,ask:102,volume:1000})));
});

test('muestra cotizaciones de plataforma mientras las reglas GEX siguen cargando',async()=>{
  useGexStore.setState({rules:null,tickers:[],rulesLoading:true,rulesError:null,loadRules:jest.fn(async()=>{})});
  render(<LiveWatchlist {...props}/>);
  expect(await screen.findByText('101,00')).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'SPY'})).toBeInTheDocument();
  expect(screen.queryByText('Cargando tickers…')).not.toBeInTheDocument();
});

test('reintenta cotizaciones al actualizar y al reabrir el panel',async()=>{
  batch.mockRejectedValueOnce(new Error('Fallo temporal'));
  const {rerender}=render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('Sin datos')).toHaveLength(2));
  fireEvent.click(screen.getByRole('button',{name:'Actualizar cotizaciones'}));
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  fireEvent.click(screen.getByRole('button',{name:'Actualizar cotizaciones'}));
  await waitFor(()=>expect(batch).toHaveBeenCalledTimes(3));
  rerender(<LiveWatchlist {...props} open={false}/>);
  rerender(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(batch).toHaveBeenCalledTimes(4));
});

test('una actualización fallida o incompleta identifica el precio anterior y oculta el cambio',async()=>{
  render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('+1,00 %')).toHaveLength(2));
  batch.mockRejectedValueOnce(new Error('Fallo temporal'));
  fireEvent.click(screen.getByRole('button',{name:'Actualizar cotizaciones'}));
  await waitFor(()=>expect(screen.getAllByText('Lectura anterior')).toHaveLength(2));
  expect(screen.getAllByText('101,00')).toHaveLength(2);
  expect(screen.queryByText('+1,00 %')).not.toBeInTheDocument();
  batch.mockResolvedValueOnce([{symbol:'SPY',last:103,prevClose:100,open:99,bid:102,ask:104,volume:1000}]);
  fireEvent.click(screen.getByRole('button',{name:'Actualizar cotizaciones'}));
  await waitFor(()=>expect(screen.getByText('+3,00 %')).toBeInTheDocument());
  expect(screen.getAllByText('Lectura anterior')).toHaveLength(1);
  expect(within(screen.getByRole('button',{name:'AAPL'}).closest('tr')!).getByText('101,00')).toBeInTheDocument();
});
test('lee cotizaciones por la API existente y retirar/restaurar no altera el universo de reglas',async()=>{
  render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  expect(screen.getAllByText('+1,00 %')).toHaveLength(2);
  expect(batch).toHaveBeenCalledWith(['SPY','AAPL']);
  expect(props.subscribeSymbol).toHaveBeenCalledWith('AAPL');
  expect(props.subscribeSymbol).not.toHaveBeenCalledWith('SPY');
  fireEvent.click(screen.getByRole('button',{name:'Quitar AAPL del seguimiento'}));
  expect(useGexStore.getState().tickers).toEqual(['SPY','AAPL']);
  expect(props.unsubscribeSymbol).toHaveBeenCalledWith('AAPL');
  fireEvent.click(screen.getByRole('button',{name:'AAPL'}));
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  fireEvent.click(screen.getByRole('button',{name:'SPY'}));
  expect(useGexStore.getState().selectedSymbol).toBe('SPY');
  expect(props.onSelect).toHaveBeenCalledTimes(1);
});
test('el panel conserva la lista al cerrar, Escape cierra y errores de lectura no generan precios',async()=>{
  batch.mockRejectedValue(new Error('Fuente no disponible'));
  const {rerender}=render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('Sin datos')).toHaveLength(2));
  expect(screen.queryByText('101,00')).not.toBeInTheDocument();
  fireEvent.keyDown(document,{key:'Escape'});
  expect(props.onClose).toHaveBeenCalledTimes(1);
  rerender(<LiveWatchlist {...props} open={false}/>);
  expect(screen.getByRole('complementary',{hidden:true})).not.toBeVisible();
  expect(useGexStore.getState().tickers).toEqual(['SPY','AAPL']);
});

test('agregar dos cotizaciones no desplaza la anterior por el límite de un barrido GEX',async()=>{
  useGexStore.setState({adHocSearch:{enabled:true,max_pinned:1,min_query_length:1,max_results:8,allowed_instrument_types:['Equity'],auto_refresh:false}});
  (searchSymbols as jest.Mock).mockImplementation(async(query:string)=>[{symbol:query,description:'Instrumento de prueba'}]);
  render(<LiveWatchlist {...props}/>);
  for (const symbol of ['MSFT','TSLA']) {
    fireEvent.click(screen.getByRole('button',{name:'Agregar símbolo a la watchlist'}));
    const search=screen.getByRole('textbox',{name:'Buscar ticker'});
    fireEvent.change(search,{target:{value:symbol}});
    await within(await screen.findByRole('listbox',{name:'Resultados'})).findByRole('option');
    fireEvent.keyDown(search,{key:'Enter'});
    fireEvent.click(screen.getByRole('button',{name:'Cerrar buscador'}));
    await waitFor(()=>expect(screen.getByRole('button',{name:symbol})).toBeInTheDocument());
  }
  expect(screen.getByRole('button',{name:'MSFT'})).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'TSLA'})).toBeInTheDocument();
  expect(useGexStore.getState().adHocSymbols).toEqual([]);
  fireEvent.click(screen.getByRole('button',{name:'MSFT'}));
  expect(useGexStore.getState().adHocSymbols).toEqual(['MSFT']);
  expect(screen.getByRole('button',{name:'TSLA'})).toBeInTheDocument();
});

test('una lectura posterior válida recupera el ticker tras un error REST',async()=>{
  batch.mockRejectedValueOnce(new Error('Fallo temporal'));
  render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('Sin datos')).toHaveLength(2));
  fireEvent.click(screen.getByRole('button',{name:'Quitar AAPL del seguimiento'}));
  fireEvent.click(screen.getByRole('button',{name:'AAPL'}));
  await waitFor(()=>expect(screen.getByRole('button',{name:'Quitar AAPL del seguimiento'})).toBeInTheDocument());
  await waitFor(()=>expect(within(screen.getByRole('button',{name:'AAPL'}).closest('tr')!).getByText('101,00')).toBeInTheDocument());
  expect(useMarketStore.getState().tickers.AAPL.error.price).toBeUndefined();
  act(() => { useMarketStore.getState().setError('SPY','price','Fallo temporal');
  useMarketStore.getState().updatePrice('SPY',{price:102,size:1,timestamp:new Date().toISOString()}); });
  expect(useMarketStore.getState().tickers.SPY.error.price).toBeUndefined();
});

test('los separadores se contraen sin sacar tickers del seguimiento',async()=>{
  const toggle=jest.fn();
  render(<LiveWatchlist {...props} onToggle={toggle}/>);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  fireEvent.click(screen.getByRole('button',{name:'ETF'}));
  expect(screen.queryByRole('button',{name:'SPY'})).not.toBeInTheDocument();
  expect(useGexStore.getState().tickers).toEqual(['SPY','AAPL']);
  fireEvent.click(screen.getByRole('button',{name:'ETF'}));
  expect(screen.getByRole('button',{name:'SPY'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Abrir watchlist'}));
  expect(toggle).toHaveBeenCalledTimes(1);
});

test('las actualizaciones del padre no roban el foco de la caja de texto',async()=>{
  const {rerender}=render(<><textarea aria-label="Mensaje"/><LiveWatchlist {...props} onClose={()=>{}}/></>);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  const input=screen.getByRole('textbox',{name:'Mensaje'});
  input.focus();
  fireEvent.change(input,{target:{value:'Quiero revisar SPY'}});
  const close=jest.fn();
  rerender(<><textarea aria-label="Mensaje"/><LiveWatchlist {...props} onClose={close}/></>);
  expect(input).toHaveFocus();
  expect(input).toHaveValue('Quiero revisar SPY');
  fireEvent.keyDown(input,{key:'Escape'});
  expect(close).toHaveBeenCalledTimes(1);
});

test('sin trades conserva el último precio y sigue refrescando por REST',async()=>{
  jest.useFakeTimers();
  try {
    render(<LiveWatchlist {...props}/>);
    await act(async()=>{});
    expect(screen.getAllByText('101,00')).toHaveLength(2);
    expect(useMarketStore.getState().tickers.SPY.isStreaming).toBe(false);
    batch.mockResolvedValueOnce([{symbol:'SPY',last:102,prevClose:100,open:99,bid:101,ask:103,volume:1000},
      {symbol:'AAPL',last:0,prevClose:100,open:99,bid:0,ask:0,volume:1000}]);
    await act(async()=>{jest.advanceTimersByTime(40000);});
    expect(screen.getByText('102,00')).toBeInTheDocument();
    expect(screen.getByText('101,00')).toBeInTheDocument();
    expect(batch).toHaveBeenCalledTimes(2);
  } finally {jest.useRealTimers();}
});

test('estar suscripto al socket sin recibir trades también carga el último precio REST',async()=>{
  useMarketStore.getState().setStreaming('SPY',true);
  render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  expect(useMarketStore.getState().tickers.SPY.price).toBe(101);
});

test('una respuesta REST tardía no pisa un trade válido reciente',async()=>{
  let resolve!:(data:any[])=>void;
  batch.mockReturnValueOnce(new Promise(res=>{resolve=res;}));
  render(<LiveWatchlist {...props}/>);
  act(()=>useMarketStore.getState().updatePrice('SPY',{price:105,size:1,timestamp:new Date().toISOString()}));
  await act(async()=>resolve([{symbol:'SPY',last:101,prevClose:100,open:99,bid:100,ask:102,volume:1000}]));
  expect(screen.getByText('105,00')).toBeInTheDocument();
  expect(useMarketStore.getState().tickers.SPY.isStreaming).toBe(true);
});

test('lo agregado, quitado y los grupos se guardan en la cuenta y vuelven al recargar',async()=>{
  (searchSymbols as jest.Mock).mockImplementation(async(query:string)=>[{symbol:query,description:'Instrumento de prueba'}]);
  const {unmount}=render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  fireEvent.click(screen.getByRole('button',{name:'Agregar símbolo a la watchlist'}));
  fireEvent.change(screen.getByRole('textbox',{name:'Buscar ticker'}),{target:{value:'MSFT'}});
  await within(await screen.findByRole('listbox',{name:'Resultados'})).findByRole('option');
  fireEvent.change(screen.getByRole('combobox',{name:'Grupo donde se agrega'}),{target:{value:'ETF'}});
  fireEvent.keyDown(screen.getByRole('textbox',{name:'Buscar ticker'}),{key:'Enter'});
  fireEvent.click(screen.getByRole('button',{name:'Quitar AAPL del seguimiento'}));
  fireEvent.click(screen.getByRole('button',{name:'Nuevo grupo'}));
  await waitFor(()=>expect(saveSpaceItem).toHaveBeenCalled());
  const [kind,key,body]=(saveSpaceItem as jest.Mock).mock.calls.at(-1);
  expect([kind,key]).toEqual(['preference','watchlist']);
  const saved=JSON.parse(body.content);
  expect(saved).toEqual({groups:[{name:'ETF',symbols:['SPY','MSFT']},{name:'Instrumentos',symbols:[]},{name:'Grupo',symbols:[]}],hidden:['AAPL']});
  unmount();
  localStorage.clear();
  (fetchSpace as jest.Mock).mockResolvedValue({items:[{kind:'preference',key:'watchlist',isOwn:true,content:body.content}],shared:[]});
  render(<LiveWatchlist {...props}/>);
  expect(await screen.findByRole('button',{name:'MSFT'})).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Quitar AAPL del seguimiento'})).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Grupo'})).toBeInTheDocument();
});

test('mover un ticker de grupo y renombrar un grupo',async()=>{
  render(<LiveWatchlist {...props}/>);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
  fireEvent.contextMenu(screen.getByRole('button',{name:'AAPL'}));
  fireEvent.click(within(screen.getByRole('menu',{name:'Acciones de AAPL'})).getByRole('menuitem',{name:'Mover a ETF'}));
  fireEvent.click(screen.getByRole('button',{name:'Renombrar grupo ETF'}));
  const name=screen.getByRole('textbox',{name:'Nombre del grupo ETF'});
  fireEvent.change(name,{target:{value:'Principales'}});
  fireEvent.keyDown(name,{key:'Enter'});
  await waitFor(()=>expect(saveSpaceItem).toHaveBeenCalled());
  expect(JSON.parse((saveSpaceItem as jest.Mock).mock.calls.at(-1)[2].content).groups[0]).toEqual({name:'Principales',symbols:['SPY','AAPL']});
});

test('volver a pulsar el simbolo seleccionado vuelve a abrir Mercado', async () => {
  useGexStore.setState({selectedSymbol:'SPY'});
  render(<LiveWatchlist {...props}/>);
  const symbol = screen.getByRole('button',{name:'SPY'});
  fireEvent.click(symbol);
  expect(useGexStore.getState().selectedSymbol).toBe('SPY');
  expect(props.onSelect).toHaveBeenCalledTimes(1);
  fireEvent.click(symbol);
  expect(useGexStore.getState().selectedSymbol).toBe('SPY');
  expect(props.onSelect).toHaveBeenCalledTimes(2);
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
});

test('un simbolo rechazado por las reglas existentes no cambia seleccion ni navega', async () => {
  useGexStore.setState({tickers:['SPY'],selectedSymbol:'SPY',adHocSearch:null});
  useAppConfigStore.setState({tickers:['SPY','AAPL']});
  render(<LiveWatchlist {...props}/>);
  fireEvent.click(screen.getByRole('button',{name:'AAPL'}));
  expect(useGexStore.getState().selectedSymbol).toBe('SPY');
  expect(props.onSelect).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('no');
  await waitFor(()=>expect(screen.getAllByText('101,00')).toHaveLength(2));
});
