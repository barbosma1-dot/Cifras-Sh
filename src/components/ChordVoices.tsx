import { useState, type CSSProperties } from 'react';
import { X, Plus, Pencil, Trash2, Loader2, LocateFixed, AlertTriangle, Mic, Target, Eye, EyeOff, Filter } from 'lucide-react';
import { useBackButton } from '../hooks/useBackButton';
import { Modal, ModalActions } from '../kit';
import {
  buildExcerpt,
  canManageAnnotation,
  createAnnotation,
  plainLineText,
  updateAnnotation,
  type AnnotationContext,
  type AnnotationScope,
  type ChordAnnotation,
  type ResolvedAnchor
} from '../lib/chordAnnotations';
import {
  VOICES,
  VOICE_HL_TEXT,
  VOICE_TEXT_MAX,
  buildVoicePayload,
  readVoicePayload,
  voiceDef,
  type VoiceId,
  type VoiceMark
} from '../lib/voiceDivision';
import { readSel, type LineSpan } from '../lib/annotationSpans';
import { ScopeChip, ScopePicker } from './AnnotationParts';
import { renderInlineChords, toScreenText, toStoredText, type ChordTools } from '../lib/inlineChords';

/**
 * Camada "Divisão de voz": marca-texto colorido nas sílabas que cada voz
 * canta (ver LyricSpans.tsx), chips para ligar/desligar cada voz e modo foco
 * (só uma voz em destaque). Os dados ficam em `chord_annotations`
 * (`kind = 'voice'`); quem orquestra o estado é `useChordComments`.
 */

// ---------------------------------------------------------------------------
// Letra própria da voz (usada por wrapLine)
// ---------------------------------------------------------------------------

export function VoiceAltLyrics({ marks, chordTools }: { marks: VoiceMark[]; chordTools: ChordTools }) {
  const alts = marks.filter(m => m.last && m.text);
  if (alts.length === 0) return null;
  return (
    <div className="mt-0.5 mb-1.5 space-y-0.5">
      {alts.map(m => {
        const v = voiceDef(m.voice);
        return (
          <p
            key={m.id}
            className="voice-label text-[0.8em] leading-snug whitespace-pre-line font-semibold"
            style={{ '--voice-ink': v.ink, '--voice-hl': v.hl } as CSSProperties}
          >
            <span className="text-[0.7em] font-black uppercase tracking-wide mr-1">{v.label}:</span>
            <span style={{ background: v.hl, color: VOICE_HL_TEXT, borderRadius: 3, padding: '0 2px' }}>{renderInlineChords(m.text || '', chordTools, 'font-black')}</span>
          </p>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chips (ligar/desligar voz + modo foco)
// ---------------------------------------------------------------------------

export function VoiceChips({
  present,
  hidden,
  focusMode,
  focus,
  onToggle,
  onFocusMode,
  onPickFocus,
  onHide,
  comments
}: {
  /** Esconde a barra inteira (não apaga as divisões; o marca-texto segue o estado de cada voz). */
  onHide?: () => void;
  /** Botão de mostrar/ocultar os comentários na cifra (só aparece se houver comentários). */
  comments?: { count: number; shown: boolean; onToggle: () => void; onFilter?: () => void; filtered?: boolean };
  present: VoiceId[];
  hidden: Set<VoiceId>;
  focusMode: boolean;
  focus: VoiceId | null;
  onToggle: (id: VoiceId) => void;
  onFocusMode: () => void;
  onPickFocus: (id: VoiceId) => void;
}) {
  return (
    <div
      className="fixed left-3 right-3 bottom-[4.75rem] z-[62] mx-auto max-w-lg flex items-center gap-1.5 overflow-x-auto rounded-2xl bg-white/95 border border-slate-200 shadow-lg backdrop-blur px-2 py-1.5"
      role="group"
      aria-label="Divisão de voz"
    >
      {comments && (
        <button
          onClick={comments.onToggle}
          aria-pressed={comments.shown}
          title={comments.shown ? 'Ocultar comentários' : 'Mostrar comentários'}
          className={`shrink-0 flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-black ${
            comments.shown ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-400 line-through'
          }`}
        >
          {comments.shown ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />} Notas {comments.count}
        </button>
      )}

      {comments?.onFilter && (
        <button
          onClick={comments.onFilter}
          title="Escolher quais comentários ver (por título)"
          aria-label="Filtrar comentários por título"
          className={`shrink-0 flex items-center rounded-full p-1.5 ${
            comments.filtered ? 'bg-brand-orange text-white' : 'bg-slate-100 text-slate-600'
          }`}
        >
          <Filter className="w-3.5 h-3.5" />
        </button>
      )}

      {present.length > 0 && (
      <button
        onClick={onFocusMode}
        aria-pressed={focusMode}
        title="Modo foco: destaca só uma voz"
        className={`shrink-0 flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-black ${
          focusMode ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
        }`}
      >
        <Target className="w-3.5 h-3.5" /> Foco
      </button>
      )}

      {present.map(id => {
        const v = voiceDef(id);
        const on = focusMode ? focus === id : !hidden.has(id);
        return (
          <button
            key={id}
            onClick={() => (focusMode ? onPickFocus(id) : onToggle(id))}
            aria-pressed={on}
            className="shrink-0 flex items-center gap-1.5 rounded-full border-2 px-2.5 py-1 text-xs font-bold transition-colors"
            style={
              on
                ? { background: v.color, borderColor: v.color, color: id === 'contralto' ? '#422006' : '#fff' }
                : { background: '#fff', borderColor: '#cbd5e1', color: '#94a3b8', textDecoration: 'line-through' }
            }
          >
            {v.label}
          </button>
        );
      })}

      {onHide && (
        <button
          onClick={onHide}
          title="Ocultar esta barra"
          aria-label="Ocultar a barra de vozes"
          className="shrink-0 ml-auto flex items-center rounded-full p-1.5 bg-slate-100 text-slate-500 active:opacity-70"
        >
          <EyeOff className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

/** Botão pequeno e discreto para reabrir a barra quando ela está oculta. */
export function VoiceBarReopen({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      title="Mostrar a barra de vozes e comentários"
      aria-label="Mostrar a barra de vozes e comentários"
      className="fixed right-3 bottom-[4.75rem] z-[62] flex items-center justify-center w-8 h-8 rounded-full bg-white/80 border border-slate-200 text-slate-500 shadow backdrop-blur opacity-70 active:opacity-100"
    >
      <Mic className="w-4 h-4" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Painel (lista)
// ---------------------------------------------------------------------------

export function VoicePanel({
  chordTools,
  ctx,
  items,
  fromCache,
  loading,
  onClose,
  onNew,
  onGo,
  onEdit,
  onDelete,
  barVisible,
  onToggleBar
}: {
  chordTools: ChordTools;
  ctx: AnnotationContext;
  items: { a: ChordAnnotation; anchor: ResolvedAnchor }[];
  /** Barra de chips de voz visível no rodapé? */
  barVisible: boolean;
  onToggleBar: () => void;
  fromCache: boolean;
  loading: boolean;
  onClose: () => void;
  onNew: () => void;
  onGo: (line: number) => void;
  onEdit: (a: ChordAnnotation) => void;
  onDelete: (a: ChordAnnotation) => Promise<void>;
}) {
  useBackButton(true, onClose);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  return (
    <Modal open onClose={onClose} title="Divisão de voz">
        <div className="pb-3">
          {ctx.canCreate && (
          <button
            onClick={onNew}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-brand-orange text-white font-bold text-sm active:opacity-80"
          >
            <Plus className="w-4 h-4" /> Nova divisão
          </button>
          )}
          <button
            onClick={onToggleBar}
            aria-pressed={barVisible}
            className="mt-2 w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm active:opacity-80"
          >
            {barVisible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            {barVisible ? 'Ocultar barra de vozes' : 'Mostrar barra de vozes'}
          </button>
          {fromCache && (
            <p className="mt-2 text-xs text-amber-700 bg-amber-50 rounded-xl px-3 py-2">
              Sem conexão: mostrando a última cópia salva. Para criar ou editar é preciso estar online.
            </p>
          )}
        </div>

        <div className="space-y-3">
          {loading && items.length === 0 ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 animate-spin text-brand-blue" />
            </div>
          ) : items.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-8">
              Nenhuma divisão de voz nesta cifra ainda. Marque um trecho e escolha quem canta.
            </p>
          ) : (
            items.map(({ a, anchor }) => {
              const pv = readVoicePayload(a.payload);
              const def = pv.voice ? voiceDef(pv.voice) : null;
              const manage = canManageAnnotation(a, ctx);
              return (
                <div
                  key={a.id}
                  className="rounded-2xl border border-slate-200 p-3 border-l-[6px]"
                  style={{ borderLeftColor: def?.color || '#cbd5e1' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-black" style={{ color: def?.ink }}>
                      {def?.label || 'Voz desconhecida'}
                    </p>
                    <ScopeChip a={a} ctx={ctx} />
                  </div>

                  {(readSel(a.payload) || a.excerpt) && (
                    <p className="mt-1.5 text-xs italic text-slate-500 border-l-2 pl-2 line-clamp-3" style={{ borderColor: def?.hl || '#e2e8f0' }}>
                      {readSel(a.payload) || a.excerpt}
                    </p>
                  )}
                  {pv.text && (
                    <p className="mt-2 text-sm whitespace-pre-line break-words" style={{ color: def?.ink }}>
                      <span className="text-[10px] font-black uppercase tracking-wide text-slate-400 block">Letra desta voz</span>
                      {renderInlineChords(pv.text, chordTools, 'font-black')}
                    </p>
                  )}

                  {anchor.status === 'lost' && (
                    <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700 bg-amber-50 rounded-lg px-2 py-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                      O trecho foi alterado na cifra e não foi encontrado. A divisão continua salva.
                    </p>
                  )}

                  <div className="mt-2 flex items-center gap-1 flex-wrap">
                    {anchor.status !== 'lost' && (
                      <button
                        onClick={() => onGo(anchor.start)}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 text-xs font-bold text-slate-600 active:opacity-70"
                      >
                        <LocateFixed className="w-3.5 h-3.5" /> Ir ao trecho
                      </button>
                    )}
                    {manage && (
                      <>
                        <button
                          onClick={() => onEdit(a)}
                          className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 text-xs font-bold text-slate-600 active:opacity-70"
                        >
                          <Pencil className="w-3.5 h-3.5" /> Editar
                        </button>
                        {confirmId === a.id ? (
                          <button
                            disabled={busyId === a.id}
                            onClick={async () => {
                              setBusyId(a.id);
                              await onDelete(a);
                              setBusyId(null);
                              setConfirmId(null);
                            }}
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-500 text-xs font-bold text-white active:opacity-70 disabled:opacity-60"
                          >
                            {busyId === a.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                            Confirmar
                          </button>
                        ) : (
                          <button
                            onClick={() => setConfirmId(a.id)}
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 text-xs font-bold text-red-600 active:opacity-70"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Apagar
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Formulário (nova / editar)
// ---------------------------------------------------------------------------

export type VoiceFormState =
  | { mode: 'new'; start: number; end: number; spans: LineSpan[]; sel: string }
  | { mode: 'edit'; annotation: ChordAnnotation };

/** Letra principal das linhas a..b (sem acordes), uma linha por linha cantada. */
function mainLyricOf(lines: string[], start: number, end: number): string {
  const out: string[] = [];
  for (let i = start; i <= end && i < lines.length; i++) {
    const t = plainLineText(lines[i]);
    if (t) out.push(t);
  }
  return out.join('\n');
}

export function VoiceForm({
  chordTools,
  ctx,
  form,
  lines,
  chordId,
  anchor,
  onClose,
  onSaved
}: {
  chordTools: ChordTools;
  ctx: AnnotationContext;
  form: VoiceFormState;
  lines: string[];
  chordId: string;
  anchor?: ResolvedAnchor;
  onClose: () => void;
  onSaved: (saved: ChordAnnotation, isNew: boolean) => void;
}) {
  useBackButton(true, onClose);

  const editing = form.mode === 'edit' ? form.annotation : null;
  const writableMissions = ctx.missions.filter(m => m.canWrite);
  const initial = editing ? readVoicePayload(editing.payload) : { voice: null, text: '' };

  const start = form.mode === 'new' ? form.start : anchor?.start ?? form.annotation.line_start;
  const end = form.mode === 'new' ? form.end : anchor?.end ?? form.annotation.line_end;
  const lost = !!editing && anchor?.status === 'lost';
  // Se o trecho sumiu da cifra, compara com o texto que foi guardado.
  const sel = form.mode === 'new' ? form.sel : readSel(editing?.payload);
  const mainLyric = sel ? sel.replace(/ \/ /g, '\n') : lost ? (editing?.excerpt || '').replace(/ \/ /g, '\n') : mainLyricOf(lines, start, end);
  const excerpt = editing ? editing.excerpt : buildExcerpt(lines, start, end);
  const shown = sel || excerpt;

  const [voice, setVoice] = useState<VoiceId | null>(initial.voice);
  const [diffOn, setDiffOn] = useState(!!initial.text);
  const [text, setText] = useState(() => toScreenText(initial.text || '', chordTools));
  const [scope, setScope] = useState<AnnotationScope>(editing?.scope || 'user');
  const [missionId, setMissionId] = useState<string>(editing?.mission_id || writableMissions[0]?.id || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const missionChoiceOk = scope === 'user' || (!!missionId && writableMissions.some(m => m.id === missionId));
  const canSave = !!voice && missionChoiceOk && !saving;

  const toggleDiff = () => {
    setDiffOn(on => {
      // Ao ligar, já traz a letra principal para a pessoa só ajustar o que muda.
      if (!on && !text.trim()) setText(mainLyric.slice(0, VOICE_TEXT_MAX));
      return !on;
    });
  };

  const save = async () => {
    if (!canSave || !voice) return;
    setSaving(true);
    setError('');
    try {
      const mission_id = scope === 'user' ? null : missionId;
      const base = buildVoicePayload(voice, diffOn ? toStoredText(text, initial.text || '', chordTools) : '', mainLyric);
      const prev = (editing?.payload || {}) as Record<string, unknown>;
      const marks: Record<string, unknown> =
        form.mode === 'new' ? { spans: form.spans, sel: form.sel } : { ...(prev.spans ? { spans: prev.spans } : {}), ...(prev.sel ? { sel: prev.sel } : {}) };
      const payload = { ...base, ...marks };
      if (editing) {
        const saved = await updateAnnotation(editing.id, { payload, scope, mission_id });
        onSaved(saved, false);
      } else {
        const saved = await createAnnotation(ctx.userId, {
          kind: 'voice',
          chord_id: chordId,
          scope,
          mission_id,
          title: '',
          body: '',
          payload,
          line_start: start,
          line_end: end,
          excerpt
        });
        onSaved(saved, true);
      }
    } catch (e: any) {
      const msg = String(e?.message || '');
      setError(
        /row-level security|permission/i.test(msg)
          ? 'Sem permissão para salvar nesse escopo.'
          : /does not exist|schema cache/i.test(msg)
            ? 'A tabela de anotações ainda não existe no banco (rodar a migração T5A).'
            : 'Não foi possível salvar. Verifique a conexão e tente de novo.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={editing ? 'Editar divisão de voz' : 'Nova divisão de voz'}
      footer={<ModalActions onCancel={onClose} onConfirm={save} confirmLabel="Salvar" disabled={!canSave} loading={saving} />}
    >
        {shown ? (
          <p className="mt-3 text-xs italic text-slate-500 border-l-2 border-brand-orange pl-2 line-clamp-4">{shown}</p>
        ) : (
          <p className="mt-3 text-xs text-slate-400">Trecho sem letra (apenas acordes).</p>
        )}

        <label className="block mt-4 text-xs font-black uppercase tracking-wide text-slate-400">Quem canta</label>
        <div className="mt-1 grid grid-cols-3 gap-2">
          {VOICES.map(v => {
            const on = voice === v.id;
            return (
              <button
                key={v.id}
                onClick={() => setVoice(v.id)}
                aria-pressed={on}
                className="py-2.5 rounded-xl border-2 text-xs font-black transition-colors"
                style={
                  on
                    ? { background: v.color, borderColor: v.color, color: v.id === 'contralto' ? '#422006' : '#fff' }
                    : { background: '#fff', borderColor: v.color, color: v.ink }
                }
              >
                {v.label}
              </button>
            );
          })}
        </div>

        <button
          onClick={toggleDiff}
          aria-pressed={diffOn}
          className={`mt-4 w-full flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left text-sm font-bold ${
            diffOn ? 'border-brand-orange bg-orange-50 text-brand-orange' : 'border-slate-200 text-slate-600'
          }`}
        >
          <span>Esta voz canta uma letra diferente</span>
          <span className={`text-[10px] font-black uppercase ${diffOn ? '' : 'text-slate-400'}`}>{diffOn ? 'Sim' : 'Não'}</span>
        </button>

        {diffOn && (
          <>
            <textarea
              value={text}
              onChange={e => setText(e.target.value)}
              maxLength={VOICE_TEXT_MAX}
              rows={4}
              placeholder="Letra que esta voz canta neste trecho"
              className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-brand-orange resize-none"
            />
            <p className="mt-1 text-xs text-slate-400">
              Se a letra ficar igual à principal, ela não é repetida na cifra: aparece só o marca-texto.
            </p>
          </>
        )}

        <ScopePicker ctx={ctx} scope={scope} onScope={setScope} missionId={missionId} onMission={setMissionId} />

        {error && <p className="mt-3 text-xs text-red-700 bg-red-50 rounded-xl px-3 py-2">{error}</p>}
    </Modal>
  );
}
