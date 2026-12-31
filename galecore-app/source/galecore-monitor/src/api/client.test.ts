import { AxiosAdapter } from 'axios';
import { getAccessToken } from '../auth/supabase';
import apiClient from './client';

jest.mock('../auth/supabase', () => ({
  getAccessToken: jest.fn(),
}));

const mockGetAccessToken = jest.mocked(getAccessToken);
const adapter: AxiosAdapter = async (config) => ({
  config,
  data: null,
  headers: {},
  status: 200,
  statusText: 'OK',
});

afterEach(() => {
  jest.resetAllMocks();
  sessionStorage.clear();
  delete process.env.REACT_APP_API_KEY;
});

test('env?a el token de la sesi?n de Supabase como Bearer', async () => {
  mockGetAccessToken.mockResolvedValue('token-sintetico');

  const { config } = await apiClient.get('/recurso-de-prueba', { adapter });

  expect(config.headers.get('Authorization')).toBe('Bearer token-sintetico');
  expect(config.headers.has('X-API-KEY')).toBe(false);
});

test('sin sesi?n no usa los respaldos legados', async () => {
  mockGetAccessToken.mockResolvedValue(null);
  sessionStorage.setItem('galecore:apiKey', 'valor-sintetico-de-prueba');
  process.env.REACT_APP_API_KEY = 'valor-sintetico-de-entorno';

  const { config } = await apiClient.get('/recurso-de-prueba', { adapter });

  expect(config.headers.has('Authorization')).toBe(false);
  expect(config.headers.has('X-API-KEY')).toBe(false);
});
