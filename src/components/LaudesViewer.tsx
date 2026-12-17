import { useEffect, useRef, useState } from 'react';
import { X, ExternalLink, WifiOff, Loader2, AlertTriangle, RefreshCw, CheckCircle2, Minus, Plus } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

interface LaudesViewerProps {
  title: string;
  url: string;
  onClose: () => void;
}

const CACHE_KEY = 'laudes-paulus-salvo';
const FONT_KEY = 'laudes-paulus-fonte';
const FETCH_TIMEOUT_MS = 15000;

interface SavedLaudes {
  title: string;
  dayLabel: string | null;
  text: string;
  source: string;
  fetchedAt: string;
  savedOn: string; // AAAA-MM-DD do dia em que foi salvo (no aparelho)
}

function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadSaved(): SavedLaudes | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as SavedLaudes) : null;
  } catch {
    return null;
  }
}

async function fetchLaudes(): Promise<SavedLaudes> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch('/api/laudes', { signal: controller.signal });
    let data: any = null;
    try { data = await res.json(); } catch { /* resposta sem JSON */ }
    if (!res.ok || !data?.text) throw new Error(data?.error || `Erro ${res.status}`);
    const record: SavedLaudes = {
      title: data.title || 'Laudes',
      dayLabel: data.dayLabel || null,
      text: data.text,
      source: data.source,
      fetchedAt: data.fetchedAt,
      savedOn: todayKey(),
    };
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(record)); } catch { /* armazenamento cheio */ }
    return record;
  } catch (err: any) {
    if (err?.name === 'AbortError') throw new Error('Demorou demais para responder. Tente de novo.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Laudes da Paulus como TEXTO (buscado no servidor — functions/api/laudes.ts),
 * em vez de iframe. No celular o iframe falhava e a tela ficava parada; aqui
 * há tempo limite, mensagem de erro com "Tentar de novo", cópia salva para uso
 * offline e botão para abrir o site original no navegador.
 */
export default function LaudesViewer({ title, url, onClose }: LaudesViewerProps) {
  const isOnline = useOnlineStatus();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedLaudes | null>(null);
  const [fontSize, setFontSize] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(FONT_KEY));
      return n >= 12 && n <= 26 ? n : 16;
    } catch {
      return 16;
    }
  });
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    (async () => {
      const cached = loadSaved();
      if (cached) setSaved(cached);

      // Já tem a cópia de hoje: mostra na hora, sem rede.
      if (cached && cached.savedOn === todayKey()) {
        setLoading(false);
        return;
      }
      if (!isOnline) {
        if (!cached) setError('Sem internet e nenhuma cópia salva das Laudes ainda. Conecte-se uma vez para salvar.');
        setLoading(false);
        return;
      }
      try {
        const record = await fetchLaudes();
        if (alive.current) setSaved(record);
      } catch (err: any) {
        if (alive.current) setError(err?.message || 'Não foi possível buscar as Laudes agora.');
      } finally {
        if (alive.current) setLoading(false);
      }
    })();
    return () => { alive.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRefresh = async () => {
    if (!isOnline) return;
    setRefreshing(true);
    setError(null);
    try {
      const record = await fetchLaudes();
      if (alive.current) setSaved(record);
    } catch (err: any) {
      if (alive.current) setError(err?.message || 'Não foi possível atualizar agora.');
    } finally {
      if (alive.current) setRefreshing(false);
    }
  };

  const changeFont = (delta: number) => {
    setFontSize(prev => {
      const next = Math.min(26, Math.max(12, prev + delta));
      try { localStorage.setItem(FONT_KEY, String(next)); } catch { /* ignora */ }
      return next;
    });
  };

  const isOld = !!saved && saved.savedOn !== todayKey();
  const blocks = saved ? saved.text.split(/\n{2,}/) : [];

  return (
    <div className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-2xl sm:rounded-3xl rounded-t-3xl shadow-2xl border border-slate-100 h-[90vh] sm:h-[85vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 shrink-0 gap-2">
          <div className="min-w-0">
            <h3 className="font-black text-slate-800 text-sm truncate">{title || 'Laudes (Ofício)'}</h3>
            {saved?.dayLabel && <p className="text-[10px] font-bold text-slate-400 truncate">{saved.dayLabel}</p>}
            {!isOnline && (
              <p className="flex items-center gap-1 text-[10px] font-bold text-amber-600 mt-0.5">
                <WifiOff className="w-3 h-3 shrink-0" />
                Sem internet — mostrando o texto salvo.
              </p>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button onClick={() => changeFont(-2)} title="Diminuir letra" className="p-2 text-slate-400 hover:text-brand-blue rounded-lg hover:bg-slate-50">
              <Minus className="w-4 h-4" />
            </button>
            <button onClick={() => changeFont(2)} title="Aumentar letra" className="p-2 text-slate-400 hover:text-brand-blue rounded-lg hover:bg-slate-50">
              <Plus className="w-4 h-4" />
            </button>
            <button
              onClick={handleRefresh}
              disabled={refreshing || loading || !isOnline}
              title={isOnline ? 'Atualizar' : 'Precisa de internet para atualizar'}
              className="p-2 text-slate-400 hover:text-brand-blue rounded-lg hover:bg-slate-50 disabled:opacity-30"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <a href={url} target="_blank" rel="noreferrer" title="Abrir no site da Paulus" className="p-2 text-slate-400 hover:text-brand-blue rounded-lg hover:bg-slate-50">
              <ExternalLink className="w-4 h-4" />
            </a>
            <button onClick={onClose} title="Fechar" className="p-2 text-slate-400 hover:text-red-500 rounded-lg hover:bg-slate-50">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          {isOld && !loading && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 mb-4 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              <p className="text-amber-800 text-xs font-medium">
                Esta é a cópia salva em {new Date(saved!.savedOn + 'T12:00:00').toLocaleDateString('pt-BR')}. Toque em atualizar (com internet) para ver a de hoje.
              </p>
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center gap-3 pt-16 text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin" />
              <p className="text-xs">Buscando as Laudes...</p>
            </div>
          ) : error && !saved ? (
            <div className="bg-red-50 border border-red-100 rounded-2xl p-5 space-y-3">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                <p className="text-red-700 text-sm font-medium">{error}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {isOnline && (
                  <button onClick={handleRefresh} disabled={refreshing} className="text-xs font-black uppercase tracking-wide bg-red-600 text-white px-3 py-2 rounded-lg disabled:opacity-50">
                    {refreshing ? 'Tentando...' : 'Tentar de novo'}
                  </button>
                )}
                <a href={url} target="_blank" rel="noreferrer" className="text-xs font-black uppercase tracking-wide bg-white border border-red-200 text-red-600 px-3 py-2 rounded-lg">
                  Abrir no site
                </a>
              </div>
            </div>
          ) : saved ? (
            <>
              {error && (
                <div className="bg-amber-50 border border-amber-100 rounded-2xl p-3 mb-4 text-xs text-amber-700 font-medium">
                  {error} Mostrando a cópia salva.
                </div>
              )}
              <div className="text-slate-700 leading-relaxed space-y-3" style={{ fontSize }}>
                {blocks.map((b, i) => {
                  const isHeading = b.length <= 60 && b === b.toUpperCase() && /[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/.test(b);
                  return isHeading ? (
                    <h4 key={i} className="font-black text-slate-800 pt-3" style={{ fontSize: fontSize + 1 }}>{b}</h4>
                  ) : (
                    <p key={i} className="whitespace-pre-wrap">{b}</p>
                  );
                })}
              </div>
              <p className="flex items-center gap-1 text-[10px] text-slate-300 mt-8 pt-4 border-t border-slate-50">
                <CheckCircle2 className="w-3 h-3" />
                Fonte: Paulus — salvo no aparelho em {new Date(saved.fetchedAt).toLocaleString('pt-BR')}
              </p>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
