/**
 * Horários livres para convidar um lead para a reunião de 30 minutos.
 *
 * Por que existe: o convite certo oferece DOIS horários reais, e quem monta
 * isso à mão gasta tempo em vai e vem (e acaba oferecendo um horário que já
 * está ocupado). Aqui o CRM olha o que está ocupado e devolve horários que
 * cabem de verdade.
 *
 * O que conta como ocupado:
 *  1. as reuniões já marcadas no próprio CRM (`meeting_datetime`); e
 *  2. a agenda do Google, SÓ quando as variáveis GOOGLE_* estão configuradas
 *     (ver `fetchGoogleBusy`). Sem elas o CRM ainda funciona, mas não enxerga
 *     compromissos que não passaram por ele, e a tela avisa isso.
 *
 * Nada aqui envia mensagem: só calcula horários. Quem lê e envia é a pessoa.
 *
 * Fuso: horário de Brasília, fixo em UTC-3 (o Brasil não tem horário de
 * verão desde 2019). Os horários são para leads do Brasil; leads dos EUA
 * ficam fora desta função de propósito.
 */

import crypto from "crypto";
import { joinInvite } from "./agenda-format";

export { joinInvite };

const BRT_OFFSET_MS = -3 * 60 * 60 * 1000;
const MIN = 60 * 1000;

/** Janela de atendimento (hora local) e duração da reunião. Editável por
 * variável de ambiente, para ajustar sem mexer no código. */
export interface AgendaConfig {
  /** Primeira hora cheia em que uma reunião pode começar (ex.: 9). */
  startHour: number;
  /** Hora em que a agenda fecha: a reunião precisa TERMINAR até aqui. */
  endHour: number;
  /** Duração da reunião, em minutos. */
  meetingMinutes: number;
  /** Folga depois de cada compromisso, em minutos. */
  bufferMinutes: number;
  /** Intervalo de almoço bloqueado [início, fim) em hora decimal; null desliga. */
  lunch: [number, number] | null;
  /** Antecedência mínima para oferecer um horário de hoje, em minutos. */
  minLeadMinutes: number;
  /** Quantos dias à frente procurar. */
  horizonDays: number;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function getAgendaConfig(): AgendaConfig {
  return {
    startHour: envNumber("AGENDA_HORA_INICIO", 9),
    endHour: envNumber("AGENDA_HORA_FIM", 18),
    meetingMinutes: envNumber("AGENDA_DURACAO_MIN", 30),
    bufferMinutes: envNumber("AGENDA_FOLGA_MIN", 15),
    lunch: [envNumber("AGENDA_ALMOCO_INICIO", 12), envNumber("AGENDA_ALMOCO_FIM", 13)],
    minLeadMinutes: envNumber("AGENDA_ANTECEDENCIA_MIN", 90),
    horizonDays: 7,
  };
}

export interface BusyInterval {
  start: number; // epoch ms
  end: number; // epoch ms
}

export interface AgendaSlot {
  /** Início do horário, ISO em UTC. */
  iso: string;
  /** "hoje às 15h30", "amanhã às 10h", "quinta-feira às 14h". */
  label: string;
  /** Chave do dia local (AAAA-MM-DD), usada para escolher dois dias diferentes. */
  dayKey: string;
}

/** Componentes de data/hora local (Brasília) de um instante. */
function localParts(epoch: number) {
  const d = new Date(epoch + BRT_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    weekday: d.getUTCDay(), // 0 = domingo
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

/** Epoch do instante em que, em Brasília, são `hourDecimal` horas do dia `y-m-d`. */
function localToEpoch(year: number, month: number, day: number, hourDecimal: number): number {
  return Date.UTC(year, month, day, 0, 0, 0) - BRT_OFFSET_MS + Math.round(hourDecimal * 60) * MIN;
}

function dayKeyOf(epoch: number): string {
  const p = localParts(epoch);
  return `${p.year}-${String(p.month + 1).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

const WEEKDAYS = [
  "domingo",
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
];

/** "15h", "15h30": o jeito que se escreve hora no WhatsApp. */
function formatClock(hour: number, minute: number): string {
  return minute === 0 ? `${hour}h` : `${hour}h${String(minute).padStart(2, "0")}`;
}

/** Texto de um horário, em relação ao dia de `now` ("hoje", "amanhã", dia da semana). */
export function labelSlot(epoch: number, now: number): string {
  const p = localParts(epoch);
  const clock = formatClock(p.hour, p.minute);
  const today = dayKeyOf(now);
  const tomorrow = dayKeyOf(now + 24 * 60 * MIN);
  const key = dayKeyOf(epoch);
  if (key === today) return `hoje às ${clock}`;
  if (key === tomorrow) return `amanhã às ${clock}`;
  return `${WEEKDAYS[p.weekday]} às ${clock}`;
}

/** Lista os horários livres, do mais cedo para o mais tarde. Função pura:
 * recebe o "agora" e os intervalos ocupados, e não toca em rede nem em banco. */
export function computeFreeSlots(opts: {
  now: number;
  busy: BusyInterval[];
  config?: AgendaConfig;
}): AgendaSlot[] {
  const config = opts.config ?? getAgendaConfig();
  const { now, busy } = opts;
  const meetingMs = config.meetingMinutes * MIN;
  const bufferMs = config.bufferMinutes * MIN;
  const earliest = now + config.minLeadMinutes * MIN;

  const slots: AgendaSlot[] = [];
  const base = localParts(now);

  for (let offset = 0; offset <= config.horizonDays; offset++) {
    // Meio-dia local do dia `offset`: evita surpresa de virada de dia ao somar dias.
    const dayEpoch = localToEpoch(base.year, base.month, base.day + offset, 12);
    const p = localParts(dayEpoch);
    if (p.weekday === 0 || p.weekday === 6) continue; // sem fim de semana

    for (
      let t = config.startHour * 60;
      t + config.meetingMinutes <= config.endHour * 60;
      t += 30
    ) {
      const start = localToEpoch(p.year, p.month, p.day, t / 60);
      const end = start + meetingMs;
      if (start < earliest) continue;

      if (config.lunch) {
        const lunchStart = localToEpoch(p.year, p.month, p.day, config.lunch[0]);
        const lunchEnd = localToEpoch(p.year, p.month, p.day, config.lunch[1]);
        if (start < lunchEnd && end > lunchStart) continue;
      }

      // Um compromisso ocupa [início, fim + folga); o horário não pode encostar nele.
      const collides = busy.some((b) => start < b.end + bufferMs && end + bufferMs > b.start);
      if (collides) continue;

      slots.push({ iso: new Date(start).toISOString(), label: labelSlot(start, now), dayKey: dayKeyOf(start) });
    }
  }
  return slots;
}

export interface AgendaDia {
  /** Chave do dia local (AAAA-MM-DD). */
  dayKey: string;
  /** "Hoje · ter 16/12", "Amanhã · qua 17/12", "qui 18/12". */
  titulo: string;
  /** Horários livres do dia, do mais cedo para o mais tarde. */
  slots: Array<{ iso: string; hora: string; label: string }>;
}

const WEEKDAYS_SHORT = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** Os próximos `dias` dias úteis, cada um com seus horários livres (e a lista
 * vazia quando o dia está cheio ou já passou do expediente). É o que o painel
 * "Agenda da semana" mostra: ela precisa ver o dia inteiro, e não só os dois
 * horários do convite. */
export function buildWeek(slots: AgendaSlot[], now: number, dias = 5): AgendaDia[] {
  const byDay = new Map<string, AgendaSlot[]>();
  for (const slot of slots) {
    const list = byDay.get(slot.dayKey) ?? [];
    list.push(slot);
    byDay.set(slot.dayKey, list);
  }
  const today = dayKeyOf(now);
  const tomorrow = dayKeyOf(now + 24 * 60 * MIN);
  const base = localParts(now);
  const out: AgendaDia[] = [];
  for (let offset = 0; out.length < dias && offset <= 14; offset++) {
    const dayEpoch = localToEpoch(base.year, base.month, base.day + offset, 12);
    const p = localParts(dayEpoch);
    if (p.weekday === 0 || p.weekday === 6) continue;
    const key = dayKeyOf(dayEpoch);
    const data = `${WEEKDAYS_SHORT[p.weekday]} ${String(p.day).padStart(2, "0")}/${String(p.month + 1).padStart(2, "0")}`;
    const titulo = key === today ? `Hoje · ${data}` : key === tomorrow ? `Amanhã · ${data}` : data;
    out.push({
      dayKey: key,
      titulo,
      slots: (byDay.get(key) ?? []).map((sl) => {
        const lp = localParts(Date.parse(sl.iso));
        return { iso: sl.iso, hora: formatClock(lp.hour, lp.minute), label: sl.label };
      }),
    });
  }
  return out;
}

/** Escolhe os dois horários do convite: o mais cedo possível (reunião logo
 * esquenta o lead) e um segundo em OUTRO dia, para ele ter uma alternativa de
 * verdade. Se só existir um dia livre, o segundo é pelo menos 3h depois. */
export function pickTwo(slots: AgendaSlot[]): AgendaSlot[] {
  if (slots.length === 0) return [];
  const first = slots[0];
  const firstMs = Date.parse(first.iso);
  const otherDay = slots.find((s) => s.dayKey !== first.dayKey);
  if (otherDay) return [first, otherDay];
  const later = slots.find((s) => Date.parse(s.iso) >= firstMs + 3 * 60 * MIN);
  return later ? [first, later] : [first];
}

// ---------------------------------------------------------------------------
// Google Agenda (opcional)
// ---------------------------------------------------------------------------

export function googleCalendarConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
      process.env.GOOGLE_SERVICE_ACCOUNT_KEY &&
      process.env.GOOGLE_CALENDAR_ID
  );
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** Token de acesso de uma conta de serviço (fluxo JWT do Google, sem biblioteca). */
async function getGoogleAccessToken(): Promise<string> {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL as string;
  // A chave costuma ser colada com "\n" literal na variável de ambiente.
  const key = (process.env.GOOGLE_SERVICE_ACCOUNT_KEY as string).replace(/\\n/g, "\n");
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64url(
    JSON.stringify({
      iss: email,
      scope: "https://www.googleapis.com/auth/calendar.freebusy",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const unsigned = `${header}.${claim}`;
  const signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(key);
  const assertion = `${unsigned}.${base64url(signature)}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!res.ok || !json.access_token) {
    throw new Error(`Google recusou o acesso: ${json.error_description ?? res.status}`);
  }
  return json.access_token;
}

/** Intervalos ocupados da agenda do Google (só livre/ocupado, sem títulos). */
export async function fetchGoogleBusy(from: number, to: number): Promise<BusyInterval[]> {
  const calendarId = process.env.GOOGLE_CALENDAR_ID as string;
  const token = await getGoogleAccessToken();
  const res = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      timeMin: new Date(from).toISOString(),
      timeMax: new Date(to).toISOString(),
      timeZone: "America/Sao_Paulo",
      items: [{ id: calendarId }],
    }),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as {
    calendars?: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: Array<{ reason: string }> }>;
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(`Google Agenda: ${json.error?.message ?? res.status}`);
  const cal = json.calendars?.[calendarId];
  if (cal?.errors?.length) {
    throw new Error(`Google Agenda: ${cal.errors.map((e) => e.reason).join(", ")} (a agenda foi compartilhada com a conta de serviço?)`);
  }
  return (cal?.busy ?? []).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
}
