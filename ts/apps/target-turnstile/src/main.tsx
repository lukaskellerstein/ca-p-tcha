import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@pie/core/theme.css';
import './turnstile.css';
import { App } from './App.js';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
