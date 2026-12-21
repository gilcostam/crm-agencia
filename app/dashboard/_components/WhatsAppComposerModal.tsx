"use client";

import { useEffect, useMemo, useState } from "react";
import { Lead } from "@/lib/types";
import { sanitizePhone } from "@/lib/phone";
import { sanitizeInternationalPhone } from "@/lib/international-phone";
import type { OutreachChannel } from "@/lib/outreach-templates";
import OutreachModal from "./OutreachModal";
import AgendaSemana from "./AgendaSemana";
import AnotacaoReuniao from "./AnotacaoReuniao";
import CategoriaEditavel from "./CategoriaEditavel";
import { joinInvite } from "@/lib/agenda-format";
import {
  EDITABLE_EXTRA_KEYS,
  WhatsappLanguage,
  buildTemplateVars,
  defaultTemplateIdForStatus,
  NOTA_MENSAGEM_PREPARADA,
  fieldLabel,
  getTemplate,
  getTemplatesForChannel,
  pickTemplateText,
  renderWhatsappBlocks,
  templateUsesVar,
  whatsappChannelForSource,
} from "@/lib/whatsapp-templates";

const CONSULTANT_NAME_KEY = "nolimits_crm_wa_consultor_nome";

function formatMeetingForMessage(iso: string | null, locale: string = "pt-BR"): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(locale, {
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Junta todos os concorrentes encontrados na busca (não só o primeiro) numa
 * única frase pro campo `concorrente` do template (ex.: "Clínica A (4,8
 * estrelas, 120 avaliações), Clínica B e Clínica C"), pra toda mensagem que
 * cita concorrente mostrar o cenário completo pro lead, em vez de um recorte
 * de um só. Cada nome já carrega sua própria avaliação entre parênteses
 * (quando existe), por isso o campo `avaliacoes_concorrente` separado fica
 * sem uso quando essa lista é usada (ver handleSearchCompetitors). */
function formatCompetitorsForMessage(
  competitors: Array<{ name: string; ratingText: string | null }>
): string {
  const parts = competitors.map((c) => (c.ratingText ? `${c.name} (${c.ratingText})` : c.name));
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}`;
}

/**
 * Composer de mensagem de WhatsApp com modelos por estágio do funil
 * (ver lib/whatsapp-templates.ts), no mesmo espírito da ferramenta "TNG
 * Pesquisa" já usada na prospecção ativa: mostra um preview editável,
 * avisa quando falta preencher algum dado usado no modelo, e só abre o
 * WhatsApp quando o usuário confirma, em vez de disparar direto um texto
 * fixo e genérico (como fazia o antigo link "Conversar no WhatsApp").
 *
 * Os modelos mudam conforme o canal do lead (ver whatsappChannelForSource):
 * leads de Meta Ads/Trello já recebem uma boas-vindas automática assim que
 * chegam, então pra eles o composer sugere direto o modelo de diagnóstico
 * (2º contato) em vez de uma "primeira abordagem" do zero.
 */
/** `true` quando a reunião marcada cai no dia de hoje, no fuso de quem está
 * usando o CRM. Alimenta a bandeira `reuniao_hoje` dos lembretes: numa
 * reunião de hoje, prometer a análise "da véspera" é uma frase falsa, e o
 * convite a remarcar "pro dia novo" é o contrário do que se quer. */
function reuniaoEhHoje(meetingDatetime: string | null): boolean {
  if (!meetingDatetime) return false;
  const d = new Date(meetingDatetime);
  if (Number.isNaN(d.getTime())) return false;
  const hoje = new Date();
  return (
    d.getFullYear() === hoje.getFullYear() &&
    d.getMonth() === hoje.getMonth() &&
    d.getDate() === hoje.getDate()
  );
}

export default function WhatsAppComposerModal({
  lead: leadProp,
  onClose,
  onLogged,
  onCategoryChange,
  onMeetingNotesChange,
}: {
  lead: Lead;
  onClose: () => void;
  onLogged?: () => void;
  /** Avisa a tela de fora que a categoria do lead foi corrigida aqui. */
  onCategoryChange?: (id: string, category: string) => void;
  /** Avisa a tela de fora que a anotação da reunião foi salva aqui. */
  onMeetingNotesChange?: (id: string, notes: string) => void;
}) {
  // A categoria pode ser corrigida aqui dentro (campo ao lado da busca de
  // concorrentes). `lead` já vem com ela atualizada, para a mensagem e a busca
  // usarem o valor novo mesmo quando a tela de fora não recarrega o lead.
  const [savedCategory, setSavedCategory] = useState<string | null>(null);
  const lead = useMemo(
    () => (savedCategory === null ? leadProp : { ...leadProp, category: savedCategory }),
    [leadProp, savedCategory]
  );
  // Leads com status "finalizado" usam o canal "remarketing" (3 modelos de
  // baixa pressão, ver lib/whatsapp-templates.ts), independente de qual era o
  // canal original (source) do lead — a página dedicada
  // (app/dashboard/remarketing) é a única que abre o composer pra esses
  // leads, então não precisa de uma prop à parte pra isso.
  const channel = useMemo(
    () => (lead.status === "finalizado" ? "remarketing" : whatsappChannelForSource(lead.source)),
    [lead.source, lead.status]
  );
  // Leads "internacional" (EUA/Canadá) usam NANP (código de país "1" + 10
  // dígitos), incompatível com `sanitizePhone` (só Brasil, ver
  // lib/international-phone.ts pro motivo de ser um módulo à parte).
  const digits = channel === "internacional" ? sanitizeInternationalPhone(lead.phone) : sanitizePhone(lead.phone);
  const templatesForChannel = useMemo(() => getTemplatesForChannel(channel), [channel]);

  // Idioma da abordagem, só relevante (e só exibido) pro canal
  // "internacional" (ver WhatsappLanguage em lib/whatsapp-templates.ts):
  // muitos desses leads são donos de negócio brasileiros morando nos
  // EUA/Canadá, que preferem ser abordados em português. Parte do valor já
  // salvo no lead (ex.: vindo da planilha de importação, ver
  // lib/international-sheet-import.ts), com "en" como padrão quando ausente
  // (preserva o comportamento original da cadência internacional). Trocar
  // aqui já re-renderiza a mensagem (ver `vars`/`renderedBlocks` abaixo) e
  // persiste a escolha no lead, pra lembrar da próxima vez que o composer
  // abrir pra ele.
  const [language, setLanguage] = useState<WhatsappLanguage>(() =>
    lead.outreach_language === "pt" ? "pt" : "en"
  );

  function handleLanguageChange(next: WhatsappLanguage) {
    setLanguage(next);
    fetch(`/api/leads/${lead.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ outreach_language: next }),
    }).catch(() => {
      // Melhor esforço: se falhar, a mensagem já está no idioma certo nesta
      // sessão, só não vai lembrar da escolha da próxima vez que abrir.
    });
  }

  // Janela de SMS/e-mail (OutreachModal), só aberta pelos leads "internacional".
  const [outreachChannel, setOutreachChannel] = useState<OutreachChannel | null>(null);

  const [consultor, setConsultor] = useState("");
  const [extraValues, setExtraValues] = useState<Record<string, string>>({});
  // "auto" deixa buildTemplateVars decidir Dr./Dra. sozinho (nome + categoria
  // do lead, ver autoTitleForLead em lib/whatsapp-templates.ts); as outras 3
  // opções forçam um valor pra essa mensagem específica, sobrescrevendo o
  // palpite automático (ex.: categoria não bateu no filtro mas é profissional
  // liberal mesmo, ou bateu errado e o lead não usa título).
  const [titleOverride, setTitleOverride] = useState<"auto" | "Dr." | "Dra." | "nenhum">("auto");
  const [templateId, setTemplateId] = useState(() =>
    defaultTemplateIdForStatus(lead.status, channel, lead.meeting_datetime, lead.remarketing_stage, lead.updated_at)
  );
  // Mensagem representada como uma lista de blocos (ver renderWhatsappBlocks
  // em lib/whatsapp-templates.ts). Pra modelos sem `blocks` (a maioria), essa
  // lista sempre tem 1 item só, e a UI se comporta exatamente como antes (uma
  // única textarea). `blockDirty` espelha `blockTexts` pra saber quais blocos
  // o vendedor já editou à mão (e por isso não devem ser sobrescritos quando
  // os dados do lead/extras mudam).
  const [blockTexts, setBlockTexts] = useState<string[]>([]);
  const [blockDirty, setBlockDirty] = useState<boolean[]>([]);
  // "Assistente" de envio sequencial: só o bloco de índice `assistantStep`
  // pode ser aberto no WhatsApp; depois de aberto, os próximos ficam
  // bloqueados por `assistantCountdown` segundos (pausa simulando digitação
  // natural, em vez de mandar tudo de uma vez ou depender de copiar/colar
  // manualmente cada bloco). O WhatsApp em si não expõe nenhuma API pra um
  // site clicar "Enviar" sozinho dentro dele — por isso ainda é 1 clique por
  // bloco, só que guiado e no ritmo certo.
  const [assistantStep, setAssistantStep] = useState(0);
  const [assistantCountdown, setAssistantCountdown] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  // Horários livres para o convite (botão "Sugerir da agenda", ver
  // lib/agenda.ts e /api/agenda/horarios). `agendaSelected` guarda no máximo
  // dois horários (ISO), e o texto vai pro campo `horarios` do modelo.
  const [agendaLoading, setAgendaLoading] = useState(false);
  const [agendaError, setAgendaError] = useState<string | null>(null);
  const [agendaSlots, setAgendaSlots] = useState<Array<{ iso: string; label: string }>>([]);
  const [agendaSelected, setAgendaSelected] = useState<string[]>([]);
  const [agendaWarnings, setAgendaWarnings] = useState<string[]>([]);
  const [copiedBlock, setCopiedBlock] = useState<number | null>(null);
  const [logging, setLogging] = useState(false);
  const [searchingCompetitors, setSearchingCompetitors] = useState(false);
  const [competitorSearchError, setCompetitorSearchError] = useState<string | null>(null);
  const [leadProfileNote, setLeadProfileNote] = useState<string | null>(null);
  const [leadSiteNote, setLeadSiteNote] = useState<string | null>(null);
  const [competitorsFound, setCompetitorsFound] = useState<
    Array<{ name: string; ratingText: string | null }>
  >([]);

  useEffect(() => {
    setConsultor(window.localStorage.getItem(CONSULTANT_NAME_KEY) ?? "");
  }, []);

  function handleConsultorChange(value: string) {
    setConsultor(value);
    window.localStorage.setItem(CONSULTANT_NAME_KEY, value);
  }

  function handleExtraChange(key: string, value: string) {
    setExtraValues((prev) => ({ ...prev, [key]: value }));
  }

  // Automatiza o preenchimento manual de "concorrente" / "avaliacoes_concorrente"
  // (usado no modelo de diagnóstico) buscando no Google/Google Maps, via
  // Serper.dev, quem aparece na frente do lead pra categoria + cidade dele.
  // O botão fica visível pra qualquer lead/modelo (não só o de diagnóstico):
  // os campos extras só aparecem no formulário quando o modelo selecionado
  // os usa, mas o resultado da busca em si (lista de concorrentes, perfil do
  // lead no Google) é útil independentemente do modelo escolhido.
  function applyAgendaSelection(selectedIso: string[], slots: Array<{ iso: string; label: string }>) {
    // `agendaSelected` guarda a ordem dos toques (o mais antigo sai quando
    // entra um terceiro); só o texto da mensagem sai em ordem de horário.
    setAgendaSelected(selectedIso);
    const chosen = slots
      .filter((s) => selectedIso.includes(s.iso))
      .sort((a, b) => Date.parse(a.iso) - Date.parse(b.iso));
    handleExtraChange("horarios", joinInvite(chosen));
  }

  async function handleSuggestAgenda() {
    setAgendaLoading(true);
    setAgendaError(null);
    try {
      const res = await fetch("/api/agenda/horarios", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "não consegui buscar os horários");
      const slots = (data.slots ?? []) as Array<{ iso: string; label: string }>;
      const suggested = (data.suggested ?? []) as Array<{ iso: string; label: string }>;
      setAgendaSlots(slots);
      setAgendaWarnings((data.warnings ?? []) as string[]);
      if (suggested.length === 0) {
        setAgendaError("Não há horário livre nos próximos dias dentro do expediente configurado.");
        return;
      }
      applyAgendaSelection(
        suggested.map((s) => s.iso),
        slots
      );
    } catch (err) {
      setAgendaError(err instanceof Error ? err.message : "erro ao buscar os horários");
    } finally {
      setAgendaLoading(false);
    }
  }

  async function handleSearchCompetitors() {
    setSearchingCompetitors(true);
    setCompetitorSearchError(null);
    setLeadProfileNote(null);
    setLeadSiteNote(null);
    setCompetitorsFound([]);
    try {
      const res = await fetch(`/api/leads/${lead.id}/competitors`);
      const data = await res.json();
      if (!res.ok) {
        // res.status 401 é a sessão (cookie, 12h de validade — ver
        // SESSION_TTL_MS em lib/auth.ts) vencida, não um problema na busca em
        // si; sem esse tratamento, o vendedor via o JSON cru ("unauthorized")
        // aparecer sob o botão, sem entender o que aconteceu.
        setCompetitorSearchError(
          res.status === 401
            ? "Sua sessão expirou. Atualize a página (F5) e faça login de novo."
            : (data.error ?? "Não foi possível buscar concorrentes.")
        );
        return;
      }

      const extras: Record<string, string> = {};
      const competitorsList: Array<{ name: string; ratingText: string | null }> = Array.isArray(
        data.competitors
      )
        ? data.competitors.map((c: { name: string; rating: number | null; reviewCount: number | null }) => ({
            name: c.name,
            ratingText:
              c.rating != null
                ? `${c.rating.toFixed(1).replace(".", ",")} estrelas${
                    c.reviewCount != null ? `, ${c.reviewCount} avaliações` : ""
                  }`
                : null,
          }))
        : [];

      if (competitorsList.length > 0) {
        // Lista TODOS os concorrentes encontrados na mensagem (não só o
        // primeiro): junta nome + avaliação de cada um numa frase só (ex.:
        // "Clínica A (4,8 estrelas, 120 avaliações), Clínica B e Clínica C"),
        // pra o lead ver o cenário completo, não um recorte.
        extras.concorrente = formatCompetitorsForMessage(competitorsList);
        // As avaliações já vão embutidas em `concorrente` (uma por
        // concorrente, já que cada um pode ter uma nota diferente), então
        // esse campo fica vazio pra não duplicar/conflitar no template.
        extras.avaliacoes_concorrente = "";
      } else {
        setCompetitorSearchError("Nenhum concorrente encontrado pra essa categoria/cidade.");
      }

      setCompetitorsFound(competitorsList);

      // leadProfile vem da checagem de que o próprio lead tem (ou não) um
      // perfil encontrável no Google, e se esse perfil lista um site.
      // `tem_perfil`/`tem_site` alimentam o modelo de diagnóstico em blocos
      // (ver DIAGNOSTICO_IA_BLOCKS em lib/whatsapp-templates.ts): quando
      // ausentes, o bloco correspondente na mensagem vira um alerta genérico
      // (sem revelar qual é o problema) em vez de citar o dado direto — não
      // ter perfil/site não é um erro, é um achado a favor da venda.
      if (data.leadProfile) {
        if (data.leadProfile.hasProfile) {
          extras.avaliacoes = data.leadProfile.reviewCount != null ? String(data.leadProfile.reviewCount) : "";
          extras.tem_perfil = "sim";
          setLeadProfileNote(
            `Perfil do lead encontrado no Google: ${
              data.leadProfile.ratingText ?? "sem nota/avaliações"
            }. Já tem base pra ranquear, falta otimizar (mensagem vai parabenizar em vez de criticar).`
          );
        } else {
          setLeadProfileNote(
            "Não encontramos perfil desse lead no Google (Maps/Perfil da Empresa). A mensagem vai citar isso como um ponto de atenção genérico, sem revelar o quê, pra despertar curiosidade sobre a reunião."
          );
        }

        if (data.leadProfile.hasWebsite) {
          extras.tem_site = "sim";
        } else {
          setLeadSiteNote(
            "Não encontramos site pra esse negócio. Também vira um ponto de atenção genérico na mensagem, sem citar o que é."
          );
        }
      }

      if (Object.keys(extras).length > 0) {
        setExtraValues((prev) => ({ ...prev, ...extras }));
      }
    } catch {
      setCompetitorSearchError("Erro de conexão ao buscar concorrentes.");
    } finally {
      setSearchingCompetitors(false);
    }
  }

  const template = getTemplate(templateId);

  // Só os campos que o modelo selecionado realmente usa aparecem como
  // inputs extras, pra não poluir o composer com campos que a mensagem
  // atual nem referencia.
  const extraKeysForTemplate = useMemo(
    () => EDITABLE_EXTRA_KEYS.filter((key) => templateUsesVar(pickTemplateText(template, language), key)),
    [template, language]
  );

  const vars = useMemo(
    () =>
      buildTemplateVars(
        { full_name: lead.full_name, city: lead.city, category: lead.category },
        {
          consultor,
          // Formata a data/hora no idioma da mensagem em si: internacional
          // em inglês usa "en-US", mas internacional em português (ver
          // `language`) deve soar igual ao resto da frase, em português.
          reuniao: formatMeetingForMessage(
            lead.meeting_datetime,
            channel === "internacional" && language === "en" ? "en-US" : "pt-BR"
          ),
          /* Bandeira silenciosa que troca a frase da "véspera" nos lembretes
             quando a reunião é hoje (ver `reuniao_hoje` em
             lib/whatsapp-templates.ts). Comparação em data local, não em UTC:
             o que importa é o dia do calendário de quem lê a mensagem. */
          reuniao_hoje: reuniaoEhHoje(lead.meeting_datetime) ? "sim" : null,
          titulo_override:
            titleOverride === "auto" ? undefined : titleOverride === "nenhum" ? "" : titleOverride,
          ...extraValues,
        }
      ),
    [
      lead.full_name,
      lead.city,
      lead.category,
      lead.meeting_datetime,
      consultor,
      extraValues,
      channel,
      language,
      titleOverride,
    ]
  );

  const renderedBlocks = useMemo(
    () => renderWhatsappBlocks(template, vars, language),
    [template, vars, language]
  );

  // Regera os blocos a partir do modelo quando o modelo muda (ou os dados
  // usados nele mudam), mas só pros blocos que o usuário não tiver editado
  // manualmente (por índice), pra nunca sobrescrever uma edição já feita.
  useEffect(() => {
    setBlockTexts((prev) => renderedBlocks.blocks.map((b, i) => (blockDirty[i] ? prev[i] ?? b : b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderedBlocks.blocks]);

  useEffect(() => {
    setBlockDirty(new Array(renderedBlocks.blocks.length).fill(false));
    setAssistantStep(0);
    setAssistantCountdown(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templateId]);

  // Trava de segurança: se a quantidade de blocos encolher (ex.: extras
  // preenchidos depois de já ter avançado no assistente), evita ficar com
  // `assistantStep` apontando pra um índice que não existe mais.
  useEffect(() => {
    setAssistantStep((prev) => Math.min(prev, blockTexts.length));
  }, [blockTexts.length]);

  // Contagem regressiva do assistente: decrementa a cada 1s até liberar o
  // próximo bloco pra abrir no WhatsApp.
  useEffect(() => {
    if (assistantCountdown === null) return;
    if (assistantCountdown <= 0) {
      setAssistantCountdown(null);
      return;
    }
    const timer = setTimeout(() => setAssistantCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => clearTimeout(timer);
  }, [assistantCountdown]);

  async function logEvent(finalText: string) {
    setLogging(true);
    try {
      await fetch(`/api/leads/${lead.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "note",
          message: `${NOTA_MENSAGEM_PREPARADA} (modelo "${template.label}"): "${finalText.slice(0, 200)}${
            finalText.length > 200 ? "…" : ""
          }"`,
        }),
      });
      /* Status sem próximo passo: reagenda o retorno aqui mesmo.
       *
       * O follow-up automático de 48h é calculado em buildStatusChangeUpdate
       * (lib/lead-status.ts), que só roda quando o STATUS MUDA. Nos contatos
       * numerados isso basta, porque mandar a mensagem e arrastar o card pro
       * próximo contato são a mesma ação. Em "Diagnóstico Enviado" não há
       * próximo contato pra arrastar: o lead manda ou não manda resposta, e
       * enquanto não manda ele fica exatamente onde está.
       *
       * Resultado medido antes disto: 23 leads parados nesse status, 19 com
       * follow-up vencido de meses antes, mediana de 76 dias de silêncio.
       * Nenhum deles sumiu por decisão; sumiram porque nada marcava a volta.
       *
       * Best-effort: se falhar, a mensagem já foi, e o evento já ficou
       * gravado. Não vale derrubar nada por causa de uma data. */
      if (lead.status === "diagnostico_enviado") {
        const volta = new Date();
        volta.setDate(volta.getDate() + 2);
        const voltaISO = volta.toISOString().slice(0, 10);
        try {
          await fetch(`/api/leads/${lead.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ next_followup: voltaISO }),
          });
          await fetch(`/api/leads/${lead.id}/events`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              type: "note",
              message: `Follow-up agendado para ${volta.toLocaleDateString(
                "pt-BR"
              )} (48h após esta mensagem). O status "Diagnóstico Enviado" não muda sozinho, então o retorno é marcado no envio.`,
            }),
          });
        } catch {
          // idem: a data é um lembrete, não parte do envio
        }
      }

      onLogged?.();
    } catch {
      // best-effort, não impede o envio da mensagem
    } finally {
      setLogging(false);
    }
  }

  // Abre o WhatsApp já com o bloco de índice `index` preenchido (wa.me só
  // aceita um texto pré-preenchido por link). Quando há mais de um bloco,
  // avança o assistente pro próximo (com uma contagem regressiva de 7s antes
  // de liberá-lo), em vez de deixar todos abertos ao mesmo tempo — assim a
  // sequência chega no WhatsApp do lead com uma pausa natural entre
  // mensagens, sem precisar copiar/colar manualmente. O evento registrado na
  // timeline (só no 1º bloco) usa a mensagem completa (todos os blocos), pra
  // manter o histórico fiel ao que de fato foi combinado.
  function handleOpenBlock(index: number) {
    if (!digits) return;
    const text = blockTexts[index] ?? "";
    if (!text) return;
    window.open(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
    if (index === 0) {
      logEvent(blockTexts.join("\n\n"));
    }
    if (blockTexts.length > 1) {
      const next = index + 1;
      setAssistantStep(next);
      setAssistantCountdown(next < blockTexts.length ? 7 : null);
    }
  }

  function handleOpenWhatsapp() {
    handleOpenBlock(blockTexts.length > 1 ? assistantStep : 0);
  }

  function blockButtonLabel(index: number): string {
    if (index < assistantStep) return "Já aberto no WhatsApp";
    if (index === assistantStep) {
      return assistantCountdown !== null ? `Aguarde ${assistantCountdown}s...` : "Abrir WhatsApp com este bloco";
    }
    return "Aguardando bloco anterior";
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(blockTexts.join("\n\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard pode falhar em contexto não seguro, sem tratamento especial
    }
  }

  function handleBlockChange(index: number, value: string) {
    setBlockTexts((prev) => {
      const next = [...prev];
      next[index] = value;
      return next;
    });
    setBlockDirty((prev) => {
      const next = [...prev];
      next[index] = true;
      return next;
    });
  }

  function handleRestoreBlock(index: number) {
    setBlockDirty((prev) => {
      const next = [...prev];
      next[index] = false;
      return next;
    });
    setBlockTexts((prev) => {
      const next = [...prev];
      next[index] = renderedBlocks.blocks[index] ?? "";
      return next;
    });
  }

  async function handleCopyBlock(index: number) {
    try {
      await navigator.clipboard.writeText(blockTexts[index] ?? "");
      setCopiedBlock(index);
      setTimeout(() => setCopiedBlock((c) => (c === index ? null : c)), 2000);
    } catch {
      // clipboard pode falhar em contexto não seguro, sem tratamento especial
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h3 className="font-serif text-lg text-neutral-900">{lead.full_name || "Sem nome"}</h3>
            <p className="text-xs text-neutral-400">{lead.phone || "sem telefone"}</p>
            {channel === "pago" && (
              <p className="mt-1 text-[11px] text-emerald-600">
                Tráfego pago: já recebeu a mensagem de boas-vindas automática.
              </p>
            )}
            {channel === "internacional" && (
              <div className="mt-1.5">
                <p className="text-[11px] text-sky-600">
                  Lead EUA/Canadá: modelos curtos e diretos. Útil pra quem é brasileiro morando lá: escolha o idioma.
                </p>
                <div className="mt-1 inline-flex overflow-hidden rounded-md border border-sky-300">
                  <button
                    type="button"
                    onClick={() => handleLanguageChange("en")}
                    className={`px-2 py-0.5 text-[11px] font-medium ${
                      language === "en" ? "bg-sky-600 text-white" : "bg-white text-sky-700 hover:bg-sky-50"
                    }`}
                  >
                    English
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLanguageChange("pt")}
                    className={`border-l border-sky-300 px-2 py-0.5 text-[11px] font-medium ${
                      language === "pt" ? "bg-sky-600 text-white" : "bg-white text-sky-700 hover:bg-sky-50"
                    }`}
                  >
                    Português
                  </button>
                </div>
              </div>
            )}
          </div>
          <button
            onClick={onClose}
            className="text-lg leading-none text-neutral-400 hover:text-neutral-900"
            aria-label="Fechar"
          >
            ✕
          </button>
        </div>

        {/* O que ficou combinado na reunião (interesse, retorno pedido, problema
            relatado): à vista durante a conversa com o lead, acima da agenda (que é alta e
            empurraria esta caixa para fora da tela). */}
        <AnotacaoReuniao
          compact
          leadId={lead.id}
          value={lead.meeting_notes}
          onSaved={(notes) => onMeetingNotesChange?.(lead.id, notes)}
        />

        {/* Agenda da semana: fica à vista durante a conversa. Com o modelo
            "Convite para a reunião" aberto, tocar em dois horários monta o
            convite; com outro modelo, só mostra. Fora do internacional: os
            horários são de Brasília (ver lib/agenda.ts). */}
        {channel !== "internacional" && (
          <AgendaSemana
            selected={agendaSelected}
            hint={
              extraKeysForTemplate.includes("horarios")
                ? "Toque em até dois horários para montar o convite."
                : "Horários livres para responder ao lead. Para o convite pronto, use o modelo \"Convite para a reunião\"."
            }
            onPick={
              extraKeysForTemplate.includes("horarios")
                ? (slot, dias) => {
                    const todos = dias.flatMap((d) => d.slots.map((x) => ({ iso: x.iso, label: x.label })));
                    setAgendaSlots(todos);
                    const next = agendaSelected.includes(slot.iso)
                      ? agendaSelected.filter((i) => i !== slot.iso)
                      : [...agendaSelected, slot.iso].slice(-2);
                    applyAgendaSelection(next, todos);
                  }
                : undefined
            }
          />
        )}

        <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-neutral-500">
              Seu nome
            </span>
            <input
              type="text"
              value={consultor}
              onChange={(e) => handleConsultorChange(e.target.value)}
              placeholder="ex.: Gil"
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-neutral-500">
              Tratamento
            </span>
            <select
              value={titleOverride}
              onChange={(e) => setTitleOverride(e.target.value as typeof titleOverride)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            >
              <option value="auto">Automático (Dr./Dra. conforme nome)</option>
              <option value="Dr.">Forçar Dr.</option>
              <option value="Dra.">Forçar Dra.</option>
              <option value="nenhum">Nenhum (sem título)</option>
            </select>
          </label>
          {extraKeysForTemplate.map((key) => (
            <label key={key} className="block">
              <span className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                {fieldLabel(key)} (opcional)
              </span>
              <input
                type="text"
                value={extraValues[key] ?? ""}
                onChange={(e) => handleExtraChange(key, e.target.value)}
                placeholder={key === "horarios" ? "ex.: hoje às 15h30 ou amanhã às 10h" : "ex.: 150"}
                className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              />
              {key === "horarios" && (
                <span className="mt-1.5 block space-y-1.5">
                  <button
                    type="button"
                    onClick={handleSuggestAgenda}
                    disabled={agendaLoading}
                    className="inline-flex items-center gap-1.5 rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium normal-case tracking-normal text-neutral-700 hover:bg-neutral-100 disabled:opacity-50"
                  >
                    {agendaLoading ? "Olhando a agenda..." : "Sugerir da agenda"}
                  </button>
                  {agendaError && (
                    <span className="block text-[11px] normal-case tracking-normal text-amber-700">{agendaError}</span>
                  )}
                  {agendaSelected.length > 0 && (
                    <span className="block text-[11px] normal-case tracking-normal text-neutral-500">
                      Os horários marcados estão na Agenda da semana, no topo. Toque lá para trocar (no máximo dois).
                    </span>
                  )}
                  {agendaWarnings.map((w, i) => (
                    <span key={i} className="block text-[11px] normal-case tracking-normal text-sky-700">
                      {w}
                    </span>
                  ))}
                </span>
              )}
            </label>
          ))}
        </div>

        <div className="mb-3 rounded-md border border-neutral-200 bg-neutral-50 p-2.5">
          <span className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-neutral-500">
            Categoria do lead
          </span>
          <div className="mb-2">
            <CategoriaEditavel
              leadId={lead.id}
              value={lead.category}
              onSaved={(category) => {
                setSavedCategory(category);
                onCategoryChange?.(lead.id, category);
              }}
              hint="A busca de concorrentes usa esta categoria. Corrija se o formulário veio errado ou vazio."
            />
          </div>
          <button
            type="button"
            onClick={handleSearchCompetitors}
            disabled={searchingCompetitors || !lead.category || !lead.city}
            className="inline-flex items-center gap-1.5 rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50"
          >
            {searchingCompetitors ? "Buscando concorrentes..." : "Buscar concorrentes no Google"}
          </button>
          {(!lead.category || !lead.city) && (
            <p className="mt-1 text-[11px] text-neutral-400">
              Cadastre categoria e cidade do lead pra usar essa busca.
            </p>
          )}
          {extraKeysForTemplate.includes("concorrente") ||
          extraKeysForTemplate.includes("avaliacoes_concorrente") ? (
            <p className="mt-1 text-[11px] text-neutral-400">
              Preenche automaticamente os campos de concorrente acima quando encontrar resultado.
            </p>
          ) : (
            <p className="mt-1 text-[11px] text-neutral-400">
              O modelo atual não usa esses dados na mensagem, mas o resultado aparece abaixo mesmo assim.
            </p>
          )}
          {competitorSearchError && (
            <p className="mt-1 text-[11px] text-amber-700">{competitorSearchError}</p>
          )}
          {leadProfileNote && <p className="mt-1 text-[11px] text-sky-700">{leadProfileNote}</p>}
          {leadSiteNote && <p className="mt-1 text-[11px] text-sky-700">{leadSiteNote}</p>}
          {competitorsFound.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[11px] text-neutral-600">
              {competitorsFound.map((c, i) => (
                <li key={`${c.name}-${i}`}>
                  {i + 1}. {c.name}
                  {c.ratingText ? ` (${c.ratingText})` : ""}
                </li>
              ))}
            </ul>
          )}
        </div>

        {renderedBlocks.missing.length > 0 && (
          <div className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <strong>Faltou preencher: {renderedBlocks.missing.map(fieldLabel).join(", ")}.</strong> A(s) frase(s)
            que usava(m) esse(s) campo(s) não entraram na mensagem. Preencha acima (ou edite o texto abaixo à
            mão).
          </div>
        )}

        {blockTexts.length > 1 ? (
          <div className="mb-3 space-y-2">
            <p className="text-[11px] text-neutral-500">
              Mensagem dividida em {blockTexts.length} blocos. Clique em &quot;Abrir WhatsApp com este bloco&quot;
              bloco por bloco: a gente libera o próximo automaticamente depois de ~7s, simulando uma pausa
              natural de digitação (o WhatsApp não deixa um site mandar sozinho, então ainda é 1 clique por
              bloco — só que no ritmo certo). Se preferir, também dá pra copiar e colar manualmente a qualquer
              momento.
            </p>
            {blockTexts.map((blockText, i) => (
              <div key={i} className="rounded-md border border-neutral-200 p-2">
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-400">
                    Bloco {i + 1} de {blockTexts.length}
                  </span>
                  {blockDirty[i] && (
                    <button
                      type="button"
                      onClick={() => handleRestoreBlock(i)}
                      className="text-[10px] text-neutral-400 underline decoration-dotted hover:text-neutral-700"
                    >
                      Restaurar
                    </button>
                  )}
                </div>
                <textarea
                  value={blockText}
                  onChange={(e) => handleBlockChange(i, e.target.value)}
                  rows={3}
                  className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-xs text-neutral-800"
                />
                <div className="mt-1 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={() => handleCopyBlock(i)}
                    className="text-[10px] font-medium text-neutral-700 underline decoration-dotted hover:text-neutral-900"
                  >
                    {copiedBlock === i ? "Copiado!" : "Copiar este bloco"}
                  </button>
                  <button
                    type="button"
                    disabled={!digits || logging || i !== assistantStep || assistantCountdown !== null}
                    onClick={() => handleOpenBlock(i)}
                    className="text-[10px] font-medium text-emerald-700 underline decoration-dotted hover:text-emerald-900 disabled:opacity-40"
                  >
                    {blockButtonLabel(i)}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <>
            <textarea
              value={blockTexts[0] ?? ""}
              onChange={(e) => handleBlockChange(0, e.target.value)}
              rows={9}
              className="mb-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-800"
            />
            {blockDirty[0] && (
              <button
                type="button"
                onClick={() => handleRestoreBlock(0)}
                className="mb-3 text-[11px] text-neutral-400 underline decoration-dotted hover:text-neutral-700"
              >
                Restaurar texto do modelo
              </button>
            )}
          </>
        )}

        <div className="mb-4 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={
              !digits ||
              logging ||
              (blockTexts.length > 1 && (assistantCountdown !== null || assistantStep >= blockTexts.length))
            }
            onClick={handleOpenWhatsapp}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
          >
            {blockTexts.length > 1
              ? assistantStep >= blockTexts.length
                ? "Sequência concluída"
                : assistantCountdown !== null
                ? `Aguarde ${assistantCountdown}s...`
                : `Abrir WhatsApp (bloco ${assistantStep + 1})`
              : "Abrir WhatsApp"}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
          >
            {copied ? "Copiado!" : "Copiar"}
          </button>
          {/* Nos EUA quase ninguém usa WhatsApp: SMS e e-mail são o caminho
              (ver lib/outreach-templates.ts). Só pro canal internacional. */}
          {channel === "internacional" && (
            <>
              <button
                type="button"
                onClick={() => setOutreachChannel("sms")}
                className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
              >
                SMS
              </button>
              <button
                type="button"
                onClick={() => setOutreachChannel("email")}
                className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
              >
                E-mail
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
          >
            Cancelar
          </button>
        </div>

        <label className="mb-1 block text-[10px] font-medium uppercase tracking-wide text-neutral-500">
          Modelo
        </label>
        <select
          value={templateId}
          onChange={(e) => setTemplateId(e.target.value)}
          className="mb-2 w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
        >
          {templatesForChannel.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        <p className="text-[11px] text-neutral-400">
          <strong>{template.label}</strong>: {template.description} O texto acima é editável e vale só para esta
          mensagem.
        </p>
      </div>
      {outreachChannel && (
        // O wrapper segura o clique: sem ele, fechar a janela de SMS/e-mail
        // clicando no fundo também fecharia este composer (o evento sobe pela
        // árvore do React mesmo a janela sendo `fixed`).
        <div onClick={(e) => e.stopPropagation()}>
          <OutreachModal
            lead={lead}
            channel={outreachChannel}
            onClose={() => setOutreachChannel(null)}
            onLogged={onLogged}
          />
        </div>
      )}
    </div>
  );
}
