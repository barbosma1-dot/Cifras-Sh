// Cópia da biblioteca de cifras guardada no aparelho.
// Antes, toda tela baixava TODAS as cifras (com letra) de novo. Agora a cópia
// salva aparece na hora e, por trás, só baixa o que é novo ou foi editado
// (compara id + updated_at) e remove o que foi excluído.
import { supabase, fetchAllRows } from './supabase';
import type { Chord } from '../types';

const DB_NAME = 'cifra-sh-library';
const STORE = 'kv';
const CHUNK = 100; // ids por consulta (limite de tamanho da URL)

let memory: { user: string; chords: Chord[] } | null = null;
let inflight: Promise<{ data: Chord[]; error: any }> | null = null;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// O cache é separado por usuário: cada um enxerga cifras diferentes.
async function currentUser(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id || 'anon';
}

async function readCache(user: string): Promise<Chord[] | null> {
  if (memory?.user === user) return memory.chords;
  try {
    const db = await openDb();
    const chords = await new Promise<Chord[] | undefined>((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).get(user);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (chords) memory = { user, chords };
    return chords || null;
  } catch {
    return null;
  }
}

async function writeCache(user: string, chords: Chord[]) {
  memory = { user, chords };
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(chords, user);
    tx.oncomplete = () => db.close();
  } catch { /* sem armazenamento: fica só na memória */ }
}

const byTitle = (a: Chord, b: Chord) => (a.title || '').localeCompare(b.title || '', 'pt-BR');

const fetchEverything = () =>
  fetchAllRows<Chord>((from, to) => supabase.from('chords').select('*').order('title').order('id').range(from, to));

async function doSync(): Promise<{ data: Chord[]; error: any }> {
  const user = await currentUser();
  const cached = await readCache(user);

  if (!cached?.length) {
    const full = await fetchEverything();
    if (!full.error) await writeCache(user, full.data);
    return full;
  }

  const index = await fetchAllRows<{ id: string; updated_at: string }>((from, to) =>
    supabase.from('chords').select('id,updated_at').order('id').range(from, to));
  if (index.error) return { data: cached, error: index.error };

  const known = new Map(cached.map(c => [c.id, c]));
  const changed = index.data.filter(r => known.get(r.id)?.updated_at !== r.updated_at).map(r => r.id);

  if (changed.length === 0 && index.data.length === cached.length) return { data: cached, error: null };

  if (changed.length > 500) {
    const full = await fetchEverything();
    if (!full.error) await writeCache(user, full.data);
    return full;
  }

  const chunks: string[][] = [];
  for (let i = 0; i < changed.length; i += CHUNK) chunks.push(changed.slice(i, i + CHUNK));
  const results = await Promise.all(chunks.map(ids => supabase.from('chords').select('*').in('id', ids)));
  for (const r of results) {
    if (r.error) return { data: cached, error: r.error };
    (r.data as Chord[]).forEach(c => known.set(c.id, c));
  }
  const data = index.data.map(r => known.get(r.id)).filter((c): c is Chord => !!c).sort(byTitle);
  await writeCache(user, data);
  return { data, error: null };
}

/**
 * Devolve a biblioteca atualizada. `onCached` recebe na hora a cópia salva no
 * aparelho (se houver), antes de consultar o servidor.
 */
export async function syncLibrary(onCached?: (chords: Chord[]) => void): Promise<{ data: Chord[]; error: any }> {
  if (onCached) {
    const cached = await readCache(await currentUser());
    if (cached?.length) onCached(cached);
  }
  // Depois de editar/importar, não reaproveita uma sincronização que começou antes.
  const previous = inflight;
  const next = (async () => { if (previous) await previous.catch(() => {}); return doSync(); })();
  inflight = next;
  try {
    return await next;
  } finally {
    if (inflight === next) inflight = null;
  }
}
