import * as cheerio from "cheerio";

// Laudes (Liturgia das Horas) por DATA: ?date=AAAA-MM-DD (vazio = hoje).
// Fonte: Oratio, que publica uma página estática por dia com o texto completo.
const BASE = "https://oratioapp.com.br/liturgia-das-horas";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

export const onRequestGet = async (context: any) => {
  const param = new URL(context.request.url).searchParams.get("date");
  // sem data: "hoje" no fuso de Brasília
  const date = param || new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: "Data inválida." }, 400);
  const source = `${BASE}/${date.replace(/-/g, "/")}/laudes/`;
  const br = date.split("-").reverse().join("/");

  try {
    const response = await fetch(source, {
      signal: AbortSignal.timeout(12000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; CifrasShalom)", "Accept-Language": "pt-BR" },
    });
    if (response.status === 404) return json({ error: `As Laudes de ${br} ainda não foram publicadas na fonte.` }, 404);
    if (!response.ok) return json({ error: `A fonte das Laudes respondeu com erro (${response.status}).` }, 502);

    const parsed = parseLaudesHtml(await response.text());
    if (parsed.text.length < 800) return json({ error: "Não foi possível ler o texto das Laudes. Use \"Abrir no site\"." }, 502);

    return json({ date, dayLabel: parsed.dayLabel, text: parsed.text, source, fetchedAt: new Date().toISOString() });
  } catch (err: any) {
    return json({ error: `Falha ao buscar as Laudes (${err?.message || "erro desconhecido"}).` }, 500);
  }
};

const BLOCK = /^(p|div|section|article|li|ul|ol|blockquote|h[1-6]|table|tr)$/;

export function parseLaudesHtml(html: string): { text: string; dayLabel: string | null } {
  const $ = cheerio.load(html);
  const dayLabel =
    $('meta[name="description"]').attr("content")?.match(/:\s*(.+?)\.?$/)?.[1] || null;
  $("script, style, noscript, iframe, nav, header, footer, form, button, svg, select, aside, img").remove();

  const walk = (node: any): string => {
    if (node.type === "text") return String(node.data).replace(/\s+/g, " ");
    if (node.type !== "tag") return "";
    if (node.name === "br") return "\n";
    const inner = (node.children || []).map(walk).join("");
    if (/^h[1-6]$/.test(node.name)) return `\n\n## ${inner.trim()}\n\n`;
    return BLOCK.test(node.name) ? `\n\n${inner}\n\n` : inner;
  };
  const root = ($("main")[0] || $("body")[0]) as any;
  const lines = walk(root).split("\n").map((l) => l.trim());

  let start = lines.findIndex((l) => l.startsWith("℣"));
  if (start < 0) start = lines.findIndex((l) => /^## Hino/.test(l));
  if (start < 0) return { text: "", dayLabel };

  const out: string[] = [];
  let latin = false;
  for (const l of lines.slice(start)) {
    if (/^(←|Hora anterior|Próxima Hora|Compartilhar)/.test(l)) break;
    if (/Messias et Praecursor|^.{0,3}Benedíctus Dóminus/.test(l)) latin = true; // pula a versão em latim
    else if (latin && /^(Ant\b|## (Preces|Oração))/.test(l)) latin = false;
    if (latin || /^(## )?(Português \| Latim|Copiar esta Hora|Imprimir|100%)$/.test(l)) continue;
    out.push(l);
  }
  return { text: out.join("\n").replace(/\n{3,}/g, "\n\n").trim(), dayLabel };
}
