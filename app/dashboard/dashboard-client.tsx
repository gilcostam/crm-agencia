"use client";

import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  FOLLOWUP_URGENCY_LABELS,
  FollowupUrgency,
  Lead,
  LeadAttachment,
  LeadEvent,
  LeadStatus,
  MEETING_URGENCY_LABELS,
  MeetingUrgency,
  REMARKETING_STAGE_LABELS,
  REMARKETING_STAGE_ORDER,
  RemarketingStage,
  STATUS_LABELS,
  STATUS_ORDER,
  followupUrgency,
  meetingUrgency,
} from "@/lib/types";
import { sanitizePhone } from "@/lib/phone";
import { sanitizeInternationalPhone } from "@/lib/international-phone";
import { defaultTemplateIdForStatus, getTemplate, whatsappChannelForSource } from "@/lib/whatsapp-templates";
import WhatsAppComposerModal from "./_components/WhatsAppComposerModal";
import AgendaSemana from "./_components/AgendaSemana";
import AnotacaoReuniao from "./_components/AnotacaoReuniao";
import { RelatorioLead } from "./_components/RelatorioLead";
import CategoriaEditavel from "./_components/CategoriaEditavel";
import InstagramComposerModal from "./_components/InstagramComposerModal";

/** STATUS_ORDER sem "finalizado": usado só nas colunas do Kanban (ver
 * `groupByRemarketingStage` mais abaixo). Leads finalizados saem de todas as
 * janelas do Kanban (tráfego pago, prospecção ativa, Instagram,
 * internacional) e passam a viver só na janela dedicada
 * (app/dashboard/remarketing), evitando confundir com os leads ainda ativos
 * — pedido explícito ao implementar a sequência de remarketing. O status
 * "finalizado" continua uma opção normal nos seletores de status (o lead
 * entra nessa janela justamente ao ser marcado assim), só não vira mais uma
 * coluna própria no board. */
const BOARD_STATUS_ORDER: LeadStatus[] = STATUS_ORDER.filter((s) => s !== "finalizado");

/** Chave de coluna usada no board da janela de Remarketing: "none" é a
 * coluna de quem ainda não recebeu nenhuma mensagem da sequência (lead com
 * `remarketing_stage: null`), as outras 3 espelham RemarketingStage. Mantido
 * separado de RemarketingStage (que não tem "sem etapa") porque a coluna
 * "nenhuma mensagem enviada" precisa de uma chave própria pra onDrop/
 * onDragOver (ver `groupByRemarketingStage` mais abaixo). */
type RemarketingStageColumnKey = RemarketingStage | "none";

const REMARKETING_STAGE_COLUMNS: { key: RemarketingStageColumnKey; label: string }[] = [
  { key: "none", label: "Nenhuma mensagem enviada" },
  ...REMARKETING_STAGE_ORDER.map((stage) => ({ key: stage, label: REMARKETING_STAGE_LABELS[stage] })),
];

/** Rótulo da próxima mensagem a enviar pro lead, pra deixar visível no card
 * do Kanban (ver lib/whatsapp-templates.ts pra o desenho completo da
 * cadência de 8 contatos). Usa o mesmo cálculo do composer
 * (defaultTemplateIdForStatus), então o card sempre mostra exatamente o
 * modelo que abriria por padrão ao clicar em "Conversar no WhatsApp"/
 * "Conversar no Instagram". Leads com Instagram cadastrado (`lead.instagram`)
 * usam a cadência curta do canal "instagram" (mesmo sinal que decide se o
 * botão "Conversar no Instagram" aparece, ver `lead.instagram &&` mais
 * abaixo), independente da origem (`lead.source`) do lead. Exceção: leads de
 * `source: "internacional"` (EUA/Canadá) checam isso ANTES de olhar pra
 * `lead.instagram` (whatsappChannelForSource já resolve "internacional"
 * direto), pra não sugerir por engano a cadência em português do Instagram
 * pra um lead internacional que também tenha um handle cadastrado. `null`
 * pra status fora da cadência de contato (ex.: Contrato Assinado), onde não
 * faz sentido sugerir uma mensagem fixa. */
function nextMessageLabelForLead(lead: Lead): string | null {
  const channel =
    lead.status === "finalizado"
      ? "remarketing"
      : lead.source === "internacional"
        ? whatsappChannelForSource(lead.source)
        : lead.instagram
          ? "instagram"
          : whatsappChannelForSource(lead.source);
  const templateId = defaultTemplateIdForStatus(lead.status, channel, lead.meeting_datetime, null, lead.updated_at);
  if (templateId === "personalizada") return null;
  return getTemplate(templateId).label;
}

const POLL_INTERVAL_MS = 4000;
const STALE_STATUSES: LeadStatus[] = [
  "novo_lead",
  "primeiro_contato",
  "segundo_contato",
  "terceiro_contato",
  "quarto_contato",
  "quinto_contato",
  "sexto_contato",
  "setimo_contato",
  "reuniao_marcada",
  "no_show",
  "diagnostico_enviado",
];
const STALE_DAYS_THRESHOLD = 3;

function formatDate(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function daysSince(iso: string): number {
  return Math.floor((Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24));
}

function timeAgo(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "agora mesmo";
  if (diffMin < 60) return `há ${diffMin}min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `há ${diffH}h`;
  const diffD = Math.floor(diffH / 24);
  return `há ${diffD}d`;
}

function formatCurrency(value: number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** true se o horário ISO cai no dia de hoje (fuso local do navegador). */
function isToday(iso: string): boolean {
  const d = new Date(iso);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

/** Data de hoje em "yyyy-mm-dd" (fuso local), mesmo formato de
 * `lead.next_followup` — usado pra classificar a urgência do follow-up (ver
 * followupUrgency em lib/types.ts) sem depender de fuso-horário. */
function todayISODate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const FOLLOWUP_BADGE_STYLES: Record<FollowupUrgency, string> = {
  on_time: "bg-emerald-100 text-emerald-700",
  due_today: "bg-yellow-100 text-yellow-800",
  overdue: "bg-red-100 text-red-700",
};

/** Cor do badge "Reunião {data}" no card do Kanban, de acordo com a
 * proximidade calculada por `meetingUrgency` (lib/types.ts) — mesma escala de
 * cores do FOLLOWUP_BADGE_STYLES acima, mas com um 4º nível ("iminente", em
 * laranja) entre o "ainda dá tempo" (âmbar) e o "já passou" (vermelho),
 * porque as próximas 24h em torno da reunião pedem atenção redobrada
 * (janela do lembrete anti-no-show). */
const MEETING_URGENCY_BADGE_STYLES: Record<MeetingUrgency, string> = {
  distante: "bg-amber-100 text-amber-700",
  proxima: "bg-sky-100 text-sky-700",
  iminente: "bg-orange-100 text-orange-700",
  atrasada: "bg-red-100 text-red-700",
};

/** Ordem de exibição das colunas na janela de "Reuniões Marcadas" (ver
 * app/dashboard/reunioes/page.tsx) quando `groupByMeetingUrgency` está
 * ativo — da mais urgente pra mais distante, pra quem abre a tela já ver
 * primeiro quem precisa de atenção agora. */
const MEETING_URGENCY_ORDER: MeetingUrgency[] = ["iminente", "atrasada", "proxima", "distante"];

/** Colunas do quadro de Reuniões. "sem_data" não vem de MeetingUrgency (não é
 * uma faixa de proximidade, é a falta da informação) e vem primeiro de
 * propósito: reunião sem data é o caso mais urgente do quadro, não o menos.
 * Antes de existir esta coluna, esses leads não apareciam em coluna nenhuma. */
type MeetingColumn = MeetingUrgency | "sem_data";
const MEETING_URGENCY_COLUMNS: MeetingColumn[] = ["sem_data", ...MEETING_URGENCY_ORDER];

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Só usado como gate (mostrar/esconder o botão "Conversar no WhatsApp"), o
 * texto da mensagem em si já é decidido pelo composer (ver
 * WhatsAppComposerModal.tsx), então esta função só precisa responder "esse
 * telefone é válido pra abrir o WhatsApp?". Fica atenta à origem do lead:
 * `sanitizePhone` só reconhece telefone brasileiro (12-13 dígitos, prefixo
 * "55"), então um NANP válido de 11 dígitos (EUA/Canadá, ver
 * lib/international-phone.ts) precisa passar por `sanitizeInternationalPhone`
 * em vez disso, senão o botão simplesmente some pra qualquer lead
 * internacional com telefone válido. */
function leadHasWhatsappNumber(lead: { phone: string | null; source: string | null }): boolean {
  const digits =
    lead.source === "internacional" ? sanitizeInternationalPhone(lead.phone) : sanitizePhone(lead.phone);
  return Boolean(digits);
}

function toGoogleCalendarStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
}

function googleCalendarUrl(lead: Lead): string {
  const start = lead.meeting_datetime
    ? new Date(lead.meeting_datetime)
    : new Date(Date.now() + 60 * 60 * 1000);
  const end = new Date(start.getTime() + 60 * 60 * 1000);

  const details = [
    lead.email ? `E-mail: ${lead.email}` : null,
    lead.phone ? `Telefone: ${lead.phone}` : null,
    lead.source ? `Origem: ${lead.source}` : null,
    lead.category ? `Categoria: ${lead.category}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `Reunião com ${lead.full_name || "lead"} — No Limits`,
    dates: `${toGoogleCalendarStamp(start)}/${toGoogleCalendarStamp(end)}`,
    details,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

/** Toca um bip curto via Web Audio API (sem precisar de nenhum arquivo de
 * áudio externo). Se o navegador bloquear autoplay antes da primeira
 * interação do usuário, falha em silêncio — não é crítico. */
function playNotificationSound() {
  try {
    const AudioCtxClass =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxClass) return;
    const ctx = new AudioCtxClass();
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start();
    oscillator.stop(ctx.currentTime + 0.4);
    oscillator.onended = () => ctx.close();
  } catch {
    // autoplay bloqueado ou API indisponível — silencioso
  }
}

function csvEscape(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function exportLeadsToCsv(leads: Lead[]) {
  const headers = [
    "Nome",
    "Telefone",
    "E-mail",
    "Cidade",
    "Categoria",
    "Status",
    "Origem",
    "Valor mensal",
    "Próximo follow-up",
    "Recebido em",
    "Observações",
  ];
  const rows = leads.map((l) => [
    l.full_name ?? "",
    l.phone ?? "",
    l.email ?? "",
    l.city ?? "",
    l.category ?? "",
    STATUS_LABELS[l.status],
    l.source ?? "",
    l.monthly_value !== null ? String(l.monthly_value) : "",
    l.next_followup ?? "",
    formatDate(l.created_at),
    (l.notes ?? "").replace(/\n/g, " "),
  ]);
  const csv = [headers, ...rows].map((r) => r.map((v) => csvEscape(String(v))).join(",")).join("\n");
  // BOM no início ajuda o Excel a reconhecer acentuação em UTF-8 corretamente.
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `leads_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function WhatsAppIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path d="M12.04 2c-5.5 0-9.96 4.46-9.96 9.96 0 1.76.46 3.48 1.34 5L2 22l5.2-1.36a9.94 9.94 0 0 0 4.84 1.23h.01c5.5 0 9.96-4.46 9.96-9.96S17.55 2 12.04 2Zm5.84 14.24c-.25.7-1.45 1.34-2 1.43-.51.08-1.15.11-1.86-.12-.43-.13-.98-.32-1.68-.62-2.96-1.28-4.89-4.26-5.04-4.46-.15-.2-1.2-1.6-1.2-3.05 0-1.45.76-2.16 1.03-2.46.27-.3.59-.37.79-.37.2 0 .4 0 .57.01.18.01.43-.07.67.51.25.6.86 2.07.93 2.22.07.15.12.33.02.53-.1.2-.15.33-.3.5-.15.18-.31.4-.45.54-.15.15-.3.31-.13.61.17.3.76 1.25 1.63 2.02 1.12 1 2.06 1.31 2.36 1.46.3.15.48.13.65-.08.18-.2.75-.87.95-1.17.2-.3.4-.25.67-.15.28.1 1.75.83 2.05 .98.3.15.5.23.57.35.08.13.08.72-.17 1.41Z" />
    </svg>
  );
}

interface LeadDetailModalProps {
  lead: Lead;
  duplicateLeads: Lead[];
  onClose: () => void;
  onUpdateStatus: (id: string, status: LeadStatus) => void;
  onSaveNotes: (id: string, notes: string) => Promise<void>;
  onSaveMeeting: (id: string, meetingIso: string | null) => Promise<void>;
  onSaveMonthlyValue: (id: string, value: number | null) => Promise<void>;
  onSaveNextFollowup: (id: string, date: string | null) => Promise<void>;
  onCategoryChange: (id: string, category: string) => void;
  onMeetingNotesChange: (id: string, notes: string) => void;
  onOpenComposer: (id: string) => void;
  onOpenInstagramComposer: (id: string) => void;
  onSendToProspecting?: (id: string) => void;
}

function Field({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wide text-neutral-400">{label}</dt>
      <dd className="break-words text-neutral-800">{value || "—"}</dd>
    </div>
  );
}

function LeadDetailModal({
  lead,
  duplicateLeads,
  onClose,
  onUpdateStatus,
  onSaveNotes,
  onSaveMeeting,
  onSaveMonthlyValue,
  onSaveNextFollowup,
  onCategoryChange,
  onMeetingNotesChange,
  onOpenComposer,
  onOpenInstagramComposer,
  onSendToProspecting,
}: LeadDetailModalProps) {
  const [notes, setNotes] = useState(lead.notes ?? "");
  const [meetingValue, setMeetingValue] = useState(toDatetimeLocalValue(lead.meeting_datetime));
  const [savingNotes, setSavingNotes] = useState(false);
  const [savingMeeting, setSavingMeeting] = useState(false);
  const [monthlyValue, setMonthlyValue] = useState(
    lead.monthly_value !== null ? String(lead.monthly_value) : ""
  );
  const [savingValue, setSavingValue] = useState(false);
  const [nextFollowup, setNextFollowup] = useState(lead.next_followup ?? "");
  const [savingFollowup, setSavingFollowup] = useState(false);
  const [sendingWhatsapp, setSendingWhatsapp] = useState(false);
  const [whatsappResult, setWhatsappResult] = useState<{ ok: boolean; message: string } | null>(null);

  const [events, setEvents] = useState<LeadEvent[]>([]);
  const [attachments, setAttachments] = useState<LeadAttachment[]>([]);
  const [loadingExtras, setLoadingExtras] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setNotes(lead.notes ?? "");
    setMeetingValue(toDatetimeLocalValue(lead.meeting_datetime));
    setMonthlyValue(lead.monthly_value !== null ? String(lead.monthly_value) : "");
    setNextFollowup(lead.next_followup ?? "");
  }, [lead.id, lead.notes, lead.meeting_datetime, lead.monthly_value, lead.next_followup]);

  useEffect(() => {
    let cancelled = false;
    setLoadingExtras(true);
    Promise.all([
      fetch(`/api/leads/${lead.id}/events`)
        .then((r) => (r.ok ? r.json() : { events: [] }))
        .catch(() => ({ events: [] })),
      fetch(`/api/leads/${lead.id}/attachments`)
        .then((r) => (r.ok ? r.json() : { attachments: [] }))
        .catch(() => ({ attachments: [] })),
    ]).then(([eventsData, attachmentsData]) => {
      if (cancelled) return;
      setEvents(eventsData.events ?? []);
      setAttachments(attachmentsData.attachments ?? []);
      setLoadingExtras(false);
    });
    return () => {
      cancelled = true;
    };
  }, [lead.id]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch(`/api/leads/${lead.id}/attachments`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUploadError(data.error ?? "Erro ao enviar arquivo.");
      } else {
        setAttachments((prev) => [data.attachment, ...prev]);
      }
    } catch {
      setUploadError("Erro de conexão ao enviar arquivo.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleDeleteAttachment(attachmentId: string) {
    setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
    await fetch(`/api/leads/${lead.id}/attachments/${attachmentId}`, { method: "DELETE" });
  }

  async function handleTriggerWhatsapp() {
    setSendingWhatsapp(true);
    setWhatsappResult(null);
    try {
      const res = await fetch(`/api/leads/${lead.id}/whatsapp/trigger`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setWhatsappResult({ ok: false, message: data.error ?? "Erro ao disparar sequência." });
      } else {
        setWhatsappResult({ ok: true, message: "Sequência disparada com sucesso." });
        fetch(`/api/leads/${lead.id}/events`)
          .then((r) => (r.ok ? r.json() : { events: [] }))
          .then((data) => setEvents(data.events ?? []))
          .catch(() => {});
      }
    } catch {
      setWhatsappResult({ ok: false, message: "Erro de conexão ao disparar sequência." });
    } finally {
      setSendingWhatsapp(false);
    }
  }

  const wa = leadHasWhatsappNumber(lead);
  const alreadySentWhatsapp = events.some((e) => e.type === "whatsapp_sent");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h3 className="font-serif text-xl text-neutral-900">
              {lead.full_name || "Sem nome"}
            </h3>
            <p className="text-xs uppercase tracking-wide text-neutral-400">
              {STATUS_LABELS[lead.status]}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-lg leading-none text-neutral-400 hover:text-neutral-900"
            aria-label="Fechar"
          >
            ✕
          </button>
        </div>

        {nextMessageLabelForLead(lead) && (
          <div className="mb-4 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-800">
            ➜ Próxima mensagem a enviar: <strong>{nextMessageLabelForLead(lead)}</strong>
          </div>
        )}

        {duplicateLeads.length > 0 && (
          <div className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            ⚠️ Possível duplicata — o mesmo telefone também aparece em:{" "}
            {duplicateLeads.map((d) => d.full_name || "sem nome").join(", ")}
          </div>
        )}

        {lead.converted_to_client_id && (
          <div className="mb-4 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            ✓ Este lead já foi convertido em cliente automaticamente.{" "}
            <Link href="/dashboard/clientes" className="underline decoration-dotted hover:text-emerald-950">
              Ver na lista de clientes →
            </Link>
          </div>
        )}

        <div className="mb-4 flex flex-wrap gap-2">
          {wa && (
            <button
              type="button"
              onClick={() => onOpenComposer(lead.id)}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-600"
            >
              <WhatsAppIcon />
              Conversar no WhatsApp
            </button>
          )}
          {lead.instagram && (
            <button
              type="button"
              onClick={() => onOpenInstagramComposer(lead.id)}
              className="inline-flex items-center gap-1.5 rounded-md bg-fuchsia-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-fuchsia-700"
            >
              📷 Conversar no Instagram
            </button>
          )}
          {lead.email && (
            <a
              href={`mailto:${lead.email}`}
              className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
            >
              Enviar e-mail
            </a>
          )}
          <a
            href={googleCalendarUrl(lead)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
          >
            Adicionar ao Google Agenda
          </a>
          <RelatorioLead lead={lead} />
          <button
            type="button"
            disabled={sendingWhatsapp || !lead.phone}
            onClick={handleTriggerWhatsapp}
            title={!lead.phone ? "Lead sem telefone cadastrado" : undefined}
            className="inline-flex items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
          >
            {sendingWhatsapp
              ? "Disparando..."
              : alreadySentWhatsapp
                ? "Reenviar sequência WhatsApp"
                : "Disparar sequência WhatsApp"}
          </button>
          {onSendToProspecting && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm("Enviar este lead para a Prospecção Ativa?")) {
                  onSendToProspecting(lead.id);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
            >
              Enviar para Prospecção Ativa
            </button>
          )}
        </div>
        {alreadySentWhatsapp && !whatsappResult && (
          <p className="mb-3 text-xs text-neutral-500">
            ℹ️ Sequência de WhatsApp já foi iniciada para este lead (veja o histórico abaixo).
          </p>
        )}
        {whatsappResult && (
          <p className={`mb-3 text-xs ${whatsappResult.ok ? "text-emerald-700" : "text-red-600"}`}>
            {whatsappResult.message}
          </p>
        )}

        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          <Field label="Telefone" value={lead.phone} />
          <Field label="E-mail" value={lead.email} />
          <Field label="Instagram" value={lead.instagram ? `@${lead.instagram}` : null} />
          <Field label="Cidade" value={lead.city} />
          <div>
            <dt className="text-[10px] uppercase tracking-wide text-neutral-400">Categoria</dt>
            <dd>
              <CategoriaEditavel
                leadId={lead.id}
                value={lead.category}
                onSaved={(category) => onCategoryChange(lead.id, category)}
              />
            </dd>
          </div>
          <Field label="Origem" value={lead.source} />
          <Field label="Recebido em" value={formatDate(lead.created_at)} />
          <Field label="Atualizado em" value={formatDate(lead.updated_at)} />
        </dl>

        <div className="mt-5">
          <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
            Status
          </label>
          <select
            value={lead.status}
            onChange={(e) => onUpdateStatus(lead.id, e.target.value as LeadStatus)}
            className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
          >
            {STATUS_ORDER.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-4">
          <label className="mb-2 block text-xs font-medium uppercase tracking-wide text-neutral-500">
            Linha do tempo de status
          </label>
          <ul className="space-y-1.5 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2.5">
            {STATUS_ORDER.filter(
              (s) => s !== "desqualificado" || Boolean(lead.status_dates?.desqualificado)
            ).map((s) => {
              const date = s === "novo_lead" ? lead.created_at : lead.status_dates?.[s];
              return (
                <li
                  key={s}
                  className={`flex items-center justify-between gap-2 text-xs ${
                    date ? "text-neutral-700" : "text-neutral-300"
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                        date ? "bg-emerald-500" : "bg-neutral-300"
                      }`}
                    />
                    {STATUS_LABELS[s]}
                  </span>
                  <span className="shrink-0">{date ? formatDate(date) : "—"}</span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="mt-4">
          <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
            Reunião agendada
          </label>
          <AgendaSemana
            hint="Toque em um horário livre para preencher a data e a hora, depois clique em Salvar."
            onPick={(slot) => setMeetingValue(toDatetimeLocalValue(slot.iso))}
          />
          <div className="flex flex-wrap gap-2">
            <input
              type="datetime-local"
              value={meetingValue}
              onChange={(e) => setMeetingValue(e.target.value)}
              className="min-w-0 flex-1 rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            />
            <button
              disabled={savingMeeting}
              onClick={async () => {
                setSavingMeeting(true);
                const iso = meetingValue ? new Date(meetingValue).toISOString() : null;
                await onSaveMeeting(lead.id, iso);
                setSavingMeeting(false);
              }}
              className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
            >
              Salvar
            </button>
            {lead.meeting_datetime && (
              <button
                disabled={savingMeeting}
                onClick={async () => {
                  setSavingMeeting(true);
                  setMeetingValue("");
                  await onSaveMeeting(lead.id, null);
                  setSavingMeeting(false);
                }}
                className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100"
              >
                Remover
              </button>
            )}
          </div>
        </div>

        <div className="mt-4">
          <AnotacaoReuniao
            leadId={lead.id}
            value={lead.meeting_notes}
            onSaved={(notes) => onMeetingNotesChange(lead.id, notes)}
          />
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Valor mensal
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                type="number"
                min="0"
                step="0.01"
                placeholder="R$ 0,00"
                value={monthlyValue}
                onChange={(e) => setMonthlyValue(e.target.value)}
                className="min-w-0 flex-1 rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
              />
              <button
                disabled={savingValue}
                onClick={async () => {
                  setSavingValue(true);
                  const parsed = monthlyValue.trim() ? Number(monthlyValue) : null;
                  await onSaveMonthlyValue(lead.id, parsed !== null && !Number.isNaN(parsed) ? parsed : null);
                  setSavingValue(false);
                }}
                className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
              >
                Salvar
              </button>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Próximo follow-up
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                type="date"
                value={nextFollowup}
                onChange={(e) => setNextFollowup(e.target.value)}
                className="min-w-0 flex-1 rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
              />
              <button
                disabled={savingFollowup}
                onClick={async () => {
                  setSavingFollowup(true);
                  await onSaveNextFollowup(lead.id, nextFollowup || null);
                  setSavingFollowup(false);
                }}
                className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
              >
                Salvar
              </button>
            </div>
            <p className="mt-1 text-[10px] text-neutral-400">
              Sugerido automaticamente 48h após 1º/2º/3º contato — editável.
            </p>
          </div>
        </div>

        <div className="mt-4">
          <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
            Observações
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
          />
          <button
            disabled={savingNotes}
            onClick={async () => {
              setSavingNotes(true);
              await onSaveNotes(lead.id, notes);
              setSavingNotes(false);
            }}
            className="mt-2 rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
          >
            Salvar observações
          </button>
        </div>

        <div className="mt-5">
          <label className="mb-2 block text-xs font-medium uppercase tracking-wide text-neutral-500">
            Anexos
          </label>
          <div className="space-y-2">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center justify-between gap-2 rounded border border-neutral-200 px-2 py-1.5 text-xs"
              >
                <a
                  href={att.url ?? "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="truncate text-neutral-700 hover:underline"
                >
                  {att.file_name}
                </a>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-neutral-400">{formatBytes(att.size_bytes)}</span>
                  <button
                    onClick={() => handleDeleteAttachment(att.id)}
                    className="text-red-500 hover:text-red-700"
                  >
                    Remover
                  </button>
                </div>
              </div>
            ))}
            {attachments.length === 0 && !loadingExtras && (
              <p className="text-xs text-neutral-400">Nenhum arquivo anexado.</p>
            )}
          </div>
          <div className="mt-2">
            <input
              ref={fileInputRef}
              type="file"
              onChange={handleUpload}
              disabled={uploading}
              className="text-xs text-neutral-600"
            />
            {uploading && <p className="mt-1 text-[10px] text-neutral-400">Enviando...</p>}
            {uploadError && <p className="mt-1 text-[10px] text-red-600">{uploadError}</p>}
          </div>
        </div>

        <div className="mt-5">
          <label className="mb-2 block text-xs font-medium uppercase tracking-wide text-neutral-500">
            Histórico
          </label>
          {loadingExtras ? (
            <p className="text-xs text-neutral-400">Carregando...</p>
          ) : events.length === 0 ? (
            <p className="text-xs text-neutral-400">Sem eventos registrados ainda.</p>
          ) : (
            <ul className="space-y-2 border-l border-neutral-200 pl-3">
              {events.map((ev) => (
                <li key={ev.id} className="text-xs">
                  <p className="text-neutral-700">{ev.message}</p>
                  <p className="text-[10px] text-neutral-400">{timeAgo(ev.created_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

interface NewLeadModalProps {
  onClose: () => void;
  onCreate: (payload: {
    full_name: string;
    phone: string;
    email: string;
    instagram: string;
    city: string;
    category: string;
    notes: string;
    status: LeadStatus;
    monthly_value: number | null;
  }) => Promise<string | null>;
}

function NewLeadModal({ onClose, onCreate }: NewLeadModalProps) {
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [instagram, setInstagram] = useState("");
  const [city, setCity] = useState("");
  const [category, setCategory] = useState("");
  const [notes, setNotes] = useState("");
  const [status, setStatus] = useState<LeadStatus>("novo_lead");
  const [monthlyValue, setMonthlyValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const parsedValue = monthlyValue.trim() ? Number(monthlyValue) : null;
    const errMsg = await onCreate({
      full_name: fullName,
      phone,
      email,
      instagram,
      city,
      category,
      notes,
      status,
      monthly_value: parsedValue !== null && !Number.isNaN(parsedValue) ? parsedValue : null,
    });
    setSaving(false);
    if (errMsg) {
      setError(errMsg);
    } else {
      onClose();
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between">
          <h3 className="font-serif text-xl text-neutral-900">Novo lead</h3>
          <button
            type="button"
            onClick={onClose}
            className="text-lg leading-none text-neutral-400 hover:text-neutral-900"
            aria-label="Fechar"
          >
            ✕
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Nome *
            </label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
              autoFocus
              className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Telefone
            </label>
            <input
              type="text"
              placeholder="(11) 91234-5678"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              E-mail
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Instagram
            </label>
            <input
              type="text"
              placeholder="@handle ou link do perfil"
              value={instagram}
              onChange={(e) => setInstagram(e.target.value)}
              className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
                Cidade
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
                Categoria
              </label>
              <input
                type="text"
                placeholder="Ex.: Restaurante"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Status
            </label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as LeadStatus)}
              className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            >
              {STATUS_ORDER.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Valor mensal
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              placeholder="R$ 0,00"
              value={monthlyValue}
              onChange={(e) => setMonthlyValue(e.target.value)}
              className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
              Observações
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
            />
          </div>
        </div>

        {error && <p className="mt-3 text-xs text-red-600">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-neutral-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
          >
            {saving ? "Salvando..." : "Cadastrar lead"}
          </button>
        </div>
      </form>
    </div>
  );
}

interface InstagramImportModalProps {
  onClose: () => void;
  onSubmit: (text: string) => Promise<void>;
  submitting: boolean;
}

/** Import em lote de leads de Instagram — cola-se um perfil por linha (URL
 * ou @handle, opcionalmente seguido de ";nome;categoria;cidade"). Mesma
 * ideia do upload de CSV do TNG, mas em texto colado porque não existe um
 * "export" de arquivo do Instagram — a lista normalmente vem de perfis
 * encontrados manualmente. */
function InstagramImportModal({ onClose, onSubmit, submitting }: InstagramImportModalProps) {
  const [text, setText] = useState("");

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between">
          <h3 className="font-serif text-xl text-neutral-900">Importar leads do Instagram</h3>
          <button
            onClick={onClose}
            className="text-lg leading-none text-neutral-400 hover:text-neutral-900"
            aria-label="Fechar"
          >
            ✕
          </button>
        </div>

        <p className="mb-3 text-xs text-neutral-500">
          Cole uma URL ou @handle do Instagram por linha. Opcionalmente, acrescente nome,
          categoria e cidade separados por ponto e vírgula. Se a lista já estiver numa
          planilha, use o botão "Importar planilha do Instagram" no lugar deste.
        </p>
        <pre className="mb-3 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-[11px] text-neutral-500">
          https://www.instagram.com/fulano/;Fulano da Silva;Odontologia;Catanduva{"\n"}
          @fulana.consultorio;;Estética
        </pre>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={8}
          placeholder="Cole os perfis aqui, um por linha..."
          className="w-full rounded border border-neutral-200 bg-white px-2 py-1.5 text-sm text-neutral-700"
        />

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={submitting || !text.trim()}
            onClick={() => onSubmit(text)}
            className="rounded-md bg-neutral-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
          >
            {submitting ? "Importando..." : "Importar"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function DashboardClient({
  initialLeads,
  title = "Leads",
  pollQuery = "",
  enableTngImport = false,
  enableInstagramImport = false,
  enableInstagramSheetImport = false,
  enableInternationalSheetImport = false,
  enableSendToProspecting = false,
  defaultLeadSource,
  groupByMeetingUrgency = false,
  groupByRemarketingStage = false,
  confirmacoes,
}: {
  initialLeads: Lead[];
  /** Título exibido no cabeçalho da página (ex.: "Prospecção Ativa" na tela
   * de prospecção, ver app/dashboard/prospeccao/page.tsx). Default "Leads". */
  title?: string;
  /** Query string extra anexada ao polling `GET /api/leads` (ex.:
   * "source=tng_prospeccao,prospeccao" ou "excludeSource=..."), pra manter o
   * recorte de leads consistente com o que o server component já carregou em
   * `initialLeads` — sem isso, o polling a cada poucos segundos substituiria
   * o recorte filtrado pela lista completa de leads. */
  pollQuery?: string;
  /** Mostra o botão "Importar CSV do TNG Pesquisa" no toolbar — só faz
   * sentido na tela de Prospecção Ativa (ver app/dashboard/prospeccao/page.tsx). */
  enableTngImport?: boolean;
  /** Mostra o botão "Importar leads do Instagram" (colar texto, um perfil
   * por linha) no toolbar — mesmo critério do enableTngImport, só na tela de
   * Prospecção Ativa. */
  enableInstagramImport?: boolean;
  /** Mostra o botão "Importar planilha do Instagram" (upload de CSV) no
   * toolbar — alternativa ao enableInstagramImport pra quem já tem a lista
   * de perfis numa planilha, mesmo critério de tela. */
  enableInstagramSheetImport?: boolean;
  /** Mostra o botão "Import spreadsheet" (upload de CSV) da tela de
   * Prospecção EUA/Canadá — mesmo mecanismo do enableInstagramSheetImport,
   * mas chamando /api/leads/import-international-sheet (ver
   * lib/international-sheet-import.ts). */
  enableInternationalSheetImport?: boolean;
  /** Mostra o botão "Enviar para Prospecção Ativa" no modal de detalhe do
   * lead — só faz sentido na tela de "Leads" (app/dashboard/page.tsx, tráfego
   * pago/Trello), que é de onde um lead pode precisar migrar pra fora do
   * fluxo de tráfego pago e entrar no funil de prospecção ativa (mesmo
   * `source: "prospeccao"` usado pelo cadastro manual, ver
   * app/api/leads/route.ts). */
  enableSendToProspecting?: boolean;
  /** `source` a marcar automaticamente em todo lead criado via "+ Novo lead"
   * nesta tela (ver createLead abaixo). Sem isso, um cadastro manual feito
   * dentro da tela de Prospecção EUA/Canadá cairia em "manual" e sumiria do
   * filtro dessa tela (e dos modelos em inglês) assim que a página recarregar. */
  defaultLeadSource?: string;
  /** Troca o agrupamento em colunas de "por status" (STATUS_ORDER, o padrão)
   * pra "por proximidade da reunião" (MEETING_URGENCY_ORDER, ver
   * meetingUrgency em lib/types.ts) — usado só na janela de "Reuniões
   * Marcadas" (app/dashboard/reunioes/page.tsx), onde todo lead já está em
   * `status: "reuniao_marcada"`, então colunas por status não separariam
   * nada; colunas por urgência é que mostram quem precisa de atenção agora. */
  groupByMeetingUrgency?: boolean;
  /** Troca o agrupamento em colunas de "por status" (STATUS_ORDER, o padrão)
   * pra "por etapa de remarketing" (REMARKETING_STAGE_COLUMNS: nenhuma
   * mensagem / 1ª / 2ª / 3ª) — usado só na janela de "Remarketing"
   * (app/dashboard/remarketing/page.tsx), onde todo lead já está em
   * `status: "finalizado"` (ver BOARD_STATUS_ORDER, que nem renderiza coluna
   * pra esse status nas outras janelas), então colunas por status não
   * separariam nada; colunas por etapa é que deixam arrastar o card conforme
   * cada mensagem da sequência é enviada manualmente. Dentro de cada coluna
   * os cards ficam ordenados do mais antigo (created_at) pro mais novo, pra
   * priorizar quem está esfriando há mais tempo. Tem prioridade sobre
   * groupByMeetingUrgency, mas as duas nunca são usadas juntas na prática
   * (cada janela liga só uma). */
  groupByRemarketingStage?: boolean;
  /** Por lead, quando a última mensagem de confirmação de reunião foi enviada
   * (ver CONFIRMACAO_LABELS em lib/whatsapp-templates e a consulta em
   * app/dashboard/reunioes/page.tsx). Só a janela de Reuniões passa isso.
   *
   * Serve pra responder, no card, a pergunta que mais separa quem comparece
   * de quem falta: este lead foi lembrado? Nas 41 reuniões da base, as
   * confirmadas deram 18% de no-show e as não confirmadas 58%. A informação
   * existia na timeline desde sempre, mas só abrindo lead por lead, então
   * não havia como "faltam 4 confirmações" virar tarefa. */
  confirmacoes?: Record<string, string>;
}) {
  const [leads, setLeads] = useState<Lead[]>(initialLeads);
  const [lastUpdate, setLastUpdate] = useState<Date>(new Date());
  const knownIds = useRef<Set<string>>(new Set(initialLeads.map((l) => l.id)));
  const [flashIds, setFlashIds] = useState<Set<string>>(new Set());
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [composerLeadId, setComposerLeadId] = useState<string | null>(null);

  /** Lead que a usuária tentou dar como perdido sem nenhum contato
   * registrado — a confirmação fica pendente aqui até ela decidir (ver
   * updateStatus e a travessa em app/api/leads/[id]/route.ts). */
  const [perdaSemContato, setPerdaSemContato] = useState<{
    leadId: string;
    leadName: string;
    status: LeadStatus;
  } | null>(null);

  /** Lead que a usuária tentou mover para "Reunião Marcada" sem data e hora
   * — a pergunta fica pendente aqui até ela preencher ou dispensar (ver
   * updateStatus e a travessa em app/api/leads/[id]/route.ts). */
  const [reuniaoSemData, setReuniaoSemData] = useState<{
    leadId: string;
    leadName: string;
    status: LeadStatus;
  } | null>(null);
  /** Valor do campo datetime-local da pergunta acima. */
  const [dataReuniaoInput, setDataReuniaoInput] = useState("");
  const [instagramComposerLeadId, setInstagramComposerLeadId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [followupFilter, setFollowupFilter] = useState<"all" | FollowupUrgency>("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [dragOverStatus, setDragOverStatus] = useState<LeadStatus | null>(null);
  const [dragOverRemarketingStage, setDragOverRemarketingStage] =
    useState<RemarketingStageColumnKey | null>(null);
  const [showNewLeadModal, setShowNewLeadModal] = useState(false);
  const [conversionNotice, setConversionNotice] = useState<{ leadName: string } | null>(null);
  const [importingTng, setImportingTng] = useState(false);
  const [tngImportError, setTngImportError] = useState<string | null>(null);
  const [tngImportResult, setTngImportResult] = useState<{
    totalRows: number;
    skippedNoPhone: number;
    mergedCount: number;
    imported: number;
    alreadyExisted?: number;
  } | null>(null);
  const tngFileInputRef = useRef<HTMLInputElement>(null);
  const [showInstagramImportModal, setShowInstagramImportModal] = useState(false);
  const [importingInstagram, setImportingInstagram] = useState(false);
  const [instagramImportError, setInstagramImportError] = useState<string | null>(null);
  const [instagramImportResult, setInstagramImportResult] = useState<{
    totalLines: number;
    skippedInvalid: number;
    mergedCount: number;
    imported: number;
    alreadyExisted?: number;
  } | null>(null);
  const instagramSheetFileInputRef = useRef<HTMLInputElement>(null);
  const [importingInstagramSheet, setImportingInstagramSheet] = useState(false);
  const [instagramSheetImportError, setInstagramSheetImportError] = useState<string | null>(null);
  const [instagramSheetImportResult, setInstagramSheetImportResult] = useState<{
    totalRows: number;
    skippedInvalid: number;
    mergedCount: number;
    imported: number;
    alreadyExisted?: number;
  } | null>(null);
  const internationalSheetFileInputRef = useRef<HTMLInputElement>(null);
  const [importingInternationalSheet, setImportingInternationalSheet] = useState(false);
  const [internationalSheetImportError, setInternationalSheetImportError] = useState<string | null>(null);
  const [internationalSheetImportResult, setInternationalSheetImportResult] = useState<{
    totalRows: number;
    skippedInvalid: number;
    mergedCount: number;
    imported: number;
    alreadyExisted?: number;
  } | null>(null);
  // Controla quais lembretes já notificamos nesta sessão, pra não repetir
  // a cada ciclo de polling (4s) enquanto a aba fica aberta. Pré-populado
  // com o estado já existente ao abrir a página — os selos visuais no
  // quadro já cobrem isso; a notificação é só pra mudanças em tempo real.
  const notifiedMeetingIds = useRef<Set<string>>(
    new Set(
      initialLeads
        .filter((l) => {
          if (!l.meeting_datetime) return false;
          const diffMs = new Date(l.meeting_datetime).getTime() - Date.now();
          return !(diffMs > 0 && diffMs <= 30 * 60 * 1000);
        })
        .map((l) => l.id)
    )
  );
  const notifiedStaleIds = useRef<Set<string>>(
    new Set(
      initialLeads
        .filter(
          (l) =>
            STALE_STATUSES.includes(l.status) && daysSince(l.updated_at) >= STALE_DAYS_THRESHOLD
        )
        .map((l) => l.id)
    )
  );

  useEffect(() => {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const url = pollQuery ? `/api/leads?${pollQuery}` : "/api/leads";
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      const newLeads: Lead[] = data.leads ?? [];

      const freshlyArrived = newLeads.filter((l) => !knownIds.current.has(l.id));
      if (freshlyArrived.length > 0) {
        setFlashIds(new Set(freshlyArrived.map((l) => l.id)));
        setTimeout(() => setFlashIds(new Set()), 3000);
        playNotificationSound();
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          const notifTitle =
            freshlyArrived.length === 1
              ? `Novo lead: ${freshlyArrived[0].full_name || "sem nome"}`
              : `${freshlyArrived.length} novos leads`;
          new Notification(notifTitle, { body: "Clique pra abrir o CRM" });
        }
      }
      knownIds.current = new Set(newLeads.map((l) => l.id));

      // Lembrete proativo: reunião chegando nos próximos 30min (avisa uma
      // única vez por lead enquanto a aba ficar aberta).
      const now = Date.now();
      for (const l of newLeads) {
        if (!l.meeting_datetime || notifiedMeetingIds.current.has(l.id)) continue;
        const diffMs = new Date(l.meeting_datetime).getTime() - now;
        if (diffMs > 0 && diffMs <= 30 * 60 * 1000) {
          notifiedMeetingIds.current.add(l.id);
          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
            new Notification(`Reunião em breve: ${l.full_name || "lead"}`, {
              body: `Às ${new Date(l.meeting_datetime).toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
              })}`,
            });
          }
        }
      }

      // Lembrete proativo: lead que acabou de cruzar o limite de "parado
      // sem contato" (avisa uma única vez, não a cada poll).
      for (const l of newLeads) {
        if (notifiedStaleIds.current.has(l.id)) continue;
        const isStale =
          STALE_STATUSES.includes(l.status) && daysSince(l.updated_at) >= STALE_DAYS_THRESHOLD;
        if (isStale) {
          notifiedStaleIds.current.add(l.id);
          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
            new Notification(`Lead parado: ${l.full_name || "sem nome"}`, {
              body: `Sem contato há ${daysSince(l.updated_at)} dias`,
            });
          }
        }
      }

      setLeads(newLeads);
      setLastUpdate(new Date());
    } catch {
      // silencioso: próxima tentativa de polling resolve
    }
  }, [pollQuery]);

  useEffect(() => {
    const interval = setInterval(refresh, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [refresh]);

  useEffect(() => {
    if (!conversionNotice) return;
    const timeout = setTimeout(() => setConversionNotice(null), 12000);
    return () => clearTimeout(timeout);
  }, [conversionNotice]);

  useEffect(() => {
    if (!tngImportResult && !tngImportError) return;
    const timeout = setTimeout(() => {
      setTngImportResult(null);
      setTngImportError(null);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [tngImportResult, tngImportError]);

  useEffect(() => {
    if (!instagramImportResult && !instagramImportError) return;
    const timeout = setTimeout(() => {
      setInstagramImportResult(null);
      setInstagramImportError(null);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [instagramImportResult, instagramImportError]);

  useEffect(() => {
    if (!instagramSheetImportResult && !instagramSheetImportError) return;
    const timeout = setTimeout(() => {
      setInstagramSheetImportResult(null);
      setInstagramSheetImportError(null);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [instagramSheetImportResult, instagramSheetImportError]);

  useEffect(() => {
    if (!internationalSheetImportResult && !internationalSheetImportError) return;
    const timeout = setTimeout(() => {
      setInternationalSheetImportResult(null);
      setInternationalSheetImportError(null);
    }, 15000);
    return () => clearTimeout(timeout);
  }, [internationalSheetImportResult, internationalSheetImportError]);

  async function handleInstagramImportSubmit(text: string) {
    setImportingInstagram(true);
    setInstagramImportError(null);
    setInstagramImportResult(null);

    try {
      const res = await fetch("/api/leads/import-instagram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data) {
        setInstagramImportError(data?.error || "Erro ao importar os perfis.");
      } else {
        setInstagramImportResult(data);
        setShowInstagramImportModal(false);
        await refresh();
      }
    } catch {
      setInstagramImportError("Erro de conexão ao importar os perfis.");
    } finally {
      setImportingInstagram(false);
    }
  }

  async function handleTngCsvChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportingTng(true);
    setTngImportError(null);
    setTngImportResult(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/leads/import-tng", { method: "POST", body: formData });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data) {
        setTngImportError(data?.error || "Erro ao importar o CSV.");
      } else {
        setTngImportResult(data);
        await refresh();
      }
    } catch {
      setTngImportError("Erro de conexão ao importar o CSV.");
    } finally {
      setImportingTng(false);
      if (tngFileInputRef.current) tngFileInputRef.current.value = "";
    }
  }

  async function handleInstagramSheetCsvChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportingInstagramSheet(true);
    setInstagramSheetImportError(null);
    setInstagramSheetImportResult(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/leads/import-instagram-sheet", { method: "POST", body: formData });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data) {
        setInstagramSheetImportError(data?.error || "Erro ao importar a planilha.");
      } else {
        setInstagramSheetImportResult(data);
        await refresh();
      }
    } catch {
      setInstagramSheetImportError("Erro de conexão ao importar a planilha.");
    } finally {
      setImportingInstagramSheet(false);
      if (instagramSheetFileInputRef.current) instagramSheetFileInputRef.current.value = "";
    }
  }

  async function handleInternationalSheetCsvChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportingInternationalSheet(true);
    setInternationalSheetImportError(null);
    setInternationalSheetImportResult(null);

    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/leads/import-international-sheet", { method: "POST", body: formData });
      const data = await res.json().catch(() => null);

      if (!res.ok || !data) {
        setInternationalSheetImportError(data?.error || "Erro ao importar a planilha.");
      } else {
        setInternationalSheetImportResult(data);
        await refresh();
      }
    } catch {
      setInternationalSheetImportError("Erro de conexão ao importar a planilha.");
    } finally {
      setImportingInternationalSheet(false);
      if (internationalSheetFileInputRef.current) internationalSheetFileInputRef.current.value = "";
    }
  }

  /** Muda o status de um lead.
   *
   * `extra` leva as confirmações das travessas do backend (ver
   * app/api/leads/[id]/route.ts). O desenho é sempre o mesmo: o backend
   * devolve 409, a mudança é desfeita na tela e volta como pergunta, e a
   * resposta dela reenvia a MESMA mudança com a confirmação em anexo. */
  async function updateStatus(
    id: string,
    status: LeadStatus,
    extra?: {
      confirmar_sem_contato?: boolean;
      confirmar_sem_data?: boolean;
      meeting_datetime?: string | null;
    }
  ) {
    const previousLead = leads.find((l) => l.id === id);
    setLeads((prev) =>
      prev.map((l) =>
        l.id === id
          ? {
              ...l,
              status,
              ...(extra?.meeting_datetime !== undefined
                ? { meeting_datetime: extra.meeting_datetime }
                : {}),
            }
          : l
      )
    );
    const res = await fetch(`/api/leads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, ...extra }),
    });
    const data = await res.json().catch(() => ({}));

    /** Devolve o lead ao estado anterior inteiro, e não só ao status: a
     * mudança otimista pode ter mexido na data da reunião também. */
    const desfazerNaTela = () => {
      if (previousLead) {
        setLeads((prev) => prev.map((l) => (l.id === id ? previousLead : l)));
      }
    };

    /* O backend recusa dar um lead como perdido quando ele nunca recebeu um
     * contato registrado (ver a travessa em app/api/leads/[id]/route.ts).
     * Aqui desfazemos o arrasto otimista e abrimos a confirmação, que é o
     * ponto todo: a perda sem contato pode acontecer, mas não em silêncio. */
    if (res.status === 409 && data?.code === "perda_sem_contato") {
      desfazerNaTela();
      setPerdaSemContato({
        leadId: id,
        leadName: previousLead?.full_name || "este lead",
        status,
      });
      return;
    }

    /* Mesma ideia ao entrar em "Reunião Marcada" sem data e hora: aqui a
     * pergunta já vem com o campo da data, porque na maioria das vezes a
     * resposta certa não é confirmar, é preencher. */
    if (res.status === 409 && data?.code === "reuniao_sem_data") {
      desfazerNaTela();
      setDataReuniaoInput("");
      setReuniaoSemData({
        leadId: id,
        leadName: previousLead?.full_name || "este lead",
        status,
      });
      return;
    }

    // Ao entrar em "Contrato Assinado", o backend converte o lead em cliente
    // automaticamente (ver app/api/leads/[id]/route.ts) — aqui só exibimos o
    // aviso quando a conversão de fato aconteceu nesta chamada.
    if (
      res.ok &&
      status === "contrato_assinado" &&
      previousLead &&
      !previousLead.converted_to_client_id &&
      data.lead?.converted_to_client_id
    ) {
      setConversionNotice({ leadName: previousLead.full_name || "Lead" });
    }

    refresh();
  }

  /** Marca manualmente em qual mensagem da sequência de remarketing (ver
   * channel "remarketing" em lib/whatsapp-templates.ts) o lead está —
   * nunca avançado automaticamente ao enviar uma mensagem, só quando a
   * vendedora troca no seletor do card (ela quer controlar isso na mão). */
  async function updateRemarketingStage(id: string, stage: RemarketingStage | null) {
    setLeads((prev) =>
      prev.map((l) => (l.id === id ? { ...l, remarketing_stage: stage } : l))
    );
    await fetch(`/api/leads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ remarketing_stage: stage }),
    });
    refresh();
  }

  /** Move um lead de tráfego pago/Trello (tela de "Leads") pra prospecção
   * ativa, mudando seu `source` pra "prospeccao" (ver whitelist em
   * app/api/leads/[id]/route.ts). Remove o lead da lista local na hora —
   * ele deixa de pertencer ao recorte desta tela — e fecha o modal, já que
   * ele não existe mais aqui. */
  async function sendToProspecting(id: string) {
    setLeads((prev) => prev.filter((l) => l.id !== id));
    setSelectedLeadId(null);
    await fetch(`/api/leads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "prospeccao" }),
    });
    refresh();
  }

  async function saveNotes(id: string, notes: string) {
    setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, notes } : l)));
    await fetch(`/api/leads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes }),
    });
    refresh();
  }

  /** A gravação já foi feita pelo campo de anotação (PATCH); aqui só atualiza
   * a tela. */
  function changeMeetingNotes(id: string, notes: string) {
    setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, meeting_notes: notes || null } : l)));
  }

  async function saveMeeting(id: string, meetingIso: string | null) {
    setLeads((prev) =>
      prev.map((l) => (l.id === id ? { ...l, meeting_datetime: meetingIso } : l))
    );
    await fetch(`/api/leads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ meeting_datetime: meetingIso }),
    });
    refresh();
  }

  async function saveMonthlyValue(id: string, value: number | null) {
    setLeads((prev) =>
      prev.map((l) => (l.id === id ? { ...l, monthly_value: value } : l))
    );
    await fetch(`/api/leads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monthly_value: value }),
    });
    refresh();
  }

  /** A gravação já foi feita pelo campo de categoria (PATCH); aqui só
   * atualiza a tela e limpa o resultado antigo da busca de concorrentes, que
   * era da categoria anterior. */
  function changeCategory(id: string, category: string) {
    setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, category } : l)));
    setCompetitorPanels((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  async function saveNextFollowup(id: string, date: string | null) {
    setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, next_followup: date } : l)));
    await fetch(`/api/leads/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ next_followup: date }),
    });
    refresh();
  }

  async function createLead(payload: {
    full_name: string;
    phone: string;
    email: string;
    instagram: string;
    city: string;
    category: string;
    notes: string;
    status: LeadStatus;
    monthly_value: number | null;
  }): Promise<string | null> {
    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // `defaultLeadSource` marca "+ Novo lead" desta tela com o `source`
        // certo (ex.: "internacional" na Prospecção EUA/Canadá), pra não cair
        // em "manual" e sumir do filtro/templates dessa tela (ver whitelist
        // de override em app/api/leads/route.ts).
        body: JSON.stringify(defaultLeadSource ? { ...payload, source: defaultLeadSource } : payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        return data.error ?? "Erro ao cadastrar lead.";
      }
      knownIds.current.add(data.lead.id);
      setLeads((prev) => [data.lead, ...prev]);
      return null;
    } catch {
      return "Erro de conexão ao cadastrar lead.";
    }
  }

  const sources = useMemo(() => {
    const set = new Set<string>();
    for (const l of leads) if (l.source) set.add(l.source);
    return Array.from(set).sort();
  }, [leads]);

  // Limites do período em horário local, incluindo o dia inteiro de "até"
  // (23:59:59.999) pra não cortar leads criados durante o próprio dia final.
  const dateFromMs = useMemo(() => {
    if (!dateFrom) return null;
    const d = new Date(`${dateFrom}T00:00:00`);
    return d.getTime();
  }, [dateFrom]);
  const dateToMs = useMemo(() => {
    if (!dateTo) return null;
    const d = new Date(`${dateTo}T23:59:59.999`);
    return d.getTime();
  }, [dateTo]);

  // Recalculado a cada render (não por useMemo): é uma string barata de
  // montar, e precisa acompanhar o dia real mesmo se a aba do CRM ficar
  // aberta passando da meia-noite (o polling de 4s já força re-render com
  // frequência de sobra pra isso acontecer sem esperar F5).
  const today = todayISODate();

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (sourceFilter !== "all" && l.source !== sourceFilter) return false;
      if (followupFilter !== "all" && followupUrgency(l.next_followup, today) !== followupFilter) {
        return false;
      }
      if (dateFromMs !== null || dateToMs !== null) {
        const createdMs = new Date(l.created_at).getTime();
        if (dateFromMs !== null && createdMs < dateFromMs) return false;
        if (dateToMs !== null && createdMs > dateToMs) return false;
      }
      if (!q) return true;
      const haystack = [l.full_name, l.phone, l.email, l.instagram, l.city, l.category]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [leads, search, sourceFilter, followupFilter, today, dateFromMs, dateToMs]);

  // Agrupa leads pelo telefone normalizado, pra sinalizar possíveis duplicatas.
  const phoneGroups = useMemo(() => {
    const map = new Map<string, Lead[]>();
    for (const l of leads) {
      const key = sanitizePhone(l.phone);
      if (!key) continue;
      const arr = map.get(key) ?? [];
      arr.push(l);
      map.set(key, arr);
    }
    return map;
  }, [leads]);

  function duplicatesOf(lead: Lead): Lead[] {
    const key = sanitizePhone(lead.phone);
    if (!key) return [];
    return (phoneGroups.get(key) ?? []).filter((d) => d.id !== lead.id);
  }

  // Busca de concorrentes direto no card do lead (coluna "Novo Lead"), sem
  // precisar abrir o composer de WhatsApp. Mesmo endpoint usado lá
  // (GET /api/leads/[id]/competitors, ver lib/serper.ts), só que aqui o
  // resultado só é exibido de forma compacta no próprio card — não alimenta
  // nenhum campo de modelo de mensagem (isso continua exclusivo do
  // WhatsAppComposerModal).
  const [competitorPanels, setCompetitorPanels] = useState<
    Record<
      string,
      {
        searching: boolean;
        error: string | null;
        topName: string | null;
        topRating: string | null;
        hasProfile: boolean | null;
        profileNote: string | null;
        siteNote: string | null;
      }
    >
  >({});

  // Leads do formulário novo do Meta chegam sem categoria (o formulário não
  // pergunta a especialidade). O card então mostra um campo para digitar a
  // categoria, que é gravada no lead e já dispara a busca de concorrentes.
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, string>>({});

  async function saveCategoryAndSearch(lead: Lead) {
    const category = (categoryDrafts[lead.id] ?? "").trim();
    if (!category) return;
    const res = await fetch(`/api/leads/${lead.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category }),
    });
    if (!res.ok) {
      setCompetitorPanels((prev) => ({
        ...prev,
        [lead.id]: {
          searching: false,
          error: "Não foi possível salvar a categoria. Tente de novo.",
          topName: null,
          topRating: null,
          hasProfile: null,
          profileNote: null,
          siteNote: null,
        },
      }));
      return;
    }
    setLeads((prev) => prev.map((l) => (l.id === lead.id ? { ...l, category } : l)));
    await searchCompetitorsForLead({ ...lead, category });
  }

  async function searchCompetitorsForLead(lead: Lead) {
    setCompetitorPanels((prev) => ({
      ...prev,
      [lead.id]: {
        searching: true,
        error: null,
        topName: null,
        topRating: null,
        hasProfile: null,
        profileNote: null,
        siteNote: null,
      },
    }));
    try {
      const res = await fetch(`/api/leads/${lead.id}/competitors`);
      const data = await res.json();
      if (!res.ok) {
        setCompetitorPanels((prev) => ({
          ...prev,
          [lead.id]: {
            searching: false,
            error: data.error ?? "Não foi possível buscar concorrentes.",
            topName: null,
            topRating: null,
            hasProfile: null,
            profileNote: null,
            siteNote: null,
          },
        }));
        return;
      }

      // Tom positivo quando o lead já tem perfil (só falta otimizar), e
      // aviso genérico (sem revelar o quê) quando falta perfil ou site —
      // mesmo padrão de linguagem usado no composer de WhatsApp, pensado
      // pra gerar curiosidade em vez de soar como crítica.
      const hasProfile: boolean | null = data.leadProfile ? Boolean(data.leadProfile.hasProfile) : null;
      const profileNote: string | null = data.leadProfile
        ? data.leadProfile.hasProfile
          ? `✅ Já tem perfil no Google (${data.leadProfile.ratingText ?? "sem nota/avaliações"}) — já tem a base pra ranquear, falta otimizar.`
          : "⚠️ Ponto de atenção: sem perfil no Google ainda."
        : null;
      const siteNote: string | null =
        data.leadProfile && data.leadProfile.hasWebsite === false
          ? "⚠️ Ponto de atenção: não encontramos site."
          : null;

      setCompetitorPanels((prev) => ({
        ...prev,
        [lead.id]: {
          searching: false,
          error: data.topCompetitorName ? null : "Nenhum concorrente encontrado pra essa categoria/cidade.",
          topName: data.topCompetitorName ?? null,
          topRating: data.topCompetitorRatingText ?? null,
          hasProfile,
          profileNote,
          siteNote,
        },
      }));
    } catch {
      setCompetitorPanels((prev) => ({
        ...prev,
        [lead.id]: {
          searching: false,
          error: "Erro de conexão ao buscar concorrentes.",
          topName: null,
          topRating: null,
          hasProfile: null,
          profileNote: null,
          siteNote: null,
        },
      }));
    }
  }

  // Lembrete visível de reuniões marcadas pra hoje, ordenadas por horário —
  // não depende de permissão de notificação do navegador.
  const todaysMeetings = useMemo(() => {
    return leads
      .filter((l) => l.meeting_datetime && isToday(l.meeting_datetime))
      .sort(
        (a, b) =>
          new Date(a.meeting_datetime as string).getTime() -
          new Date(b.meeting_datetime as string).getTime()
      );
  }, [leads]);

  /* Reuniões que acontecem nas próximas 48h e ainda não receberam nenhuma
     mensagem de confirmação.
   *
   * 48h e não 24h porque a confirmação que funciona sai na véspera: no dia
   * da reunião o lead já organizou a agenda dele e a mensagem vira aviso, não
   * combinação. Reunião já vencida fica de fora, porque ali o assunto não é
   * mais confirmar e sim retomar (ver retomada_reuniao_perdida).
   *
   * Só existe na janela de Reuniões, que é a única que recebe `confirmacoes`. */
  const confirmacoesPendentes = useMemo(() => {
    if (!confirmacoes) return [];
    const agora = Date.now();
    return leads
      .filter((l) => {
        if (!l.meeting_datetime || confirmacoes[l.id]) return false;
        const h = (new Date(l.meeting_datetime).getTime() - agora) / 36e5;
        return h >= 0 && h <= 48;
      })
      .sort(
        (a, b) =>
          new Date(a.meeting_datetime as string).getTime() -
          new Date(b.meeting_datetime as string).getTime()
      );
  }, [leads, confirmacoes]);

  const selectedLead = leads.find((l) => l.id === selectedLeadId) ?? null;
  const composerLead = leads.find((l) => l.id === composerLeadId) ?? null;
  const instagramComposerLead = leads.find((l) => l.id === instagramComposerLeadId) ?? null;

  // Card do lead, reaproveitado tanto no agrupamento padrão por status
  // (STATUS_ORDER) quanto no agrupamento por proximidade de reunião
  // (MEETING_URGENCY_ORDER, ver groupByMeetingUrgency) — o card em si nunca
  // muda entre os dois modos, só a coluna em que ele aparece.
  function renderLeadCard(lead: Lead) {
    const wa = leadHasWhatsappNumber(lead);
    const stale =
      STALE_STATUSES.includes(lead.status) &&
      daysSince(lead.updated_at) >= STALE_DAYS_THRESHOLD;
    const duplicates = duplicatesOf(lead);
    const nextMessage = nextMessageLabelForLead(lead);
    return (
      <div
        key={lead.id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", lead.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onClick={() => setSelectedLeadId(lead.id)}
        className={`cursor-grab rounded-md border border-neutral-200 p-3 transition active:cursor-grabbing ${
          flashIds.has(lead.id)
            ? "border-emerald-400 bg-emerald-50"
            : "bg-neutral-50 hover:bg-neutral-100"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-medium text-neutral-900">
            {lead.full_name || "Sem nome"}
          </p>
          <div className="flex shrink-0 gap-1">
            {wa && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setComposerLeadId(lead.id);
                }}
                title="Conversar no WhatsApp"
                className="shrink-0 rounded-full bg-emerald-500 p-1.5 text-white hover:bg-emerald-600"
              >
                <WhatsAppIcon />
              </button>
            )}
            {lead.instagram && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setInstagramComposerLeadId(lead.id);
                }}
                title="Conversar no Instagram"
                className="shrink-0 rounded-full bg-fuchsia-600 p-1.5 text-white hover:bg-fuchsia-700"
              >
                📷
              </button>
            )}
          </div>
        </div>
        {lead.phone && (
          <p className="text-xs text-neutral-500">{lead.phone}</p>
        )}
        {lead.instagram && (
          <p className="text-xs text-neutral-500">@{lead.instagram}</p>
        )}
        {lead.city && (
          <p className="truncate text-xs text-neutral-500">
            {lead.city}
            {lead.category ? ` · ${lead.category}` : ""}
          </p>
        )}
        {nextMessage && (
          <p className="mt-1 truncate text-[10px] font-medium text-indigo-700">
            ➜ Próxima msg: {nextMessage}
          </p>
        )}
        {lead.meeting_notes && (
          <p
            className="mt-1 line-clamp-2 whitespace-pre-line rounded bg-amber-50 px-1.5 py-1 text-[10px] leading-snug text-amber-900"
            title={lead.meeting_notes}
          >
            📝 {lead.meeting_notes}
          </p>
        )}
        {lead.status === "novo_lead" && !lead.category && lead.city && (
          <div className="mt-1.5 border-t border-neutral-200 pt-1.5" onClick={(e) => e.stopPropagation()}>
            <p className="text-[10px] text-neutral-500">Sem categoria. Digite para buscar concorrentes:</p>
            <div className="mt-0.5 flex gap-1">
              <input
                type="text"
                value={categoryDrafts[lead.id] ?? ""}
                onChange={(e) => setCategoryDrafts((prev) => ({ ...prev, [lead.id]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveCategoryAndSearch(lead);
                }}
                placeholder="ex.: dentista, estética"
                className="min-w-0 flex-1 rounded border border-neutral-300 px-1.5 py-0.5 text-[11px]"
              />
              <button
                type="button"
                onClick={() => saveCategoryAndSearch(lead)}
                disabled={!(categoryDrafts[lead.id] ?? "").trim() || competitorPanels[lead.id]?.searching}
                className="rounded bg-sky-700 px-1.5 py-0.5 text-[10px] font-medium text-white disabled:opacity-40"
              >
                {competitorPanels[lead.id]?.searching ? "Buscando..." : "Buscar"}
              </button>
            </div>
            {competitorPanels[lead.id]?.error && (
              <p className="mt-0.5 text-[10px] text-amber-700">{competitorPanels[lead.id]?.error}</p>
            )}
          </div>
        )}
        {lead.status === "novo_lead" && lead.category && lead.city && (
          <div className="mt-1.5 border-t border-neutral-200 pt-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                searchCompetitorsForLead(lead);
              }}
              disabled={competitorPanels[lead.id]?.searching}
              className="text-[10px] font-medium text-sky-700 underline decoration-dotted hover:text-sky-900 disabled:opacity-50"
            >
              {competitorPanels[lead.id]?.searching
                ? "Buscando concorrentes..."
                : "Buscar concorrentes no Google"}
            </button>
            {competitorPanels[lead.id]?.error && (
              <p className="mt-0.5 text-[10px] text-amber-700">
                {competitorPanels[lead.id]?.error}
              </p>
            )}
            {competitorPanels[lead.id]?.topName && (
              <p className="mt-0.5 text-[10px] text-neutral-600">
                À frente: <strong>{competitorPanels[lead.id]?.topName}</strong>
                {competitorPanels[lead.id]?.topRating
                  ? ` (${competitorPanels[lead.id]?.topRating})`
                  : ""}
              </p>
            )}
            {competitorPanels[lead.id]?.profileNote && (
              <p
                className={`mt-0.5 text-[10px] ${
                  competitorPanels[lead.id]?.hasProfile
                    ? "font-medium text-emerald-700"
                    : "font-medium text-amber-700"
                }`}
              >
                {competitorPanels[lead.id]?.profileNote}
              </p>
            )}
            {competitorPanels[lead.id]?.siteNote && (
              <p className="mt-0.5 text-[10px] font-medium text-amber-700">
                {competitorPanels[lead.id]?.siteNote}
              </p>
            )}
          </div>
        )}
        <p className="mt-1 text-[10px] uppercase tracking-wide text-neutral-400">
          {lead.source} · {formatDate(lead.created_at)}
        </p>
        {lead.monthly_value !== null && (
          <p className="text-xs font-medium text-emerald-700">
            {formatCurrency(lead.monthly_value)}/mês
          </p>
        )}
        <div className="mt-1 flex flex-wrap gap-1">
          {lead.meeting_datetime && (() => {
            const urgency = meetingUrgency(lead.meeting_datetime) ?? "distante";
            return (
              <span
                className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${MEETING_URGENCY_BADGE_STYLES[urgency]}`}
              >
                Reunião {formatDate(lead.meeting_datetime)}
              </span>
            );
          })()}
          {/* Reunião sem lembrete enviado. Só aparece na janela de Reuniões,
              que é a única que recebe `confirmacoes`. Vermelho de propósito:
              é o sinal que antecede o no-show, e ele precisa competir em
              atenção com a própria data da reunião. */}
          {confirmacoes !== undefined && lead.status === "reuniao_marcada" && (() => {
            const quando = confirmacoes[lead.id];
            if (!quando) {
              return (
                <span className="inline-block rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                  Sem confirmação
                </span>
              );
            }
            return (
              <span className="inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                Confirmado {formatDate(quando)}
              </span>
            );
          })()}
          {lead.next_followup && (() => {
            const urgency = followupUrgency(lead.next_followup, today) ?? "on_time";
            const formattedDate = new Date(`${lead.next_followup}T00:00:00`).toLocaleDateString("pt-BR");
            const label =
              urgency === "due_today"
                ? "Follow-up hoje"
                : urgency === "overdue"
                ? `Atrasado desde ${formattedDate}`
                : `Follow-up ${formattedDate}`;
            return (
              <span
                className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${FOLLOWUP_BADGE_STYLES[urgency]}`}
              >
                {label}
              </span>
            );
          })()}
          {stale && (
            <span className="inline-block rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-medium text-orange-700">
              Sem contato há {daysSince(lead.updated_at)}d
            </span>
          )}
          {duplicates.length > 0 && (
            <span
              title={`Possível duplicata: ${duplicates
                .map((d) => d.full_name || "sem nome")
                .join(", ")}`}
              className="inline-block rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700"
            >
              Possível duplicata
            </span>
          )}
        </div>

        <select
          value={lead.status}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) =>
            updateStatus(lead.id, e.target.value as LeadStatus)
          }
          className="mt-2 w-full rounded border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700"
        >
          {STATUS_ORDER.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>

        {lead.status === "finalizado" && (
          <select
            value={lead.remarketing_stage ?? ""}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) =>
              updateRemarketingStage(
                lead.id,
                e.target.value === "" ? null : (e.target.value as RemarketingStage)
              )
            }
            title="Em qual mensagem da sequência de remarketing este lead está"
            className="mt-1 w-full rounded border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-700"
          >
            <option value="">Remarketing: nenhuma mensagem enviada</option>
            {REMARKETING_STAGE_ORDER.map((s) => (
              <option key={s} value={s}>
                Remarketing: {REMARKETING_STAGE_LABELS[s]}
              </option>
            ))}
          </select>
        )}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-100">
      <header className="border-b border-neutral-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-5">
          <h1 className="font-serif text-2xl text-neutral-900">{title}</h1>
          <span className="text-xs text-neutral-400">
            Atualizado {formatDate(lastUpdate.toISOString())}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-8">
        {/* Fica ACIMA do aviso de "reunião hoje" de propósito: aquele diz o que
            vai acontecer, este diz o que falta fazer pra acontecer. Nas 41
            reuniões medidas, confirmada deu 18% de no-show e não confirmada
            58%, então esta é a lista mais cara da tela. */}
        {confirmacoesPendentes.length > 0 && (
          <div className="mb-5 rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-800">
            <div>
              ⚠{" "}
              <strong>
                {confirmacoesPendentes.length === 1
                  ? "1 reunião nas próximas 48h sem confirmação"
                  : `${confirmacoesPendentes.length} reuniões nas próximas 48h sem confirmação`}
                :
              </strong>{" "}
              {confirmacoesPendentes.map((l, i) => (
                <span key={l.id}>
                  {i > 0 && ", "}
                  <button
                    onClick={() => setComposerLeadId(l.id)}
                    className="underline decoration-dotted hover:text-red-950"
                  >
                    {new Date(l.meeting_datetime as string).toLocaleString("pt-BR", {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}{" "}
                    {l.full_name || "sem nome"}
                  </button>
                </span>
              ))}
            </div>
            <p className="mt-1 text-[12px] text-red-700">
              Clique no nome pra abrir o WhatsApp já com a mensagem de
              confirmação. Quem é confirmado falta em 18% dos casos; quem não
              é, em 58%.
            </p>
          </div>
        )}

        {todaysMeetings.length > 0 && (
          <div className="mb-5 rounded-md border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
            📅 <strong>{todaysMeetings.length === 1 ? "Reunião hoje" : "Reuniões hoje"}:</strong>{" "}
            {todaysMeetings.map((l, i) => (
              <span key={l.id}>
                {i > 0 && ", "}
                <button
                  onClick={() => setSelectedLeadId(l.id)}
                  className="underline decoration-dotted hover:text-amber-950"
                >
                  {new Date(l.meeting_datetime as string).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}{" "}
                  {l.full_name || "sem nome"}
                </button>
              </span>
            ))}
          </div>
        )}

        {conversionNotice && (
          <div className="mb-5 flex items-center justify-between rounded-md border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
            <span>
              ✅ <strong>{conversionNotice.leadName}</strong> foi cadastrado como cliente
              automaticamente.{" "}
              <Link href="/dashboard/clientes" className="underline decoration-dotted hover:text-emerald-950">
                Completar os dados do cliente →
              </Link>
            </span>
            <button
              onClick={() => setConversionNotice(null)}
              className="ml-3 shrink-0 text-emerald-500 hover:text-emerald-900"
              aria-label="Fechar aviso"
            >
              ✕
            </button>
          </div>
        )}

        {enableTngImport && (tngImportResult || tngImportError) && (
          <div
            className={`mb-5 flex items-center justify-between rounded-md border px-4 py-2.5 text-sm ${
              tngImportError
                ? "border-red-300 bg-red-50 text-red-800"
                : "border-emerald-300 bg-emerald-50 text-emerald-800"
            }`}
          >
            <span>
              {tngImportError
                ? `❌ ${tngImportError}`
                : tngImportResult && (
                    <>
                      ✅ CSV importado: <strong>{tngImportResult.imported}</strong> leads
                      novos de {tngImportResult.totalRows} linhas
                      {(tngImportResult.alreadyExisted ?? 0) > 0
                        ? ` (${tngImportResult.alreadyExisted} já existiam e ficaram como estão)`
                        : ""}
                      {tngImportResult.skippedNoPhone > 0
                        ? ` (${tngImportResult.skippedNoPhone} sem telefone, puladas)`
                        : ""}
                      {tngImportResult.mergedCount > 0
                        ? ` (${tngImportResult.mergedCount} agrupadas por telefone compartilhado)`
                        : ""}
                      .
                    </>
                  )}
            </span>
            <button
              onClick={() => {
                setTngImportResult(null);
                setTngImportError(null);
              }}
              className={`ml-3 shrink-0 ${
                tngImportError
                  ? "text-red-500 hover:text-red-900"
                  : "text-emerald-500 hover:text-emerald-900"
              }`}
              aria-label="Fechar aviso"
            >
              ✕
            </button>
          </div>
        )}

        {enableInstagramImport && (instagramImportResult || instagramImportError) && (
          <div
            className={`mb-5 flex items-center justify-between rounded-md border px-4 py-2.5 text-sm ${
              instagramImportError
                ? "border-red-300 bg-red-50 text-red-800"
                : "border-emerald-300 bg-emerald-50 text-emerald-800"
            }`}
          >
            <span>
              {instagramImportError
                ? `❌ ${instagramImportError}`
                : instagramImportResult && (
                    <>
                      ✅ Instagram importado: <strong>{instagramImportResult.imported}</strong>{" "}
                      leads novos de {instagramImportResult.totalLines} linhas
                      {(instagramImportResult.alreadyExisted ?? 0) > 0
                        ? ` (${instagramImportResult.alreadyExisted} já existiam e ficaram como estão)`
                        : ""}
                      {instagramImportResult.skippedInvalid > 0
                        ? ` (${instagramImportResult.skippedInvalid} inválidas, puladas)`
                        : ""}
                      {instagramImportResult.mergedCount > 0
                        ? ` (${instagramImportResult.mergedCount} perfis duplicados agrupados)`
                        : ""}
                      .
                    </>
                  )}
            </span>
            <button
              onClick={() => {
                setInstagramImportResult(null);
                setInstagramImportError(null);
              }}
              className={`ml-3 shrink-0 ${
                instagramImportError
                  ? "text-red-500 hover:text-red-900"
                  : "text-emerald-500 hover:text-emerald-900"
              }`}
              aria-label="Fechar aviso"
            >
              ✕
            </button>
          </div>
        )}

        {enableInstagramSheetImport && (instagramSheetImportResult || instagramSheetImportError) && (
          <div
            className={`mb-5 flex items-center justify-between rounded-md border px-4 py-2.5 text-sm ${
              instagramSheetImportError
                ? "border-red-300 bg-red-50 text-red-800"
                : "border-emerald-300 bg-emerald-50 text-emerald-800"
            }`}
          >
            <span>
              {instagramSheetImportError
                ? `❌ ${instagramSheetImportError}`
                : instagramSheetImportResult && (
                    <>
                      ✅ Planilha do Instagram importada:{" "}
                      <strong>{instagramSheetImportResult.imported}</strong> leads
                      novos de {instagramSheetImportResult.totalRows} linhas
                      {(instagramSheetImportResult.alreadyExisted ?? 0) > 0
                        ? ` (${instagramSheetImportResult.alreadyExisted} já existiam e ficaram como estão)`
                        : ""}
                      {instagramSheetImportResult.skippedInvalid > 0
                        ? ` (${instagramSheetImportResult.skippedInvalid} inválidas, puladas)`
                        : ""}
                      {instagramSheetImportResult.mergedCount > 0
                        ? ` (${instagramSheetImportResult.mergedCount} perfis duplicados agrupados)`
                        : ""}
                      .
                    </>
                  )}
            </span>
            <button
              onClick={() => {
                setInstagramSheetImportResult(null);
                setInstagramSheetImportError(null);
              }}
              className={`ml-3 shrink-0 ${
                instagramSheetImportError
                  ? "text-red-500 hover:text-red-900"
                  : "text-emerald-500 hover:text-emerald-900"
              }`}
              aria-label="Fechar aviso"
            >
              ✕
            </button>
          </div>
        )}

        {enableInternationalSheetImport && (internationalSheetImportResult || internationalSheetImportError) && (
          <div
            className={`mb-5 flex items-center justify-between rounded-md border px-4 py-2.5 text-sm ${
              internationalSheetImportError
                ? "border-red-300 bg-red-50 text-red-800"
                : "border-emerald-300 bg-emerald-50 text-emerald-800"
            }`}
          >
            <span>
              {internationalSheetImportError
                ? `❌ ${internationalSheetImportError}`
                : internationalSheetImportResult && (
                    <>
                      ✅ Planilha importada: <strong>{internationalSheetImportResult.imported}</strong> leads
                      novos de {internationalSheetImportResult.totalRows} linhas
                      {(internationalSheetImportResult.alreadyExisted ?? 0) > 0
                        ? ` (${internationalSheetImportResult.alreadyExisted} já existiam e ficaram como estão)`
                        : ""}
                      {internationalSheetImportResult.skippedInvalid > 0
                        ? ` (${internationalSheetImportResult.skippedInvalid} inválidas, puladas)`
                        : ""}
                      {internationalSheetImportResult.mergedCount > 0
                        ? ` (${internationalSheetImportResult.mergedCount} duplicados agrupados)`
                        : ""}
                      .
                    </>
                  )}
            </span>
            <button
              onClick={() => {
                setInternationalSheetImportResult(null);
                setInternationalSheetImportError(null);
              }}
              className={`ml-3 shrink-0 ${
                internationalSheetImportError
                  ? "text-red-500 hover:text-red-900"
                  : "text-emerald-500 hover:text-emerald-900"
              }`}
              aria-label="Fechar aviso"
            >
              ✕
            </button>
          </div>
        )}

        <div className="mb-5 flex flex-wrap items-center gap-3">
          <input
            type="search"
            placeholder="Buscar por nome, telefone, e-mail, cidade ou categoria..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-[240px] flex-1 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-700 outline-none focus:border-neutral-900"
          />
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-700"
          >
            <option value="all">Todas as origens</option>
            {sources.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select
            value={followupFilter}
            onChange={(e) => setFollowupFilter(e.target.value as "all" | FollowupUrgency)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-700"
          >
            <option value="all">Todos os follow-ups</option>
            <option value="on_time">{FOLLOWUP_URGENCY_LABELS.on_time}</option>
            <option value="due_today">{FOLLOWUP_URGENCY_LABELS.due_today}</option>
            <option value="overdue">{FOLLOWUP_URGENCY_LABELS.overdue}</option>
          </select>
          <div className="flex items-center gap-1.5">
            <label className="text-xs text-neutral-500" htmlFor="date-from">
              De
            </label>
            <input
              id="date-from"
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-md border border-neutral-300 bg-white px-2 py-2 text-sm text-neutral-700"
            />
            <label className="text-xs text-neutral-500" htmlFor="date-to">
              até
            </label>
            <input
              id="date-to"
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(e) => setDateTo(e.target.value)}
              className="rounded-md border border-neutral-300 bg-white px-2 py-2 text-sm text-neutral-700"
            />
            {(dateFrom || dateTo) && (
              <button
                onClick={() => {
                  setDateFrom("");
                  setDateTo("");
                }}
                title="Limpar período"
                className="text-xs text-neutral-400 hover:text-neutral-700"
              >
                ✕
              </button>
            )}
          </div>
          <button
            onClick={() => exportLeadsToCsv(filteredLeads)}
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
          >
            Exportar CSV
          </button>
          {enableTngImport && (
            <>
              <input
                ref={tngFileInputRef}
                type="file"
                accept=".csv"
                className="hidden"
                onChange={handleTngCsvChange}
              />
              <button
                onClick={() => tngFileInputRef.current?.click()}
                disabled={importingTng}
                className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {importingTng ? "Importando..." : "Importar CSV do TNG Pesquisa"}
              </button>
            </>
          )}
          {enableInstagramImport && (
            <button
              onClick={() => setShowInstagramImportModal(true)}
              disabled={importingInstagram}
              className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {importingInstagram ? "Importando..." : "Importar leads do Instagram"}
            </button>
          )}
          {enableInstagramSheetImport && (
            <>
              <input
                ref={instagramSheetFileInputRef}
                type="file"
                accept=".csv"
                className="hidden"
                onChange={handleInstagramSheetCsvChange}
              />
              <button
                onClick={() => instagramSheetFileInputRef.current?.click()}
                disabled={importingInstagramSheet}
                title="A planilha precisa ter uma coluna com o perfil/URL do Instagram (ex.: 'instagram', 'perfil' ou 'link'); nome, categoria, cidade e telefone são opcionais."
                className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {importingInstagramSheet ? "Importando..." : "Importar planilha do Instagram"}
              </button>
            </>
          )}
          {enableInternationalSheetImport && (
            <>
              <input
                ref={internationalSheetFileInputRef}
                type="file"
                accept=".csv"
                className="hidden"
                onChange={handleInternationalSheetCsvChange}
              />
              <button
                onClick={() => internationalSheetFileInputRef.current?.click()}
                disabled={importingInternationalSheet}
                title="A planilha precisa ter pelo menos uma coluna de nome, telefone ou Instagram (ex.: 'name', 'phone' ou 'instagram'); categoria e cidade são opcionais."
                className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {importingInternationalSheet ? "Importando..." : "Importar planilha"}
              </button>
            </>
          )}
          <button
            onClick={() => setShowNewLeadModal(true)}
            className="rounded-md bg-neutral-900 px-3 py-2 text-sm font-medium text-white hover:bg-neutral-700"
          >
            + Novo lead
          </button>
          {(search || sourceFilter !== "all" || followupFilter !== "all" || dateFrom || dateTo) && (
            <span className="text-xs text-neutral-400">
              {filteredLeads.length} de {leads.length} leads
            </span>
          )}
        </div>

        {/* overflow-x-auto + scaleY(-1) no wrapper (e de novo no conteúdo,
            pra desfazer a inversão visual) é o truque padrão de CSS pra
            colocar a barra de rolagem horizontal no topo do bloco em vez de
            embaixo — útil aqui porque as colunas podem ficar bem altas. */}
        <div className="overflow-x-auto pb-2" style={{ transform: "scaleY(-1)" }}>
        <div className="flex min-w-min gap-4" style={{ transform: "scaleY(-1)" }}>
          {groupByMeetingUrgency
            ? MEETING_URGENCY_COLUMNS.map((urgency) => {
                /* "sem_data" não é uma faixa de urgência, é a ausência de
                   data. Precisa de coluna própria porque meetingUrgency
                   devolve null nesse caso, e null não casava com nenhuma das
                   4 faixas: o lead era buscado pela página e depois não era
                   desenhado em lugar nenhum. Sumia da única tela feita pra
                   evitar que ele sumisse.

                   Não é detalhe: dos 15 no-shows da base, 13 estão sem
                   `meeting_datetime`, quase sempre porque o card foi
                   arrastado no Trello e a data nunca foi preenchida aqui.
                   Reunião sem data é reunião que ninguém consegue lembrar,
                   confirmar nem cobrar, então ela abre o quadro em vez de
                   não aparecer nele. */
                const semData = urgency === "sem_data";
                const columnLeads = filteredLeads
                  .filter((l) =>
                    semData
                      ? !l.meeting_datetime
                      : meetingUrgency(l.meeting_datetime) === urgency
                  )
                  .sort((a, b) =>
                    semData
                      ? new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime()
                      : new Date(a.meeting_datetime as string).getTime() -
                        new Date(b.meeting_datetime as string).getTime()
                  );
                return (
                  <div
                    key={urgency}
                    className={`w-72 shrink-0 rounded-lg p-3 shadow-sm ${
                      semData && columnLeads.length > 0 ? "bg-red-50 ring-1 ring-red-200" : "bg-white"
                    }`}
                  >
                    <div className="mb-3 flex items-center justify-between px-1">
                      <h2
                        className={`text-xs font-medium uppercase tracking-wide ${
                          semData && columnLeads.length > 0 ? "text-red-700" : "text-neutral-500"
                        }`}
                      >
                        {semData ? "Sem data marcada" : MEETING_URGENCY_LABELS[urgency]}
                      </h2>
                      <span className="text-xs text-neutral-400">{columnLeads.length}</span>
                    </div>
                    {semData && columnLeads.length > 0 && (
                      <p className="mb-2 px-1 text-[11px] leading-snug text-red-700">
                        Reunião aceita e sem data no CRM. Sem data não dá pra
                        lembrar nem confirmar, e é assim que a maioria dos
                        no-shows começa. Abra o lead e preencha.
                      </p>
                    )}
                    <div className="space-y-2">
                      {columnLeads.length === 0 && (
                        <p className="px-1 py-6 text-center text-xs text-neutral-400">
                          Sem leads
                        </p>
                      )}
                      {columnLeads.map((lead) => renderLeadCard(lead))}
                    </div>
                  </div>
                );
              })
            : groupByRemarketingStage
            ? REMARKETING_STAGE_COLUMNS.map(({ key, label }) => {
                const columnLeads = filteredLeads
                  .filter((l) => (l.remarketing_stage ?? "none") === key)
                  .slice()
                  .sort(
                    (a, b) =>
                      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
                  );
                return (
                  <div
                    key={key}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setDragOverRemarketingStage(key);
                    }}
                    onDragLeave={() =>
                      setDragOverRemarketingStage((s) => (s === key ? null : s))
                    }
                    onDrop={(e) => {
                      e.preventDefault();
                      const leadId = e.dataTransfer.getData("text/plain");
                      if (leadId) {
                        updateRemarketingStage(leadId, key === "none" ? null : key);
                      }
                      setDragOverRemarketingStage(null);
                    }}
                    className={`w-72 shrink-0 rounded-lg bg-white p-3 shadow-sm transition ${
                      dragOverRemarketingStage === key ? "ring-2 ring-neutral-900" : ""
                    }`}
                  >
                    <div className="mb-3 flex items-center justify-between px-1">
                      <h2 className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                        {label}
                      </h2>
                      <span className="text-xs text-neutral-400">{columnLeads.length}</span>
                    </div>
                    <div className="space-y-2">
                      {columnLeads.length === 0 && (
                        <p className="px-1 py-6 text-center text-xs text-neutral-400">
                          Sem leads
                        </p>
                      )}
                      {columnLeads.map((lead) => renderLeadCard(lead))}
                    </div>
                  </div>
                );
              })
            : BOARD_STATUS_ORDER.map((status) => {
                const columnLeads = filteredLeads.filter((l) => l.status === status);
                return (
                  <div
                    key={status}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setDragOverStatus(status);
                    }}
                    onDragLeave={() =>
                      setDragOverStatus((s) => (s === status ? null : s))
                    }
                    onDrop={(e) => {
                      e.preventDefault();
                      const leadId = e.dataTransfer.getData("text/plain");
                      if (leadId) updateStatus(leadId, status);
                      setDragOverStatus(null);
                    }}
                    className={`w-72 shrink-0 rounded-lg bg-white p-3 shadow-sm transition ${
                      dragOverStatus === status ? "ring-2 ring-neutral-900" : ""
                    }`}
                  >
                    <div className="mb-3 flex items-center justify-between px-1">
                      <h2 className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                        {STATUS_LABELS[status]}
                      </h2>
                      <span className="text-xs text-neutral-400">
                        {columnLeads.length}
                      </span>
                    </div>

                    <div className="space-y-2">
                      {columnLeads.length === 0 && (
                        <p className="px-1 py-6 text-center text-xs text-neutral-400">
                          Sem leads
                        </p>
                      )}

                      {columnLeads.map((lead) => renderLeadCard(lead))}
                    </div>
                  </div>
                );
              })}
        </div>
        </div>
      </main>

      {selectedLead && (
        <LeadDetailModal
          lead={selectedLead}
          duplicateLeads={duplicatesOf(selectedLead)}
          onClose={() => setSelectedLeadId(null)}
          onUpdateStatus={updateStatus}
          onSaveNotes={saveNotes}
          onSaveMeeting={saveMeeting}
          onSaveMonthlyValue={saveMonthlyValue}
          onSaveNextFollowup={saveNextFollowup}
          onCategoryChange={changeCategory}
          onMeetingNotesChange={changeMeetingNotes}
          onOpenComposer={setComposerLeadId}
          onOpenInstagramComposer={setInstagramComposerLeadId}
          onSendToProspecting={enableSendToProspecting ? sendToProspecting : undefined}
        />
      )}

      {composerLead && (
        <WhatsAppComposerModal
          lead={composerLead}
          onClose={() => setComposerLeadId(null)}
          onCategoryChange={changeCategory}
          onMeetingNotesChange={changeMeetingNotes}
        />
      )}

      {/* Confirmação de perda sem contato. Oferece as duas saídas de verdade:
          mandar a mensagem agora (abre o composer no próprio lead) ou perder
          mesmo assim. Sem botão "ok" neutro de propósito — a tela só existe
          pra fazer a escolha aparecer. */}
      {perdaSemContato && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-neutral-900">
              {perdaSemContato.leadName} nunca recebeu um contato
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600">
              Não há nenhuma mensagem nem mudança de contato registrada no histórico
              deste lead. Movê-lo para{" "}
              <span className="font-medium text-neutral-900">
                {STATUS_LABELS[perdaSemContato.status]}
              </span>{" "}
              agora encerra o lead sem que tenha havido uma conversa.
            </p>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600">
              Na base, 97 dos 487 leads perdidos saíram assim, e 94 deles vinham do
              Trello, o canal que mais fecha.
            </p>
            <div className="mt-5 flex flex-col gap-2">
              <button
                onClick={() => {
                  setComposerLeadId(perdaSemContato.leadId);
                  setPerdaSemContato(null);
                }}
                className="w-full rounded-md bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-neutral-800"
              >
                Mandar a primeira mensagem agora
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setPerdaSemContato(null)}
                  className="flex-1 rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
                >
                  Deixar como está
                </button>
                <button
                  onClick={() => {
                    const { leadId, status } = perdaSemContato;
                    setPerdaSemContato(null);
                    updateStatus(leadId, status, { confirmar_sem_contato: true });
                  }}
                  className="flex-1 rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
                >
                  Perder mesmo assim
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmação de reunião marcada sem data e hora. Diferente da
          travessa de perda, aqui o caminho principal não é confirmar, é
          preencher: o campo já vem aberto e com o foco, e salvar sem data é
          a saída secundária. */}
      {reuniaoSemData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-neutral-900">
              Quando é a reunião com {reuniaoSemData.leadName}?
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600">
              Sem data e hora, esta reunião não aparece na Fila do Dia, o lembrete
              não sabe se é véspera ou mesmo dia, e o aviso de confirmação não
              dispara.
            </p>
            <p className="mt-2 text-sm leading-relaxed text-neutral-600">
              Na base, das reuniões que receberam confirmação 18% viraram no-show.
              Das que não receberam, 58%.
            </p>
            <input
              type="datetime-local"
              autoFocus
              value={dataReuniaoInput}
              onChange={(e) => setDataReuniaoInput(e.target.value)}
              className="mt-4 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-900 focus:border-neutral-900 focus:outline-none"
            />
            <div className="mt-5 flex flex-col gap-2">
              <button
                disabled={!dataReuniaoInput}
                onClick={() => {
                  const { leadId, status } = reuniaoSemData;
                  setReuniaoSemData(null);
                  updateStatus(leadId, status, {
                    meeting_datetime: new Date(dataReuniaoInput).toISOString(),
                  });
                }}
                className="w-full rounded-md bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Marcar reunião nesta data
              </button>
              <div className="flex gap-2">
                <button
                  onClick={() => setReuniaoSemData(null)}
                  className="flex-1 rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
                >
                  Deixar como está
                </button>
                <button
                  onClick={() => {
                    const { leadId, status } = reuniaoSemData;
                    setReuniaoSemData(null);
                    updateStatus(leadId, status, { confirmar_sem_data: true });
                  }}
                  className="flex-1 rounded-md border border-amber-300 px-4 py-2 text-sm font-medium text-amber-700 hover:bg-amber-50"
                >
                  Ainda não tem data
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {instagramComposerLead && (
        <InstagramComposerModal
          lead={instagramComposerLead}
          channel={instagramComposerLead.source === "internacional" ? "internacional" : "instagram"}
          onClose={() => setInstagramComposerLeadId(null)}
          onCategoryChange={changeCategory}
        />
      )}

      {showNewLeadModal && (
        <NewLeadModal onClose={() => setShowNewLeadModal(false)} onCreate={createLead} />
      )}

      {showInstagramImportModal && (
        <InstagramImportModal
          onClose={() => setShowInstagramImportModal(false)}
          onSubmit={handleInstagramImportSubmit}
          submitting={importingInstagram}
        />
      )}
    </div>
  );
}
