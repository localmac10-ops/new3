import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { getProfile } from './core/deviceTier';
import { startTheme } from './store/prefsStore';
import { startPwa } from './store/pwaStore';
import { App } from './App';

getProfile(); // sets the hardware tier on <html> before the first paint
startTheme();
startPwa();
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
