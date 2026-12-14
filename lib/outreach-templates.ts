/**
 * Modelos de SMS e e-mail pra prospecção ativa dos leads "internacional"
 * (EUA/Canadá). Existem porque o WhatsApp é pouco usado nos EUA: lá o canal
 * que cumpre esse papel é o SMS/iMessage pro telefone do perfil do Google, e o
 * e-mail serve de reforço quando o lead tem e-mail público.
 *
 * Mesma regra do resto do CRM: nada é enviado sozinho. A tela só monta o texto
 * e abre o app de mensagens ou de e-mail já preenchido; quem aperta "enviar" é
 * a pessoa (ver OutreachModal.tsx).
 *
 * Estrutura da cadência (ver PLANO-PROSPECCAO-ASSINCRONA-EUA.md): 1º toque com
 * uma observação REAL e verificada sobre o negócio, que só pede um "yes" pra
 * mandar o diagnóstico de 1 página. Preço nunca entra aqui, só depois do
 * diagnóstico. O 2º e o 3º toque são curtos e dão saída fácil.
 *
 * Regras de conformidade embutidas no texto:
 *  - SMS termina sempre com a saída "Reply STOP to opt out." (ou o equivalente
 *    em português), por causa das regras americanas de mensagem de marketing.
 *  - E-mail leva o endereço postal físico e a saída "reply no" no rodapé, que o
 *    CAN-SPAM exige; sem endereço preenchido a tela não deixa abrir o e-mail.
 *  - O assunto nunca finge ser resposta ("Re:") nem promete o que não vem.
 */

export type OutreachChannel = "sms" | "email";
export type OutreachLanguage = "en" | "pt";
export type OutreachStep = "primeiro" | "segundo" | "ultimo";
/** A observação do 1º toque. É o que a pessoa conferiu no perfil/site do lead
 * antes de enviar (passo de pesquisa do plano), então só escolha uma que seja
 * verdadeira pra esse lead. */
export type OutreachHook = "fato_verificado" | "sem_site" | "site_social" | "site_fraco" | "generico";

/** Notas gravadas na timeline do lead. Exportadas porque a travessa de perda
 * sem contato (app/api/leads/[id]/route.ts) procura por elas pra saber que
 * alguma mensagem já saiu: com texto diferente, um SMS enviado não contaria e
 * o CRM diria "nunca recebeu contato". */
export const NOTA_SMS_PREPARADO = "Mensagem de SMS preparada";
export const NOTA_EMAIL_PREPARADO = "Mensagem de e-mail preparada";
export const NOTAS_CONTATO_EXTRA = [NOTA_SMS_PREPARADO, NOTA_EMAIL_PREPARADO] as const;

export const OUTREACH_STEP_LABELS: Record<OutreachStep, string> = {
  primeiro: "1º toque (observação do perfil)",
  segundo: "2º toque (lembrete curto)",
  ultimo: "3º toque (encerramento)",
};

export const OUTREACH_HOOK_LABELS: Record<OutreachHook, string> = {
  fato_verificado: "Fato verificado da planilha (o que você conferiu no perfil)",
  sem_site: "Botão Website do perfil está vazio",
  site_social: "Botão Website abre Facebook, Wix, Linktree ou Canva",
  site_fraco: "Site existe mas é fraco para a busca local",
  generico: "Genérica (olhei como aparece no Google)",
};

/** Dados da assinatura da Gilmara (ver memória do projeto: assinatura nas
 * mensagens dos EUA, 03/12/2026). O nome vem do campo "Seu nome" da tela. */
export const OUTREACH_SIGNATURE_TITLE = "Founder, No Limits | Local SEO & AI Visibility";
export const OUTREACH_SIGNATURE_CONTACT = "+1 (786) 334-4643 | nolimitsmktseo.com";

export interface OutreachVars {
  /** Primeiro nome de quem recebe, se conhecido. Vazio = saudação genérica. */
  contato: string;
  /** Nome do negócio (já com fallback aplicado por quem chama). */
  negocio: string;
  cidade: string;
  categoria: string;
  /** Número de avaliações no Google, só dígitos. Vazio = frase sem número. */
  avaliacoes: string;
  /** Fato conferido no perfil do lead, já no idioma da mensagem (vem da coluna
   * "Fato verificado" da planilha). Só usado pela observação "fato_verificado". */
  fato?: string;
  consultor: string;
  /** Endereço postal físico (CAN-SPAM), só usado no rodapé do e-mail. */
  endereco: string;
  /** E-mail de quem envia, na assinatura. Fica no navegador de quem usa, não
   * no código (o repositório é público). Vazio ou inválido = sem a linha. */
  emailRemetente: string;
}

export interface OutreachMessage {
  /** Só e-mail. */
  subject: string;
  body: string;
}

function buscaTexto(v: OutreachVars): string {
  return [v.categoria, v.cidade].filter(Boolean).join(" ");
}

/** A observação do 1º toque, em duas versões: curta (SMS) e completa (e-mail,
 * que acrescenta a consequência pro dono do negócio). */
function hookSentences(
  hook: OutreachHook,
  v: OutreachVars,
  language: OutreachLanguage
): { short: string; full: string } {
  // Sem o fato verificado (lead que não veio da planilha, ou sem falha técnica
  // confirmada) a observação cai na genérica em vez de sair com a frase vazia.
  if (hook === "fato_verificado" && !v.fato?.trim()) hook = "generico";
  const n = v.avaliacoes.trim();
  const q = buscaTexto(v);
  if (language === "pt") {
    const base = n ? `Percebi que ${v.negocio} tem ${n} avaliações no Google, mas ` : "Percebi que ";
    switch (hook) {
      case "fato_verificado": {
        const frase = `Percebi que ${(v.fato ?? "").trim().replace(/[.\s]+$/, "")}.`;
        return { short: frase, full: frase };
      }
      case "sem_site": {
        const fato = "o botão Site do perfil no Google está vazio";
        return {
          short: `${base}${fato}.`,
          full: `${base}${fato}, então quem te encontra não consegue ver o seu trabalho.`,
        };
      }
      case "site_social": {
        const fato = "o botão Site do perfil no Google abre uma rede social em vez de um site próprio";
        return {
          short: `${base}${fato}.`,
          full: `${base}${fato}, então quem te encontra não vê todos os seus serviços num lugar só.`,
        };
      }
      case "site_fraco": {
        const busca = q ? `quando alguém busca "${q}"` : "nas buscas locais";
        return {
          short: `${n ? `${v.negocio} tem ${n} avaliações no Google. ` : ""}Olhei o seu site e achei pontos que dificultam aparecer ${busca}.`,
          full: `${n ? `${v.negocio} tem ${n} avaliações no Google, uma boa base. ` : ""}Olhei o seu site e achei alguns pontos que dificultam aparecer ${busca}.`,
        };
      }
      default: {
        const busca = q ? `quando alguém busca "${q}"` : "nas buscas locais";
        return {
          short: `${n ? `${v.negocio} tem ${n} avaliações no Google. ` : ""}Conferi como o negócio aparece ${busca} e achei ajustes rápidos.`,
          full: `${n ? `${v.negocio} tem ${n} avaliações no Google. ` : ""}Conferi como o negócio aparece no Google ${busca} e achei alguns ajustes rápidos que podem trazer mais clientes.`,
        };
      }
    }
  }

  const base = n ? `I noticed ${v.negocio} has ${n} Google reviews, but ` : "I noticed ";
  switch (hook) {
    case "fato_verificado": {
      const sentence = `I noticed that ${(v.fato ?? "").trim().replace(/[.\s]+$/, "")}.`;
      return { short: sentence, full: sentence };
    }
    case "sem_site": {
      const fact = "the Website button on your Google profile is empty";
      return {
        short: `${base}${fact}.`,
        full: `${base}${fact}, so people who find you can't see your work.`,
      };
    }
    case "site_social": {
      const fact = "the Website button on your Google profile opens a social media page instead of a website of your own";
      return {
        short: `${base}${fact}.`,
        full: `${base}${fact}, so people who find you can't see all your services in one place.`,
      };
    }
    case "site_fraco": {
      const search = q ? `when people search "${q}"` : "in local searches";
      return {
        short: `${n ? `${v.negocio} has ${n} Google reviews. ` : ""}I looked at your website and found a few things that make it hard to show up ${search}.`,
        full: `${n ? `${v.negocio} has ${n} Google reviews, which is a good base. ` : ""}I looked at your website and found a few things that make it hard to show up ${search}.`,
      };
    }
    default: {
      const search = q ? `when people search "${q}"` : "in local searches";
      return {
        short: `${n ? `${v.negocio} has ${n} Google reviews. ` : ""}I checked how the business shows up ${search} and found a few quick fixes.`,
        full: `${n ? `${v.negocio} has ${n} Google reviews. ` : ""}I checked how the business shows up on Google ${search} and found a few quick fixes that could bring in more customers.`,
      };
    }
  }
}

function signature(v: OutreachVars): string {
  const email = isPlausibleEmail(v.emailRemetente) ? v.emailRemetente.trim() : "";
  return [v.consultor || "", OUTREACH_SIGNATURE_TITLE, OUTREACH_SIGNATURE_CONTACT, email]
    .filter(Boolean)
    .join("\n");
}

function emailFooter(v: OutreachVars, language: OutreachLanguage): string {
  const optOut =
    language === "pt"
      ? 'Não quer receber mais? Responda "no" e eu não escrevo de novo.'
      : 'Not interested? Reply "no" and I won\'t email you again.';
  return [v.endereco.trim(), optOut].filter(Boolean).join("\n");
}

export function buildOutreachMessage(
  channel: OutreachChannel,
  step: OutreachStep,
  hook: OutreachHook,
  language: OutreachLanguage,
  v: OutreachVars
): OutreachMessage {
  const pt = language === "pt";
  // Sem nome preenchido, deixa um marcador bem visível no texto (a tela também
  // trava o envio) em vez de inventar uma frase torta.
  const consultor = v.consultor.trim() || (pt ? "[seu nome]" : "[your name]");
  const hs = hookSentences(hook, v, language);

  if (channel === "sms") {
    const greet = pt ? (v.contato ? `Olá ${v.contato},` : "Olá,") : v.contato ? `Hi ${v.contato},` : "Hi,";
    const stop = pt ? "Responda STOP para não receber mais." : "Reply STOP to opt out.";
    let body: string;
    if (step === "primeiro") {
      body = pt
        ? `${greet} aqui é ${consultor} da No Limits, empresa de SEO local. ${hs.short} Quer que eu envie uma nota de 1 página sobre como resolver? Sem custo. ${stop}`
        : `${greet} this is ${consultor} from No Limits, a local SEO company. ${hs.short} Want me to send a 1-page note on how to fix it? No cost. ${stop}`;
    } else if (step === "segundo") {
      body = pt
        ? `${greet} ${consultor} da No Limits de novo. Posso enviar aquela nota de 1 página sobre o seu perfil no Google por aqui ou por e-mail, como preferir. ${stop}`
        : `${greet} ${consultor} from No Limits again. I can send that 1-page note about your Google profile here or by email, whichever you prefer. ${stop}`;
    } else {
      body = pt
        ? `${greet} esta é minha última mensagem. Se melhorar como ${v.negocio} aparece no Google não é prioridade agora, sem problema nenhum. Se for, responda YES e eu envio a nota de 1 página. ${stop}`
        : `${greet} last note from me. If improving how ${v.negocio} shows up on Google isn't a priority right now, no problem at all. If it is, reply YES and I'll send the 1-page note. ${stop}`;
    }
    return { subject: "", body };
  }

  const greet = pt ? (v.contato ? `Olá ${v.contato},` : "Olá,") : v.contato ? `Hi ${v.contato},` : "Hi there,";
  const sig = signature(v);
  const footer = emailFooter(v, language);

  if (step === "primeiro") {
    return {
      subject: pt ? `Uma observação rápida sobre ${v.negocio} no Google` : `Quick note about ${v.negocio} on Google`,
      body: pt
        ? `${greet}\n\n${hs.full}\n\nSou ${consultor}, fundadora da No Limits, empresa de SEO local e visibilidade em IA. Montei uma nota de 1 página com o que encontrei e como resolver. É grátis e sem compromisso.\n\nQuer que eu envie? É só responder "yes".\n\n${sig}\n\n${footer}`
        : `${greet}\n\n${hs.full}\n\nI'm ${consultor}, founder of No Limits, a local SEO and AI visibility company. I put together a 1-page note with what I found and how to fix it. It's free, with no obligation.\n\nWant me to send it? Just reply "yes".\n\n${sig}\n\n${footer}`,
    };
  }
  if (step === "segundo") {
    return {
      subject: pt ? `Retomando: ${v.negocio} no Google` : `Following up: ${v.negocio} on Google`,
      body: pt
        ? `${greet}\n\nRetomando minha mensagem sobre o perfil de ${v.negocio} no Google. A nota de 1 página está pronta e leva uns dois minutos para ler.\n\nPosso enviar?\n\n${sig}\n\n${footer}`
        : `${greet}\n\nFollowing up on my note about ${v.negocio}'s Google profile. The 1-page summary is ready whenever you want it, and it takes about two minutes to read.\n\nShould I send it over?\n\n${sig}\n\n${footer}`,
    };
  }
  return {
    subject: pt ? `Encerrando: ${v.negocio}` : `Closing the loop: ${v.negocio}`,
    body: pt
      ? `${greet}\n\nNão quero lotar a sua caixa de entrada, então este é o meu último e-mail. Se melhorar a visibilidade no Google virar prioridade, responda aqui e eu envio a nota de 1 página.\n\nDesejo uma ótima temporada.\n\n${sig}\n\n${footer}`
      : `${greet}\n\nI don't want to fill your inbox, so this is my last email. If better visibility on Google becomes a priority, just reply here and I'll send the 1-page note.\n\nWishing you a strong season.\n\n${sig}\n\n${footer}`,
  };
}

/** Quantas mensagens SMS o texto vira na operadora. Texto só com caracteres
 * simples cabe 160 por mensagem (153 quando é dividido); com acento ou outro
 * símbolo o SMS passa pra codificação ampla, e cada mensagem cai pra 70 (67
 * quando dividido). Em português isso importa: o mesmo texto custa mais. */
export function smsSegments(text: string): { chars: number; segments: number; unicode: boolean } {
  const chars = [...text].length;
  const unicode = /[^\x20-\x7E\n\r]/.test(text);
  if (chars === 0) return { chars, segments: 0, unicode };
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return { chars, unicode, segments: chars <= single ? 1 : Math.ceil(chars / multi) };
}

/** E-mail simples o bastante pra barrar erro de digitação, sem tentar ser a
 * especificação inteira. */
export function isPlausibleEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

/** O que a planilha de prospecção (lote EUA) já trouxe sobre o lead. O CRM
 * guarda a linha original em raw_payload.csv_row; os cabeçalhos são
 * comparados sem acento, caixa ou BOM, e por prefixo ("Nivel (A site...)"). */
export interface LeadSheetData {
  avaliacoes: string;
  fatoEn: string;
  fatoPt: string;
  nivel: string;
}

function normKey(k: string): string {
  return k
    .replace(/^\uFEFF/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

export function readLeadSheetData(rawPayload: unknown): LeadSheetData {
  const empty: LeadSheetData = { avaliacoes: "", fatoEn: "", fatoPt: "", nivel: "" };
  const row = (rawPayload as { csv_row?: Record<string, unknown> } | null)?.csv_row;
  if (!row || typeof row !== "object") return empty;
  const entries = Object.entries(row).map(([k, v]) => [normKey(k), typeof v === "string" ? v.trim() : ""] as const);
  const find = (prefix: string) => entries.find(([k]) => k.startsWith(prefix))?.[1] ?? "";
  // "(sem falha técnica verificada) ..." marca lead sem fato usável.
  const fato = (v: string) => (v.startsWith("(") ? "" : v);
  return {
    avaliacoes: find("avaliacoes").replace(/\D/g, ""),
    fatoEn: fato(find("fato verificado (en)")),
    fatoPt: fato(find("fato verificado (pt)")),
    nivel: find("nivel").slice(0, 1).toUpperCase(),
  };
}
