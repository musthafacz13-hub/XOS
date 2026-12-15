import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let swRegistered = false;
  const registerPwaWorker = () => {
    if (swRegistered) return;
    swRegistered = true;
    void import('virtual:pwa-register').then(({registerSW}) => {
      registerSW({
        immediate: true,
      });
    });
  };
  const schedulePwa = () => {
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(registerPwaWorker, { timeout: 500 });
    } else {
      window.setTimeout(registerPwaWorker, 150);
    }
  };
  if (document.readyState === 'complete') {
    schedulePwa();
  } else {
    window.addEventListener('load', schedulePwa, { once: true });
  }
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const loadDeferredFonts = () => {
    if (document.querySelector('link[data-ovelis-fonts]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.ovelisFonts = '1';
    link.href =
      'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=optional';
    document.head.appendChild(link);
  };

  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof w.requestIdleCallback === 'function') {
    w.requestIdleCallback(loadDeferredFonts, { timeout: 2500 });
  } else {
    window.setTimeout(loadDeferredFonts, 1200);
  }
}
