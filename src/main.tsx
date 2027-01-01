import { initTheme } from './kit';
import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { registerSW } from 'virtual:pwa-register';

initTheme();

// Recarrega sozinho quando há versão nova (registerType 'autoUpdate') e
// procura por ela sempre que o app volta para a tela.
registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) registration?.update().catch(() => {});
    });
  },
});

// Em vez de tela branca, mostra o erro para ser fotografado e corrigido.
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  declare props: { children: ReactNode };
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{ padding: 24, fontFamily: 'sans-serif', color: '#111', background: '#fff', minHeight: '100vh' }}>
        <h2>Não foi possível abrir esta tela</h2>
        <p>Tire um print e envie ao responsável pelo app.</p>
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{`${error.message}\n\n${(error.stack || '').slice(0, 900)}`}</pre>
        <button style={{ padding: '12px 20px', fontSize: 16 }} onClick={() => window.location.reload()}>
          Recarregar
        </button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
