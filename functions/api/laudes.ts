import * as cheerio from "cheerio";

// Laudes (Liturgia das Horas) da Paulus.
//
// Por que existe: antes o app abria a página da Paulus dentro de um iframe.
// No celular isso falhava (o site, ou o próprio navegador, recusa exibir a
// página dentro de outro site) e a tela ficava parada, sem mensagem. Aqui a
// página é buscada NO SERVIDOR (como já é feito com a Liturgia Diária em
// liturgy.ts), reduzida a texto limpo e devolvida em JSON. O app guarda esse
// texto no aparelho para usar offline.
const SOURCE_URL = "https://www.paulus.com.br/portal/liturgia-diaria-das-horas/";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export const onRequestGet = async () => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    let response: Response;
    try {
      response = await fetch(SOURCE_URL, {
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Mobile Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "pt-BR,pt;q=0.9",
          Referer: "https://www.paulus.com.br/",
          "Cache-Control": "no-cache",
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      return json(
        { error: `O site da Paulus respondeu com erro (${response.status}). Tente de novo em alguns minutos.` },
        502
      );
    }

    const html = await response.text();
    const parsed = parseLaudesHtml(html);

    if (!parsed.text || parsed.text.length < 300) {
      return json(
        {
          error:
            'Não foi possível ler o texto das Laudes desta vez (o site pode ter mudado). Use "Abrir no site" para ver a página original.',
        },
        502
      );
    }

    return json({
      title: "Laudes (Liturgia das Horas)",
      dayLabel: parsed.dayLabel,
      text: parsed.text,
      source: SOURCE_URL,
      fetchedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    const timedOut = err?.name === "AbortError";
    return json(
      {
        error: timedOut
          ? "O site da Paulus demorou demais para responder. Tente de novo em alguns minutos."
          : `Falha ao buscar as Laudes (${err?.message || "erro desconhecido"}).`,
      },
      timedOut ? 504 : 500
    );
  }
};

// Linhas que marcam o fim do conteúdo útil (rodapé, loja, comentários...).
const END_MARKERS =
  /^(compartilhe|compartilhar|deixe (seu|um) coment|coment[aá]rios?|produtos? relacionados|adicionar ao carrinho|comprar|newsletter|cadastre|siga a paulus|fale conosco|todos os direitos)/i;

// Linhas soltas de navegação/ferramentas que não fazem parte da oração.
const JUNK_LINES = new Set([
  "voltar", "próximo", "proximo", "anterior", "compartilhar", "whatsapp", "facebook",
  "twitter", "telegram", "imprimir", "a+", "a-", "aumentar fonte", "diminuir fonte",
]);

function parseLaudesHtml(html: string): { text: string; dayLabel: string | null } {
  const $ = cheerio.load(html);

  $("script, style, noscript, iframe, ins, nav, header, footer, form, aside, button, svg, select").remove();
  $(
    '[id*="cookie" i], [class*="cookie" i], [class*="banner" i], [class*="publicidade" i], [class*="social" i], [class*="share" i], [class*="comment" i], [class*="breadcrumb" i], [class*="sidebar" i], [class*="widget" i]'
  ).remove();

  const candidates = ["article", "main", ".entry-content", ".post-content", "#content", ".content"];
  let root = $("body");
  for (const sel of candidates) {
    const el = $(sel);
    // Pega o primeiro candidato que realmente tenha bastante texto.
    if (el.length > 0 && el.first().text().trim().length > 500) {
      root = el.first();
      break;
    }
  }

  const blocks: string[] = [];
  root.find("h1, h2, h3, h4, h5, p, li").each((_, el) => {
    // Evita repetir texto quando há <li><p>..</p></li> aninhado.
    if ($(el).find("p, li, h1, h2, h3, h4, h5").length > 0) return;
    const txt = $(el).text().replace(/\s+/g, " ").trim();
    if (txt) blocks.push(txt);
  });

  // Começa no cabeçalho do dia ("DIA 16 – QUARTA-FEIRA"), se existir.
  const dayRe = /^dia\s+\d{1,2}\s*[–—-]\s*\S+/i;
  let start = blocks.findIndex((b) => dayRe.test(b));
  if (start < 0) start = 0;
  const dayLabel = blocks[start] && dayRe.test(blocks[start]) ? blocks[start] : null;

  const out: string[] = [];
  for (let i = start; i < blocks.length; i++) {
    const b = blocks[i];
    if (i > start && END_MARKERS.test(b)) break;
    if (JUNK_LINES.has(b.toLowerCase())) continue;
    if (out[out.length - 1] === b) continue; // repetido em seguida
    out.push(b);
  }

  const text = out.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text, dayLabel };
}
