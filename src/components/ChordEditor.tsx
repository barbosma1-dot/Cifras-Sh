import React, { useState, useEffect, useRef } from 'react';
import { X, Globe, Youtube, Music, Music2, Save, Loader2, FileText, Sparkles, Plus, Search } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { Chord } from '../types';
import { searchYoutubeForSong } from '../lib/youtubeSearch';
import { fetchSpotifyCover, getCachedSpotifyCover, normalizeSpotifyUrl, type SpotifyCover } from '../lib/spotifyCover';
import { compressAudioFile } from '../lib/audioCompress';
import * as tus from 'tus-js-client';
import { supabaseUrl } from '../lib/supabase';
import { useBackButton } from '../hooks/useBackButton';
import PDFImporter from './PDFImporter';
import { removeStorageFilesByUrl } from '../lib/storageCleanup';
import { wrapWithSection, type SectionKind } from '../lib/sectionMarkers';

// Upload resumível (protocolo TUS) para o Storage do Supabase.
//
// Por que trocar o `supabase.storage.upload()` padrão: ele manda o arquivo
// inteiro em UMA requisição só. Numa rede móvel instável, se a conexão
// oscilar no meio do envio de um arquivo de alguns MB (áudio, .doc), a
// requisição inteira falha e tem que recomeçar do zero — o que bate direto
// com o padrão observado (funciona às vezes, falha com "Failed to fetch" em
// outras, em arquivos de tipos bem diferentes como .mp3 e .doc, o que afasta
// a hipótese de ser um tipo de arquivo específico sendo rejeitado).
//
// TUS quebra o arquivo em pedaços de 6MB (tamanho exigido pelo Supabase) e
// consegue RETOMAR de onde parou se a conexão cair no meio de um pedaço, em
// vez de perder o progresso inteiro — é a recomendação oficial do Supabase
// pra upload confiável em conexões ruins.
async function uploadFileResumable(
  bucket: string,
  filePath: string,
  file: File,
  onProgress?: (pct: number) => void
): Promise<void> {
  const { data: { session } } = await supabase.auth.getSession();
  const accessToken = session?.access_token;
  if (!supabaseUrl || !accessToken) {
    throw new Error('Sessão inválida ou Supabase não configurado — não foi possível iniciar o upload resumível.');
  }

  return new Promise((resolve, reject) => {
    const upload = new tus.Upload(file, {
      endpoint: `${supabaseUrl}/storage/v1/upload/resumable`,
      // Reforça a resiliência: o próprio TUS já retenta pedaços que falharem,
      // com espera crescente, antes de desistir de vez.
      retryDelays: [0, 1000, 3000, 5000, 10000],
      headers: {
        authorization: `Bearer ${accessToken}`,
        'x-upsert': 'false',
      },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      metadata: {
        bucketName: bucket,
        objectName: filePath,
        contentType: file.type || 'application/octet-stream',
        cacheControl: '3600',
      },
      chunkSize: 6 * 1024 * 1024, // Obrigatório ser exatamente 6MB para o endpoint resumível do Supabase.
      onError: (error) => reject(error),
      onProgress: (bytesUploaded, bytesTotal) => {
        if (onProgress && bytesTotal > 0) onProgress(Math.round((bytesUploaded / bytesTotal) * 100));
      },
      onSuccess: () => resolve(),
    });

    upload.findPreviousUploads()
      .then((previousUploads) => {
        if (previousUploads.length > 0) {
          upload.resumeFromPreviousUpload(previousUploads[0]);
        }
        upload.start();
      })
      .catch(() => upload.start()); // se a checagem de uploads anteriores falhar, tenta do zero mesmo assim
  });
}

// Upload de áudio via GitHub (Cloudflare Pages Function /api/upload-audio),
// substituindo o Supabase Storage para esse tipo de anexo — ver
// functions/api/upload-audio.ts. O arquivo (já comprimido no navegador por
// compressAudioFile) é convertido pra base64 e mandado como JSON; a Function
// commita no repositório GitHub e devolve a URL pública do jsDelivr.
async function uploadAudioToGithub(file: File): Promise<string> {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);

  // Conversão pra base64 em blocos, em vez de String.fromCharCode(...bytes)
  // de uma vez só — pra um áudio de vários MB, espalhar todos os bytes como
  // argumentos de uma chamada de função pode estourar o limite de argumentos
  // do motor JS ("Maximum call stack size exceeded").
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const contentBase64 = btoa(binary);

  const response = await fetch('/api/upload-audio', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: file.name, contentBase64 }),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(
      `GITHUB_AUDIO_UPLOAD::${errorData.error || errorData.details || 'Falha ao enviar áudio pro GitHub'}`
    );
  }

  const data = await response.json();
  return data.url as string;
}

interface ChordEditorProps {
  chord: Chord | null;
  onClose: () => void;
  bookId?: string | null;
  profile: any;
}

export default function ChordEditor({ chord, onClose, bookId, profile }: ChordEditorProps) {
  useBackButton(true, onClose);
  const [loading, setLoading] = useState(false);
  const [scraping, setScraping] = useState(false);
  const [searchingYoutube, setSearchingYoutube] = useState(false);
  const [convertingAI, setConvertingAI] = useState(false); // usado também pelo botão único "FORMATAR COM IA"
  const [showPDFImporter, setShowPDFImporter] = useState(false);
  const [categories, setCategories] = useState<string[]>(['Missa', 'Laudes', 'Oração', 'Outros']);
  const [showNewCategoryInput, setShowNewCategoryInput] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [categorySearch, setCategorySearch] = useState('');
  
  
  const [form, setForm] = useState({
    title: chord?.title || '',
    artist: chord?.artist || '',
    categories: chord?.category ? chord.category.split(',').map(c => c.trim()) : ['Missa'],
    content: chord?.content || '',
    original_key: chord?.originalKey || chord?.original_key || 'C',
    bpm: chord?.bpm ? String(chord.bpm) : '',
    time_signature: chord?.time_signature || '4/4',
    youtube_url: chord?.youtubeUrl || chord?.youtube_url || '',
    spotify_url: chord?.spotify_url || '',
    audio_url: chord?.audio_url || '',
    attachment_url: chord?.attachment_url || '',
  });

  // Prévia da capa do Spotify ao colar/editar o link (com pequena espera para
  // não buscar a cada tecla). Falha silenciosa: sem capa, o campo segue normal.
  const [spotifyPreview, setSpotifyPreview] = useState<SpotifyCover | null>(null);
  useEffect(() => {
    const url = form.spotify_url;
    if (!normalizeSpotifyUrl(url)) {
      setSpotifyPreview(null);
      return;
    }
    setSpotifyPreview(getCachedSpotifyCover(url));
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchSpotifyCover(url).then(cover => {
        if (!cancelled) setSpotifyPreview(cover);
      });
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [form.spotify_url]);

  const [attachments, setAttachments] = useState<{ id?: string; name: string; url: string; type: 'audio' | 'text' | 'score'; isNew?: boolean; file?: File }[]>(() => {
    if (chord && Array.isArray(chord.attachments)) {
      return chord.attachments;
    }
    const initial: { name: string; url: string; type: 'audio' | 'text' | 'score' }[] = [];
    if (chord?.audio_url) {
      let name = 'Áudio Anterior';
      try {
        const decoded = decodeURIComponent(chord.audio_url);
        const parts = decoded.split('/');
        const lastPart = parts[parts.length - 1];
        name = lastPart.includes('_') ? lastPart.split('_').slice(1).join('_') : lastPart;
      } catch (e) {}
      initial.push({ name, url: chord.audio_url, type: 'audio' });
    }
    if (chord?.attachment_url) {
      let name = 'Anexo Anterior';
      try {
        const decoded = decodeURIComponent(chord.attachment_url);
        const parts = decoded.split('/');
        const lastPart = parts[parts.length - 1];
        name = lastPart.includes('_') ? lastPart.split('_').slice(1).join('_') : lastPart;
      } catch (e) {}
      initial.push({ name, url: chord.attachment_url, type: 'text' });
    }
    return initial;
  });

  const [uploadProgress, setUploadProgress] = useState<{ [key: string]: number }>({});
  // Marca quais anexos (por nome de arquivo local) estão sendo comprimidos
  // no navegador antes do upload — só usado pra mostrar "Comprimindo..." no
  // lugar do player, evita mandar pro Storage o arquivo bruto sem necessidade.
  const [compressingNames, setCompressingNames] = useState<Set<string>>(new Set());

  const handleAddAttachment = async (type: 'audio' | 'text', file: File) => {
    const nameWithoutExt = file.name.substring(0, file.name.lastIndexOf('.')) || file.name;
    let finalFile = file;

    if (type === 'audio') {
      setCompressingNames(prev => new Set(prev).add(file.name));
      try {
        // Modo mais econômico: mono, 22050Hz, Opus a 24kbps (ver
        // src/lib/audioCompress.ts) — cai pro arquivo original sem erro se o
        // navegador não suportar ou se o resultado comprimido não ficar
        // menor que o original.
        finalFile = await compressAudioFile(file);
      } finally {
        setCompressingNames(prev => { const next = new Set(prev); next.delete(file.name); return next; });
      }
    }

    setAttachments(prev => [
      ...prev,
      {
        name: nameWithoutExt,
        url: '',
        type,
        isNew: true,
        file: finalFile
      }
    ]);
  };

  // Guarda as URLs dos anexos que JÁ existiam no Storage (isNew !== true) e
  // foram removidos nesta sessão de edição — para apagar o arquivo do
  // Storage só depois que o salvamento no banco tiver sucesso (ver
  // handleSubmit). Um ref porque isso não precisa re-renderizar nada.
  const removedAttachmentUrlsRef = useRef<string[]>([]);

  // Refs pros inputs de arquivo escondidos — o botão dispara o seletor
  // programaticamente (input.click()) em vez de depender só da ativação
  // implícita do <label>. Em alguns WebViews Android, um <label> dentro de
  // contêineres com backdrop-blur/transform (como este modal) não repassa o
  // toque corretamente pro <input type="file"> associado, e nada acontece ao
  // tocar — sem erro nenhum, só silêncio. Chamar .click() direto contorna isso.
  const audioInputRef = useRef<HTMLInputElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLTextAreaElement>(null);

  // Envolve as linhas selecionadas (ou a linha do cursor) com "Rótulo:" ... "Fim".
  const insertSection = (kind: SectionKind) => {
    const el = contentRef.current;
    const start = el ? el.selectionStart : form.content.length;
    const end = el ? el.selectionEnd : form.content.length;
    const r = wrapWithSection(form.content, start, end, kind);
    setForm(prev => ({ ...prev, content: r.text }));
    requestAnimationFrame(() => {
      const t = contentRef.current;
      if (!t) return;
      t.focus();
      t.setSelectionRange(r.selStart, r.selEnd);
    });
  };

  // Atalhos: Ctrl/Cmd + Alt + R (Refrão), P (Pré-refrão), B (Ponte).
  const handleContentKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(e.ctrlKey || e.metaKey) || !e.altKey) return;
    const kind: SectionKind | null =
      e.code === 'KeyR' ? 'chorus' : e.code === 'KeyP' ? 'prechorus' : e.code === 'KeyB' ? 'bridge' : null;
    if (!kind) return;
    e.preventDefault();
    insertSection(kind);
  };

  // Chave que muda a cada uso — força o React a desmontar e criar um <input>
  // NOVO a cada seleção, em vez de reaproveitar o mesmo elemento DOM. Em
  // alguns Android, reciclar o mesmo <input type="file"> trava depois do
  // primeiro uso: o seletor até abre, mas o evento de seleção do arquivo
  // nunca dispara de novo. Recriar o elemento contorna esse problema.
  const [audioInputKey, setAudioInputKey] = useState(0);
  const [textInputKey, setTextInputKey] = useState(0);

  const handleRemoveAttachment = (index: number) => {
    setAttachments(prev => {
      const att = prev[index];
      if (att && !att.isNew && att.url) {
        removedAttachmentUrlsRef.current.push(att.url);
      }
      return prev.filter((_, idx) => idx !== index);
    });
  };

  const handleRenameAttachment = (index: number, newName: string) => {
    setAttachments(prev => prev.map((item, idx) => idx === index ? { ...item, name: newName } : item));
  };

  const [notification, setNotification] = useState<{ message: string, type: 'success' | 'error' } | null>(null);

  useEffect(() => {
    if (notification) {
      const timer = setTimeout(() => setNotification(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [notification]);

  useEffect(() => {
    fetchCategories();
  }, []);

  const fetchCategories = async () => {
    try {
      const { data } = await supabase
        .from('chords')
        .select('category');
      
      if (data) {
        const allCats = data.flatMap((item: any) => 
          item.category ? item.category.split(',').map((c: string) => c.trim()) : []
        );
        const unique = Array.from(new Set(allCats)).filter((c): c is string => typeof c === 'string' && c.length > 0);
        const base = ['Missa', 'Laudes', 'Oração', 'Outros'];
        const combined = Array.from(new Set([...base, ...unique])).filter(Boolean);
        setCategories(combined);
      }
    } catch (err) {
      console.error('Error fetching categories:', err);
    }
  };

  // Botão único "FORMATAR COM IA": extrai título/artista/tom (quando
  // identificáveis no texto colado) E converte para ChordPro numa ÚNICA
  // chamada, no mesmo padrão (modelo, prompt, endpoint) do importador de
  // PDF — antes eram duas chamadas separadas (EXTRAIR INFO + CHORDPRO) no
  // endpoint /api/ai-proxy com um modelo mais lento, o que deixava o fluxo
  // perceptivelmente mais devagar e com um resultado de formatação diferente
  // do obtido ao importar um PDF.
  const formatWithAI = async () => {
    if (!form.content.trim()) {
      setNotification({ message: 'Cole o conteúdo da cifra primeiro.', type: 'error' });
      return;
    }

    setConvertingAI(true);

    try {
      const prompt = `Você é um Analista de Cifras Litúrgicas sênior especializado em transcrição musical de ALTA FIDELIDADE para o formato ChordPro (.chopro).
Sua missão é (1) identificar título, artista e tom da música, se estiverem escritos no texto, e (2) converter a cifra abaixo com PRECISÃO CIRÚRGICA, garantindo que o alinhamento dos acordes com as sílabas seja PERFEITO.

### REGRAS DE OURO (CRÍTICO):
1. ALINHAMENTO CHORDPRO (CRÍTICO — ERRO MUITO COMUM): O texto de origem normalmente traz o acorde numa linha SEPARADA, ACIMA da linha de letra, alinhado pela posição horizontal (coluna) da sílaba onde ele cai — esse é só o jeito de ESCREVER, não o formato de saída. Você NUNCA deve reproduzir essas duas linhas separadamente no resultado. Sempre que uma linha de acordes estiver posicionada acima de uma linha de LETRA (texto cantável), você deve: (a) olhar a posição horizontal de cada acorde em relação às letras da linha de baixo, (b) FUNDIR as duas linhas em UMA ÚNICA linha de saída, inserindo cada acorde entre colchetes imediatamente antes do caractere/sílaba sobre a qual ele estava posicionado, e (c) descartar a linha de acordes separada — ela não deve sobrar no resultado. Isso vale mesmo que o espaçamento pareça "impreciso"; use o seu melhor julgamento de qual sílaba cada acorde acompanha.
   Exemplo de ENTRADA (duas linhas, como normalmente é colado):
     G          D/F#
     O Senhor é o meu pastor
   Exemplo de SAÍDA CORRETA (uma linha só, ChordPro):
     [G]O Senhor é o [D/F#]meu pastor
   Exemplo de SAÍDA ERRADA (proibido — são duas linhas, uma delas só com acordes soltos):
     [G]          [D/F#]
     O Senhor é o meu pastor
2. LINHAS INSTRUMENTAIS (Intro/Solo/Ponte sem letra nenhuma): a regra 1 NÃO se aplica aqui — quando a linha de acordes NÃO tem nenhuma letra cantável embaixo (só uma sequência de acordes, como um trecho de intro/solo), mantenha-a como uma linha própria, só com os acordes, preservando o espaçamento visual para representar o tempo rítmico. Use espaços múltiplos entre acordes.
   REGRA DE COLCHETE (CRÍTICO — ERRO COMUM): TODO elemento da linha vai dentro do seu PRÓPRIO colchete, incluindo as barras de compasso "|" e o símbolo de repetição "%" — não deixe "|" nem "%" soltos fora de colchete. Acordes ligados por hífen na mesma progressão rítmica (ex.: "D/F# - G - A") ficam AGRUPADOS dentro do MESMO colchete, sem o hífen sobrando fora.
   Exemplo de ENTRADA:
     Intro: G  D/F#  Em  C
   Exemplo de SAÍDA CORRETA:
     Intro: [G]        [D/F#]        [Em]        [C]
   Exemplo de ENTRADA (com barras de compasso):
     D | % | D/C | % | D/F# - G - A | G/B | A |
   Exemplo de SAÍDA CORRETA:
     [D] [|] [%] [|] [D/C] [|] [%] [|] [D/F#-G-A] [|] [G/B] [|] [A] [|]
   Exemplo de SAÍDA ERRADA (proibido — barras "|" fora de colchete):
     [D] | [%] | [D/C] | [%] | [D/F#] - [G] - [A] | [G/B] | [A] |
3. LIMPEZA: Remova linhas de tablaturas puras (que usam ---, |---, etc.), números de página e anotações manuais que não fazem parte da cifra.
4. ESTRUTURA: Marque o início do refrão com uma linha contendo apenas "Refrão:" e feche o bloco com uma linha contendo apenas "Fim" logo após a última linha do refrão. NÃO use {soc}/{eoc} nem tags como [REFRÃO] — o app só reconhece o padrão "Refrão:" / "Fim". Do mesmo modo, se a cifra tiver PRÉ-REFRÃO ou PONTE CANTADA (com letra), marque o início com uma linha contendo apenas "Pré-refrão:" ou "Ponte:" e feche com uma linha "Fim" logo após a última linha do bloco (o app os exibe em itálico). NÃO coloque acordes na mesma linha do rótulo desses blocos; uma ponte puramente instrumental continua como linha única, ex.: "Ponte: C G Am". Para outras seções, use rótulos simples em linha própria, como "Intro", "Estrofe", "Solo".
5. CIFRA SEM LETRA (GRADE DE ACORDES POR COMPASSO): Se a cifra inteira for apenas uma sequência de acordes por compasso, sem nenhuma letra (comum em cifras de banda/instrumental) — ex.: "D/F# | % | G | Gm |" ou "-a- F | C | Am | G |" — preserve fielmente cada linha de compasso tal como está, mas SEMPRE aplicando a REGRA DE COLCHETE da regra 2 acima. Preserve os rótulos de seção como estão (ex.: "-Intro-", "-a1-", "-chorus-", "-c bridge-", "-fim-").
6. TÍTULO/ARTISTA/TOM: Se houver um título, nome de artista/autor/ministério, ou indicação de tom (Ex: "Tom: G") escritos no início do texto colado, separados da letra, extraia-os para os campos correspondentes. Se não houver essa informação explícita no texto, devolva string vazia — NÃO invente nem deduza a partir da letra.

DIFERENCIAÇÃO DE LINHAS:
- LINHAS DE ACORDES: Compostas por letras A-G, números, #, b, e extensões (m, 7, sus4, add9).
- LINHAS DE LETRA: Contêm artigos, preposições e palavras comuns em português.

### FORMATO DE SAÍDA (Obrigatório):
Retorne APENAS um objeto JSON, sem blocos de código Markdown, seguindo este esquema:
{
  "title": "Título da música, se identificável no texto; senão string vazia",
  "artist": "Autor/artista/ministério, se identificável no texto; senão string vazia",
  "original_key": "Tom, se identificável no texto (Ex: G, Am, F#m); senão string vazia",
  "content": "A cifra completa convertida para ChordPro, seguindo as regras acima"
}

CIFRA PARA CONVERSÃO:
${form.content}`;

      const response = await fetch('/api/extract-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: form.content, prompt })
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.details || errorData.error || 'Erro na formatação por IA');
      }
      const data = await response.json();

      setForm(prev => ({
        ...prev,
        title: data.title || prev.title,
        artist: data.artist || prev.artist,
        original_key: data.original_key || prev.original_key,
        content: data.content || prev.content
      }));
      setNotification({ message: 'Cifra formatada com sucesso!', type: 'success' });

      const finalTitle = data.title || form.title;
      const finalArtist = data.artist || form.artist;
      if (finalTitle && finalArtist) {
        searchYoutube(finalTitle, finalArtist);
      }
    } catch (error) {
      console.error('AI Formatting failed:', error);
      setForm(prev => ({ ...prev, content: convertToChordPro(prev.content) }));
      setNotification({ message: 'Não foi possível formatar com IA — aplicado o formatador local.', type: 'error' });
    } finally {
      setConvertingAI(false);
    }
  };

  const convertToChordPro = (text: string) => {
    const lines = text.split('\n');
    const result: string[] = [];
    
    for (let i = 0; i < lines.length; i++) {
      const currentLine = lines[i];
      
      // Função para verificar se uma linha é de acordes
      const isChordLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return false;
        
        const lowercase = trimmed.toLowerCase();

        // Rótulos de bloco (Refrão:/Pré-refrão:/Ponte: sozinhos na linha) nunca são
        // linha de acordes — senão o formatador local engoliria o marcador.
        if (/^(refr[aã]o|coro|chorus|pr[eé][-\s]?refr[aã]o|ponte)\s*:\s*$/i.test(lowercase)) return false;
        
        // Se começar com uma seção conhecida, é quase certamente uma linha instrumental/acordes
        const isKnownSection = /^(intro|solo|ponte|final|vocalize|inst|passagem|instrumental|dedilhado|ritmo):/i.test(lowercase);
        if (isKnownSection) return true;

        // Palavras comuns em português que indicam que a linha é LETRA
        const lyricWords = /\b(?:que|com|para|se|os|as|dos|das|um|uma|é|da|do|de|em|no|na|eu|você|meu|seu|esta|este|isso|aquilo|quem|quando|onde|como|por|mas|nem|ou|então|pois|sim|não|mais|muito|tudo|nada|fazer|ter|ser|vir|ir|estar|vou|vai|vão|nos|nós|vos|vós|eles|elas|me|te|se|lhe|nos|vos|lhes|meu|minha|teu|tua|seu|sua|nosso|vossa|este|esta|isso|esse|essa|isso|aquele|aquela|aquilo)\b/i;
        
        if (lyricWords.test(lowercase)) {
          // Exceção: Se a linha começar com Intro/Solo mas tiver uma palavra de letra (raro, mas possível), priorizamos instrumental se houver muitos acordes
          if (isKnownSection) {
            const tokens = trimmed.split(/\s+/);
            const chordRegex = /^[A-G](?:[m#b7M9]|sus|add|dim|aug|maj|alt|\d|\/|[A-G][#b]?|\+|\(|\)|\-)*$/i;
            const chords = tokens.filter(t => chordRegex.test(t));
            if (chords.length >= 2) return true;
          }
          return false;
        }

        const tokens = trimmed.split(/\s+/);
        // Filtramos tokens que são seções ou braquetes explicativos
        const contentTokens = tokens.filter(t => !/^(Intro|Solo|Ponte|Final|Vocalize|Inst|Passagem|Instrumental|Refrão|Coro):?$/i.test(t));
        
        if (contentTokens.length === 0) return false; // Linha vazia ou só tag de seção não-instrumental

        let chordCount = 0;
        let otherCount = 0;

        contentTokens.forEach(token => {
          const chordRegex = /^[A-G](?:[m#b7M9]|sus|add|dim|aug|maj|alt|\d|\/|[A-G][#b]?|\+|\(|\)|\-)*$/i;
          const isChord = chordRegex.test(token);
          const isSpecial = /^\(.*\)$/.test(token) || token === '|' || token === '||' || /^[0-9]+x$/i.test(token) || /^[\|\-d]+$/.test(token);
          
          if (isChord) chordCount++;
          else if (isSpecial) chordCount++; 
          else otherCount++;
        });

        return chordCount > otherCount || (chordCount > 0 && otherCount === 0);
      };

      const nextLine = lines[i + 1] || '';

      if (isChordLine(currentLine)) {
        // Se a próxima linha NÃO é de acordes e NÃO está vazia, mesclamos
        if (nextLine && !isChordLine(nextLine) && nextLine.trim()) {
          const chords: { chord: string, pos: number }[] = [];
          const regex = /[A-G](?:[m#b7M9]|sus|add|dim|aug|maj|alt|\d|\/|[A-G][#b]?|\+|\(|\)|\-)*/g;
          let match;

          while ((match = regex.exec(currentLine)) !== null) {
            const val = match[0].trim();
            if (val && /[A-G]/.test(val)) {
              chords.push({ chord: val, pos: match.index });
            }
          }

          const sortedChords = [...chords].sort((a, b) => b.pos - a.pos);
          let mergedLine = nextLine;
          
          for (const c of sortedChords) {
            if (c.pos > mergedLine.length) {
              const padding = ' '.repeat(c.pos - mergedLine.length);
              mergedLine = mergedLine + padding + `[${c.chord}]`;
            } else {
              const prefix = mergedLine.substring(0, c.pos);
              const suffix = mergedLine.substring(c.pos);
              mergedLine = prefix + `[${c.chord}]` + suffix;
            }
          }
          
          result.push(mergedLine);
          i++; 
        } else {
          // Instrumental (Intro, Solo, etc.) - Preserva e melhora espaçamento original
          const parts = currentLine.split(/(\s+)/);
          let converted = "";
          
          for (const part of parts) {
            const chordRegex = /^[A-G](?:[m#b7M9]|sus|add|dim|aug|maj|alt|\d|\/|[A-G][#b]?|\+|\(|\)|\-)*$/i;
            const isSection = /^(Intro|Solo|Ponte|Final|Vocalize|Inst|Passagem|Instrumental|Refrão|Coro):?$/i.test(part);
            const isSpecial = /^\(.*\)$/.test(part) || part === '|' || part === '||' || /^[0-9]+x$/i.test(part) || /^[\|\-d]+$/.test(part);
            
            if (part.trim() && !isSection && (chordRegex.test(part) || isSpecial)) {
              converted += `[${part}]`;
            } else if (!part.trim() && part.length > 0) {
              // Aumenta o espaçamento original para clareza, mantendo a proporção
              const originalLength = part.length;
              const newLength = Math.max(originalLength * 1.5, 8);
              converted += ' '.repeat(Math.floor(newLength));
            } else {
              converted += part;
            }
          }
          result.push(converted);
        }
      } else {
        result.push(currentLine);
      }
    }
    
    return result.join('\n');
  };

  const searchYoutube = async (title?: string, artist?: string) => {
    const rawTitle = title || form.title;
    if (!rawTitle) return;
    const a = artist || form.artist;

    setSearchingYoutube(true);
    try {
      // Nome do arquivo PDF de origem, se esta cifra veio de uma importação —
      // costuma trazer justamente o nome do hinário/coletânea/ministério
      // impresso no arquivo (ex.: "Cantai_a_Deus_2020_Shalom.pdf"), o critério
      // mais preciso disponível para desempatar entre várias versões da
      // mesma música de artistas/igrejas diferentes. Passado como
      // "pdfFileName" para a mesma lógica de busca usada no PDFImporter.
      let pdfFileName: string | undefined;
      const batchId = (chord as any)?.import_batch_id;
      if (batchId) {
        try {
          const { data: batch } = await supabase
            .from('import_batches')
            .select('source_file_name')
            .eq('id', batchId)
            .maybeSingle();
          pdfFileName = batch?.source_file_name || undefined;
        } catch (batchErr) {
          console.error('Não foi possível buscar o nome do PDF de origem para refinar a busca:', batchErr);
        }
      }

      const videoUrl = await searchYoutubeForSong(rawTitle, a, form.categories.join(', '), pdfFileName);
      if (videoUrl) {
        setForm(prev => ({ ...prev, youtube_url: videoUrl }));
      }
    } catch (error) {
      console.error('Youtube search failed', error);
    } finally {
      setSearchingYoutube(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title || !form.artist || !form.content) {
      setNotification({ message: 'Por favor, preencha o título, artista e o conteúdo da cifra.', type: 'error' });
      return;
    }

    setLoading(true);

    // Guarda em qual bucket a falha aconteceu (se foi um upload de arquivo)
    // pra mensagem de erro apontar pro bucket certo, em vez de sempre dizer
    // "attachments" mesmo quando o problema foi no bucket "audio".
    let failedBucket: string | null = null;

    // Limites de tamanho (evita que o upload trave a meio caminho e gere "Failed to fetch")
    const MAX_AUDIO_MB = 20; // jsDelivr não serve arquivos acima de 20 MB
    const MAX_ATTACHMENT_MB = 10;

    try {
      // Validação prévia de tamanho, ANTES de tentar subir qualquer coisa
      for (const att of attachments) {
        if (att.isNew && att.file) {
          const sizeMB = att.file.size / (1024 * 1024);
          const limit = att.type === 'audio' ? MAX_AUDIO_MB : MAX_ATTACHMENT_MB;
          if (sizeMB > limit) {
            throw new Error(
              `O arquivo "${att.file.name}" tem ${sizeMB.toFixed(1)}MB, acima do limite de ${limit}MB. Comprima o arquivo ou envie um menor.`
            );
          }
        }
      }

      const finalAttachments: { name: string; url: string; type: 'audio' | 'text' | 'score' }[] = [];

      // Verificação rápida: o bucket "attachments" existe e responde? Isso isola se o problema
      // é o bucket (não existe / não é público) ou algo bloqueando a rede (firewall, ad-blocker, CORS).
      const needsAttachmentsBucket = attachments.some(a => a.isNew && a.file && a.type === 'text');
      if (needsAttachmentsBucket) {
        try {
          const { error: listError } = await supabase.storage.from('attachments').list('', { limit: 1 });
          if (listError) {
            throw new Error(`PRECHECK::Bucket "attachments": ${listError.message}`);
          }
        } catch (precheckErr: any) {
          if (precheckErr?.message?.startsWith('PRECHECK::')) throw precheckErr;
          console.error('Pré-checagem do bucket "attachments" falhou (rede):', precheckErr);
          throw new Error(
            'FAILED_TO_FETCH::A checagem inicial do bucket "attachments" já falhou por rede, antes mesmo do upload.'
          );
        }
      }

      for (const att of attachments) {
        if (att.isNew && att.file && att.type === 'audio') {
          // Áudio: sobe pro GitHub (via Cloudflare Pages Function), não mais
          // pro Supabase Storage — ver uploadAudioToGithub() acima e
          // functions/api/upload-audio.ts.
          const file = att.file;
          const MAX_ATTEMPTS = 2;
          let lastErr: any = null;
          let url: string | null = null;

          for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            try {
              url = await uploadAudioToGithub(file);
              lastErr = null;
              break;
            } catch (err: any) {
              lastErr = err;
              console.warn(`Upload de áudio "${file.name}" pro GitHub falhou (tentativa ${attempt}):`, err);
              if (attempt < MAX_ATTEMPTS) await new Promise(r => setTimeout(r, attempt * 800));
            }
          }

          if (lastErr || !url) {
            throw lastErr || new Error('GITHUB_AUDIO_UPLOAD::Falha desconhecida ao enviar áudio.');
          }

          finalAttachments.push({
            name: att.name,
            url,
            type: 'audio'
          });
        } else if (att.isNew && att.file) {
          const file = att.file;
          const bucket = 'attachments';
          const cleanName = file.name.replace(/[^a-zA-Z0-9.]/g, '_');
          const fileName = `${Math.random().toString(36).substring(2)}_${cleanName}`;
          const filePath = `${att.type}/${fileName}`;

          // Tenta até 2 vezes com o upload RESUMÍVEL (que já tem seu próprio
          // reforço interno de retentativa por pedaço — ver `uploadFileResumable`).
          // Se o TUS falhar de um jeito que nem chegue a começar (ex.: sessão
          // expirada), cai pro método padrão como último recurso.
          const MAX_ATTEMPTS = 2;
          let uploadError: any = null;
          let lastNetworkErr: any = null;

          for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            uploadError = null;
            lastNetworkErr = null;
            failedBucket = bucket;
            try {
              await uploadFileResumable(bucket, filePath, file);
            } catch (resumableErr: any) {
              console.warn(`Upload resumível de "${file.name}" falhou (tentativa ${attempt}), tentando método padrão como reforço...`, resumableErr);
              try {
                const result = await supabase.storage
                  .from(bucket)
                  .upload(filePath, file, {
                    cacheControl: '3600',
                    upsert: false,
                    contentType: file.type || 'application/octet-stream',
                  });
                uploadError = result.error;
              } catch (networkErr: any) {
                lastNetworkErr = networkErr;
              }
            }

            // Sucesso (sem erro de rede nem erro do Supabase) -> sai do loop de tentativas
            if (!lastNetworkErr && !uploadError) {
              failedBucket = null;
              break;
            }

            if (attempt < MAX_ATTEMPTS) {
              console.warn(`Tentativa ${attempt} de enviar "${file.name}" falhou, tentando de novo...`, lastNetworkErr || uploadError);
              await new Promise(r => setTimeout(r, attempt * 800));
            }
          }

          if (lastNetworkErr) {
            // fetch falhou antes mesmo de o Supabase responder (rede, CORS, projeto pausado, etc.)
            console.error(`Falha de rede definitiva ao enviar "${file.name}":`, lastNetworkErr);
            throw new Error(
              `FAILED_TO_FETCH::Falha de rede ao enviar "${file.name}" para o bucket "${bucket}" (após ${MAX_ATTEMPTS} tentativas).`
            );
          }

          if (uploadError) {
            throw new Error(`Erro ao enviar "${file.name}": ${uploadError.message || uploadError}`);
          }

          const { data: { publicUrl } } = supabase.storage
            .from(bucket)
            .getPublicUrl(filePath);

          finalAttachments.push({
            name: att.name,
            url: publicUrl,
            type: att.type
          });
        } else {
          finalAttachments.push({
            name: att.name,
            url: att.url,
            type: att.type
          });
        }
      }

      // Mapeia os campos legados para manter compatibilidade com outras partes do sistema
      const primaryAudioUrl = finalAttachments.find(a => a.type === 'audio')?.url || '';
      const primaryAttachmentUrl = finalAttachments.find(a => a.type === 'text')?.url || '';

      const userId = profile?.id || (profile as any)?.uid;
      const payload = {
        title: form.title,
        artist: form.artist,
        category: form.categories.join(', '),
        content: form.content,
        original_key: form.original_key,
        bpm: form.bpm ? parseInt(form.bpm, 10) : null,
        time_signature: form.time_signature,
        youtube_url: form.youtube_url,
        spotify_url: form.spotify_url,
        audio_url: primaryAudioUrl,
        attachment_url: primaryAttachmentUrl,
        attachments: finalAttachments,
        owner_id: userId,
        updated_at: new Date().toISOString(),
      };

      console.log('Salvando cifra...', payload);

      if (chord) {
        const { error } = await supabase
          .from('chords')
          .update(payload)
          .eq('id', chord.id);
        if (error) throw error;
      } else {
        const { data, error } = await supabase
          .from('chords')
          .insert([{ ...payload, created_at: new Date().toISOString() }])
          .select()
          .single();
        
        if (error) throw error;

        // Auto-associate with book if in book context
        if (bookId && data) {
          await supabase
            .from('chord_book_items')
            .insert([{ book_id: bookId, chord_id: data.id }]);
        }
      }

      // Só agora que a cifra foi salva com a nova lista de anexos é seguro
      // apagar do Storage os arquivos que o usuário removeu/substituiu no
      // editor — apagar ANTES e o salvamento falhar deixaria o anexo antigo
      // órfão de arquivo (URL ainda no banco, arquivo já apagado). Melhor
      // esforço: não bloqueia o fechamento da tela se a limpeza falhar.
      if (removedAttachmentUrlsRef.current.length > 0) {
        removeStorageFilesByUrl(removedAttachmentUrlsRef.current).catch(err =>
          console.error('Falha ao limpar anexos substituídos/removidos do Storage:', err)
        );
        removedAttachmentUrlsRef.current = [];
      }

      setNotification({ message: 'Cifra salva com sucesso!', type: 'success' });
      setTimeout(() => onClose(), 1000);
    } catch (error: any) {
      console.error('Erro ao salvar cifra:', error);
      let errorMsg = error.message || 'Verifique sua conexão';

      if (errorMsg.startsWith('GITHUB_AUDIO_UPLOAD::')) {
        errorMsg = `Falha ao enviar o áudio pro GitHub: ${errorMsg.replace('GITHUB_AUDIO_UPLOAD::', '')}. Verifique se GITHUB_AUDIO_TOKEN, GITHUB_AUDIO_OWNER e GITHUB_AUDIO_REPO estão configurados em Cloudflare Pages > Settings > Environment variables, e se o token ainda é válido.`;
      } else if (errorMsg.startsWith('FAILED_TO_FETCH::')) {
        errorMsg = 'Não foi possível conectar ao Supabase (Failed to fetch). Causas comuns: 1) o projeto Supabase está pausado por inatividade (acesse o painel e reative); 2) as variáveis VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY não estão configuradas no Cloudflare Pages; 3) o domínio do site não está liberado em CORS no Supabase; 4) sua internet caiu no meio do envio.';
      } else if (errorMsg.includes('Failed to fetch')) {
        // O PRECHECK (listar o bucket) já tinha passado — ou seja, o bucket
        // existe e é legível — mas o envio do ARQUIVO em si falhou como se
        // fosse rede. Isso já aconteceu tanto com anexo de texto/.doc quanto
        // com áudio .mp3 (um tipo de arquivo universalmente aceito), o que
        // afasta a hipótese de ser só uma restrição de MIME type de um
        // bucket específico — aponta mais para o envio do ARQUIVO em si
        // (o corpo da requisição, maior que uma simples listagem) esbarrando
        // em rede móvel instável, timeout, ou um proxy/firewall no meio do
        // caminho que corta requisições grandes.
        const bucketLabel = failedBucket ? `"${failedBucket}"` : 'de destino';
        errorMsg = `${errorMsg} — Isso aconteceu ao enviar o ARQUIVO em si pro bucket ${bucketLabel} (a checagem inicial do bucket já tinha passado, então o bucket existe e está acessível). Como já aconteceu tanto com .doc quanto com .mp3, é mais provável ser: 1) rede móvel instável durante o envio (tente em Wi-Fi); 2) o arquivo é grande demais pro tempo que a conexão aguenta sustentar o upload sem cair; 3) menos provável, mas verifique também em Storage → ${failedBucket ? `bucket "${failedBucket}"` : 'o bucket'} → Configuration se há um "File size limit" baixo demais configurado.`;
      } else if (errorMsg.startsWith('PRECHECK::')) {
        errorMsg = `Erro real encontrado: ${errorMsg.replace('PRECHECK::', '')}. O bucket "attachments" provavelmente não existe no seu projeto Supabase, ou não está com a política de leitura pública ativada. Vá em Storage no painel do Supabase e confira.`;
      } else if (errorMsg.includes('Bucket not found')) {
        errorMsg = 'Erro: Bucket de armazenamento não encontrado. Por favor, crie os buckets "audio" e "attachments" no painel Storage do seu Supabase e marque-os como "Public".';
      } else if (errorMsg.includes('column "attachment_url"')) {
        errorMsg = 'Erro: Banco de dados desatualizado. Por favor, execute o SQL no arquivo supabase_schema.sql no painel do seu Supabase para adicionar as novas colunas.';
      } else if (errorMsg.toLowerCase().includes('exceeded the maximum allowed size') || errorMsg.toLowerCase().includes('payload too large')) {
        errorMsg = 'Erro: o arquivo enviado é maior do que o limite permitido no seu bucket do Supabase Storage. Aumente o limite em Storage > Configurações ou envie um arquivo menor.';
      } else if (errorMsg.toLowerCase().includes('jwt') || errorMsg.toLowerCase().includes('invalid api key')) {
        errorMsg = 'Erro de autenticação com o Supabase. Verifique se a VITE_SUPABASE_ANON_KEY está correta e se sua sessão de login não expirou.';
      }

      setNotification({ message: errorMsg, type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white w-full max-w-4xl max-h-[90vh] rounded-3xl shadow-2xl flex flex-col overflow-hidden">
        <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-brand-blue text-white">
          <h2 className="text-xl font-bold">{chord ? 'Editar Cifra' : 'Adicionar Nova Cifra'}</h2>
          <button onClick={onClose} className="p-2 hover:bg-white/10 rounded-lg">
            <X className="w-6 h-6" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div className="flex gap-2">
                <div className="flex-1">
                  <label className="block text-sm font-bold text-slate-700 mb-1 flex items-center gap-2">
                    <FileText className="w-4 h-4 text-emerald-500" />
                    Importar de Arquivo
                  </label>
                  <div className="flex gap-2">
                    <button 
                      type="button"
                      onClick={() => setShowPDFImporter(true)}
                      className="w-full bg-emerald-500 text-white px-6 py-3 rounded-xl font-black hover:bg-emerald-600 transition-all flex items-center justify-center gap-3 shadow-lg shadow-emerald-500/20"
                    >
                      <FileText className="w-6 h-6" />
                      ESCANEAR PDF COM IA
                    </button>
                  </div>
                </div>
              </div>

              {showPDFImporter && (
                <PDFImporter 
                  onClose={() => setShowPDFImporter(false)}
                  onImportComplete={() => {
                    setShowPDFImporter(false);
                    onClose(); // Close the editor as PDFImporter already saved the data
                  }}
                  bookId={bookId}
                />
              )}

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">Título</label>
                <input
                  required
                  className="w-full px-4 py-2 border border-slate-200 rounded-xl"
                  value={form.title}
                  onChange={e => setForm({...form, title: e.target.value})}
                />
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">Artista</label>
                <input
                  required
                  className="w-full px-4 py-2 border border-slate-200 rounded-xl"
                  value={form.artist}
                  onChange={e => setForm({...form, artist: e.target.value})}
                />
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-2">Categorias</label>

                  {/* Barra de pesquisa de categorias */}
                  <div className="relative mb-3">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                    <input
                      type="text"
                      value={categorySearch}
                      onChange={e => setCategorySearch(e.target.value)}
                      placeholder="Pesquisar categoria..."
                      className="w-full pl-9 pr-9 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-brand-orange/40 focus:border-brand-orange"
                    />
                    {categorySearch && (
                      <button
                        type="button"
                        onClick={() => setCategorySearch('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-2 mb-3 max-h-48 overflow-y-auto pr-1">
                    {categories
                      .filter(cat =>
                        // Sempre mostra as categorias já selecionadas, mesmo que não batam com a busca
                        form.categories.includes(cat) ||
                        cat.toLowerCase().includes(categorySearch.trim().toLowerCase())
                      )
                      .map(cat => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            const newCategories = form.categories.includes(cat)
                              ? form.categories.filter(c => c !== cat)
                              : [...form.categories, cat];
                            setForm({...form, categories: newCategories});
                          }}
                          className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all ${
                            form.categories.includes(cat)
                              ? 'bg-brand-orange text-white shadow-md shadow-brand-orange/20'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    {categorySearch.trim() && !categories.some(cat => cat.toLowerCase().includes(categorySearch.trim().toLowerCase())) && (
                      <p className="text-xs text-slate-400 italic py-2">Nenhuma categoria encontrada.</p>
                    )}
                  </div>

                  {!showNewCategoryInput ? (
                    <button
                      type="button"
                      onClick={() => {
                        setNewCategory(categorySearch.trim());
                        setShowNewCategoryInput(true);
                      }}
                      className="text-xs font-bold text-brand-orange hover:underline flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" />
                      Adicionar Nova Categoria...
                    </button>
                  ) : (
                    <div className="flex gap-2">
                      <input
                        className="flex-1 px-4 py-2 border border-brand-orange rounded-xl text-sm focus:ring-brand-orange"
                        placeholder="Nova categoria..."
                        value={newCategory}
                        onChange={e => setNewCategory(e.target.value)}
                        autoFocus
                      />
                      <button 
                        type="button"
                        onClick={() => {
                          if (newCategory.trim()) {
                            const cat = newCategory.trim();
                            setCategories(prev => [...new Set([...prev, cat])]);
                            if (!form.categories.includes(cat)) {
                              setForm({...form, categories: [...form.categories, cat]});
                            }
                          }
                          setShowNewCategoryInput(false);
                          setNewCategory('');
                        }}
                        className="bg-brand-orange text-white p-2 rounded-xl"
                      >
                        <Plus className="w-5 h-5" />
                      </button>
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-700 mb-1">Tom Original</label>
                  <input
                    className="w-full px-4 py-2 border border-slate-200 rounded-xl font-mono"
                    value={form.original_key}
                    onChange={e => setForm({...form, original_key: e.target.value})}
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1 flex items-center gap-2">
                  <Youtube className="w-4 h-4 text-red-500" />
                  Link YouTube
                </label>
                <div className="flex gap-2">
                  <input
                    className="flex-1 px-4 py-2 border border-slate-200 rounded-xl"
                    value={form.youtube_url}
                    onChange={e => setForm({...form, youtube_url: e.target.value})}
                  />
                  <button
                    type="button"
                    onClick={() => searchYoutube()}
                    disabled={searchingYoutube}
                    className="bg-red-500 text-white px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-50 flex items-center gap-2"
                  >
                    {searchingYoutube ? <Loader2 className="w-4 h-4 animate-spin" /> : <Youtube className="w-4 h-4" />}
                    BUSCAR
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1 flex items-center gap-2">
                  <Music2 className="w-4 h-4 text-emerald-500" />
                  Link Spotify
                </label>
                <input
                  className="w-full px-4 py-2 border border-slate-200 rounded-xl"
                  placeholder="https://open.spotify.com/track/..."
                  value={form.spotify_url}
                  onChange={e => setForm({...form, spotify_url: e.target.value})}
                />
                {spotifyPreview && (
                  <div className="mt-2 flex items-center gap-3 p-2 bg-slate-50 rounded-xl border border-slate-100">
                    <img
                      src={spotifyPreview.thumbnailUrl}
                      alt={spotifyPreview.title ? `Capa: ${spotifyPreview.title}` : 'Capa da música no Spotify'}
                      className="w-12 h-12 rounded-lg object-cover shrink-0"
                      referrerPolicy="no-referrer"
                    />
                    <p className="text-xs font-bold text-slate-600 truncate">
                      {spotifyPreview.title || 'Faixa do Spotify'}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <div className="flex-1">
                  <label className="block text-sm font-bold text-slate-700 mb-1 flex items-center gap-2">
                    <Music className="w-4 h-4 text-brand-orange" />
                    BPM (Metrônomo)
                  </label>
                  <input
                    type="number"
                    min={20}
                    max={300}
                    placeholder="Ex: 96"
                    className="w-full px-4 py-2 border border-slate-200 rounded-xl font-mono"
                    value={form.bpm}
                    onChange={e => setForm({...form, bpm: e.target.value})}
                  />
                </div>
                <div className="flex-1">
                  <label className="block text-sm font-bold text-slate-700 mb-1">Compasso</label>
                  <select
                    className="w-full px-4 py-2 border border-slate-200 rounded-xl font-mono bg-white"
                    value={form.time_signature}
                    onChange={e => setForm({...form, time_signature: e.target.value})}
                  >
                    <option value="4/4">4/4</option>
                    <option value="2/2">2/2</option>
                    <option value="3/4">3/4</option>
                    <option value="6/8">6/8</option>
                  </select>
                </div>
              </div>

              <div className="space-y-4 pt-2 border-t border-slate-100">
                <p className="text-sm font-bold text-slate-800">Gerenciador de Mídias e Anexos (Múltiplos)</p>
                
                {/* Secao de Audios */}
                <div className="space-y-3">
                  <label className="block text-xs font-black text-emerald-600 uppercase tracking-wider flex items-center gap-2">
                    <Music className="w-4 h-4" />
                    Arquivos de Áudio ({attachments.filter(a => a.type === 'audio').length})
                  </label>
                  
                  {attachments.filter(a => a.type === 'audio').length > 0 && (
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {attachments.map((att, idx) => {
                        if (att.type !== 'audio') return null;
                        return (
                          <div key={idx} className="flex flex-col gap-2 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                            <div className="flex items-center gap-2">
                              <input 
                                type="text"
                                className="flex-1 bg-white border border-slate-200 px-3 py-1 rounded-lg text-sm font-medium focus:ring-1 focus:ring-emerald-500 outline-none"
                                value={att.name}
                                placeholder="Nome do áudio..."
                                onChange={(e) => handleRenameAttachment(idx, e.target.value)}
                              />
                              <button
                                type="button"
                                onClick={() => handleRemoveAttachment(idx)}
                                className="p-1.5 hover:bg-red-50 text-red-500 rounded-lg transition-colors"
                                title="Remover"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                            {att.url ? (
                              <audio src={att.url} controls className="w-full h-8 max-w-full" />
                            ) : (
                              <span className="text-[10px] text-emerald-600 font-bold italic pl-1 flex items-center gap-1">
                                <span>⭐ Novo áudio selecionado:</span>
                                <span className="font-mono truncate max-w-[200px]">{att.file?.name}</span>
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {compressingNames.size > 0 && (
                    <div className="flex items-center gap-2 text-[11px] font-bold text-emerald-600 italic pl-1">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Comprimindo áudio no navegador (modo econômico) antes de enviar...
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => audioInputRef.current?.click()}
                    className="w-full flex items-center justify-center gap-2 px-4 py-3 border-2 border-dashed border-emerald-300 bg-emerald-50/10 text-emerald-700 hover:bg-emerald-50/30 rounded-2xl cursor-pointer transition-all"
                  >
                    <Plus className="w-5 h-5 text-emerald-500 animate-pulse" />
                    <span className="text-xs font-bold uppercase tracking-wider">Subir Outro Áudio</span>
                  </button>
                  <input 
                    key={audioInputKey}
                    ref={audioInputRef}
                    type="file" 
                    className="hidden" 
                    accept="audio/*" 
                    multiple
                    onChange={e => {
                      if (e.target.files && e.target.files.length > 0) {
                        // Um de cada vez — comprimir vários áudios ao
                        // mesmo tempo sobrecarregava o navegador.
                        const files = Array.from(e.target.files) as File[];
                        (async () => {
                          for (const f of files) await handleAddAttachment('audio', f);
                        })();
                      }
                      // Recria o input do zero pra próxima vez (ver comentário na declaração da ref).
                      setAudioInputKey(k => k + 1);
                    }} 
                  />
                </div>

                {/* Secao de Textos/Anexos */}
                <div className="space-y-3 pt-2 border-t border-slate-100">
                  <label className="block text-xs font-black text-brand-blue uppercase tracking-wider flex items-center gap-2">
                    <FileText className="w-4 h-4" />
                    Arquivos de Letras, Partituras ou PDFs ({attachments.filter(a => a.type !== 'audio').length})
                  </label>
                  
                  {attachments.filter(a => a.type !== 'audio').length > 0 && (
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {attachments.map((att, idx) => {
                        if (att.type === 'audio') return null;
                        return (
                          <div key={idx} className="flex items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-xl justify-between">
                            <div className="flex-1 flex items-center gap-2 min-w-0">
                              <input 
                                type="text"
                                className="flex-1 bg-white border border-slate-200 px-3 py-1 rounded-lg text-sm font-medium focus:ring-1 focus:ring-brand-blue outline-none min-w-0"
                                value={att.name}
                                placeholder="Nome do anexo..."
                                onChange={(e) => handleRenameAttachment(idx, e.target.value)}
                              />
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {att.url ? (
                                <a 
                                  href={att.url} 
                                  target="_blank" 
                                  rel="noreferrer"
                                  className="p-1.5 hover:bg-brand-blue/10 text-brand-blue rounded-lg transition-colors"
                                  title="Ver Arquivo"
                                >
                                  <FileText className="w-4 h-4" />
                                </a>
                              ) : (
                                <span className="text-[10px] text-brand-blue font-bold italic truncate max-w-[120px]" title={att.file?.name}>
                                  Novo
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleRemoveAttachment(idx)}
                                className="p-1.5 hover:bg-red-50 text-red-500 rounded-lg transition-colors"
                                title="Remover"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => textInputRef.current?.click()}
                    className="w-full flex items-center justify-center gap-2 px-4 py-3 border-2 border-dashed border-brand-blue/30 bg-brand-blue/5 text-brand-blue hover:bg-brand-blue/10 rounded-2xl cursor-pointer transition-all"
                  >
                    <Plus className="w-5 h-5 text-brand-blue animate-pulse" />
                    <span className="text-xs font-bold uppercase tracking-wider">Subir Outro Anexo (PDF/TXT)</span>
                  </button>
                  <input 
                    key={textInputKey}
                    ref={textInputRef}
                    type="file" 
                    className="hidden" 
                    accept=".pdf,.doc,.docx,.txt,image/*" 
                    multiple
                    onChange={e => {
                      if (e.target.files && e.target.files.length > 0) {
                        Array.from(e.target.files).forEach((f: any) => handleAddAttachment('text', f as File));
                      }
                      setTextInputKey(k => k + 1);
                    }} 
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col h-full space-y-2">
              <div className="flex justify-between items-center gap-2 flex-wrap">
                <label className="block text-sm font-bold text-slate-700 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-brand-orange" />
                  Conteúdo (Letra e Cifras)
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={formatWithAI}
                    disabled={convertingAI || !form.content}
                    className="text-[10px] bg-brand-orange/10 px-3 py-1 rounded-lg text-brand-orange font-black hover:bg-brand-orange hover:text-white transition-all flex items-center gap-1 disabled:opacity-50"
                  >
                    {convertingAI ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                    FORMATAR COM IA
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider">Marcar trecho:</span>
                <button
                  type="button"
                  onClick={() => insertSection('chorus')}
                  title="Envolve as linhas selecionadas com Refrão: ... Fim (Ctrl+Alt+R)"
                  className="text-[11px] px-3 py-1 rounded-lg font-black border border-brand-orange/40 text-brand-orange bg-orange-50 hover:bg-brand-orange hover:text-white transition-all"
                >
                  Refrão
                </button>
                <button
                  type="button"
                  onClick={() => insertSection('prechorus')}
                  title="Envolve as linhas selecionadas com Pré-refrão: ... Fim, exibido em itálico (Ctrl+Alt+P)"
                  className="text-[11px] px-3 py-1 rounded-lg font-black italic border border-brand-blue/40 text-brand-blue bg-blue-50 hover:bg-brand-blue hover:text-white transition-all"
                >
                  Pré-refrão
                </button>
                <button
                  type="button"
                  onClick={() => insertSection('bridge')}
                  title="Envolve as linhas selecionadas com Ponte: ... Fim, exibido em itálico (Ctrl+Alt+B)"
                  className="text-[11px] px-3 py-1 rounded-lg font-black italic border border-slate-300 text-slate-600 bg-slate-50 hover:bg-slate-600 hover:text-white transition-all"
                >
                  Ponte
                </button>
              </div>
              <textarea
                ref={contentRef}
                onKeyDown={handleContentKeyDown}
                required
                className="w-full h-[700px] px-4 py-4 border border-slate-200 rounded-2xl font-mono text-base leading-relaxed resize-none focus:ring-2 focus:ring-brand-orange/20 outline-none overflow-y-auto shadow-inner bg-slate-50/5"
                placeholder="Cole aqui a cifra ou digite..."
                value={form.content}
                onChange={e => setForm({...form, content: e.target.value})}
              ></textarea>
              <div className="text-[10px] text-slate-400">
                Padrão: Coloque as cifras em uma linha própria acima da letra.
              </div>
            </div>
          </div>
        </form>

        <div className="p-6 border-t border-slate-100 flex justify-end gap-4 bg-slate-50">
          <button 
            type="button" 
            onClick={onClose}
            className="px-6 py-2 text-slate-500 font-bold hover:bg-slate-200 rounded-xl transition-colors"
          >
            CANCELAR
          </button>
          <button 
            onClick={handleSubmit}
            disabled={loading}
            className="px-8 py-2 bg-brand-orange text-white font-bold rounded-xl shadow-lg hover:bg-orange-600 transition-all flex items-center gap-2"
          >
            {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : (
              <>
                <Save className="w-5 h-5" />
                SALVAR CIFRA
              </>
            )}
          </button>
        </div>
      </div>

      {/* Notificações */}
      {notification && (
        <div className={`fixed bottom-8 left-1/2 -translate-x-1/2 z-[120] px-6 py-3 rounded-2xl shadow-xl border animate-in slide-in-from-bottom-4 flex items-center gap-2 font-bold text-sm ${
          notification.type === 'success' ? 'bg-emerald-500 text-white border-emerald-400' : 'bg-red-500 text-white border-red-400'
        }`}>
          {notification.message}
        </div>
      )}
    </div>
  );
}
