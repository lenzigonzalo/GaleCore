import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import reportWebVitals from './reportWebVitals';

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement
);

// Catálogo de la guía (§11): sólo en desarrollo, fuera de la navegación y sin sesión.
const DevDiseno = React.lazy(() => import('./pages/DevDiseno').then(m => ({ default: m.DevDiseno })));
const catalog = process.env.NODE_ENV !== 'production' && window.location.pathname === '/dev/diseno';

root.render(
  <React.StrictMode>
    {catalog ? <React.Suspense fallback={null}><DevDiseno /></React.Suspense> : <App />}
  </React.StrictMode>
);

reportWebVitals();
