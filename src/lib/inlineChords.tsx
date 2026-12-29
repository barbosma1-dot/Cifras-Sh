import type { ReactNode } from 'react';

/**
 * Acordes entre colchetes dentro de texto livre (comentários e divisão de voz).
 * Ex.: "Entrada em [G], segurar no [D/F#]".
 *
 * O texto é salvo no banco sempre no tom ORIGINAL da cifra; na tela ele é
 * transposto junto com os acordes. Colchetes que não são acorde ([Refrão],
 * [Fim], [2x]…) ficam exatamente como foram escritos.
 */
export interface ChordTools {
  /** Semitons aplicados na tela (0 = tom original). */
  shift: number;
  /** Tom original -> como deve aparecer na tela. */
  show: (chord: string) => string;
  /** Tom da tela -> tom original (usado ao salvar). */
  toOriginal: (chord: string) => string;
}

const ROOT = '(?:Dó|Ré|Mi|Fá|Sol|Lá|Si|[A-G])[#b]?';
const QUALITY = '(?:maj|min|dim|aug|sus|add|m|M|°|º|ø|\\+|-|[#b]?\\d+|\\((?:[#b+\\-]?\\d+M?[,/]?)+\\))*';
const CHORD = `${ROOT}${QUALITY}(?:\\/(?:${ROOT}|[#b+\\-]?\\d+M?))?`;
const CHORD_ONLY = new RegExp(`^${CHORD}$`);
const BRACKET = /\[([^\[\]\n]+)\]/g;
// Separadores aceitos dentro do mesmo par de colchetes: [G D Em] ou [G - D | C]
const SEPARATOR = /(\s+-\s+|\s*[|,]\s*|\s+)/;

const LATIN_TO_ENGLISH: Record<string, string> = {
  'Dó': 'C', 'Ré': 'D', Mi: 'E', 'Fá': 'F', Sol: 'G', 'Lá': 'A', Si: 'B'
};

/** Converte o conteúdo de um colchete; null = não é acorde. */
function mapInner(inner: string, fn: (chord: string) => string): string | null {
  const parts = inner.trim().split(SEPARATOR);
  let found = false;
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    // posições ímpares são os separadores
    if (i % 2 === 1 || part === '' || part === '%') {
      out.push(part);
      continue;
    }
    if (!CHORD_ONLY.test(part)) return null;
    found = true;
    out.push(fn(part.replace(/Dó|Ré|Mi|Fá|Sol|Lá|Si/g, m => LATIN_TO_ENGLISH[m])));
  }
  return found ? out.join('') : null;
}

/** Troca os acordes mantendo os colchetes (para o formulário de edição). */
export function mapInlineChords(text: string, fn: (chord: string) => string): string {
  return text.replace(BRACKET, (all, inner) => {
    const mapped = mapInner(inner, fn);
    return mapped === null ? all : `[${mapped}]`;
  });
}

/** Texto como deve ser exibido: acordes transpostos, sem colchetes e em destaque. */
export function renderInlineChords(text: string, tools: ChordTools, className = 'text-brand-orange font-bold'): ReactNode {
  return text.split(BRACKET).map((piece, i) => {
    // posições ímpares = o que estava entre colchetes
    if (i % 2 === 0) return piece;
    const mapped = mapInner(piece, tools.show);
    return mapped === null ? (
      `[${piece}]`
    ) : (
      <span key={i} className={className}>
        {mapped}
      </span>
    );
  });
}

/** Valor inicial do campo de edição: o texto no tom que está na tela. */
export function toScreenText(stored: string, tools: ChordTools): string {
  return tools.shift === 0 ? stored : mapInlineChords(stored, tools.show);
}

/** Valor a salvar. Se o campo não mudou, devolve o original sem reconverter. */
export function toStoredText(typed: string, stored: string, tools: ChordTools): string {
  if (typed === toScreenText(stored, tools)) return stored;
  return tools.shift === 0 ? typed : mapInlineChords(typed, tools.toOriginal);
}
