import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { registerServiceWorker } from './lib/push';
import './index.css';
import { installMotionTokens } from '@/components/ds/motion';
// The shared kit's base for native fields and icons (after index.css: it uses the layers index.css declares).
import './styles/kit-base.css';
import { DesignSurfaceProvider } from '@/components/ui/design-surface';

installMotionTokens(document.documentElement);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DesignSurfaceProvider>
      <App />
    </DesignSurfaceProvider>
  </StrictMode>,
);

if (import.meta.env.PROD) void registerServiceWorker().catch(() => {});

// Phones (UI-036): the part of the screen the keyboard leaves visible, so dialogs can sit and scroll inside it
// and their buttons stay reachable while typing. Read by index.css; unused on desktop.
const vv = window.visualViewport;
if (vv) {
  const root = document.documentElement.style;
  const update = () => {
    root.setProperty('--vv-height', `${Math.round(vv.height)}px`);
    root.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
  };
  update();
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
}
