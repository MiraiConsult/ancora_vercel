import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// As telas são baixadas sob demanda. Depois de uma publicação, quem está com a
// aba aberta pede um arquivo que não existe mais: recarrega uma vez para pegar
// a versão nova (a marca na sessão evita recarregar em círculo).
window.addEventListener('vite:preloadError', () => {
  const marca = 'mf.recarregou';
  if (sessionStorage.getItem(marca)) return;
  sessionStorage.setItem(marca, '1');
  window.location.reload();
});
window.addEventListener('load', () => setTimeout(() => sessionStorage.removeItem('mf.recarregou'), 10000));

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
