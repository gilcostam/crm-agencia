import { NextResponse } from "next/server";
import { hasValidSession } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import {
  BusyInterval,
  buildWeek,
  computeFreeSlots,
  fetchGoogleBusy,
  getAgendaConfig,
  googleCalendarConfigured,
  joinInvite,
  pickTwo,
} from "@/lib/agenda";

/** Horários livres para o convite de reunião (ver lib/agenda.ts). Só calcula:
 * não cria evento, não grava nada e não envia mensagem a ninguém. */
export async function GET() {
  if (!(await hasValidSession())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const config = getAgendaConfig();
  const now = Date.now();
  const horizonEnd = now + (config.horizonDays + 2) * 24 * 60 * 60 * 1000;
  const busy: BusyInterval[] = [];
  const warnings: string[] = [];

  // 1) Reuniões já marcadas no CRM.
  let crmCount = 0;
  try {
    const supabase = createServiceClient();
    const { data, error } = await supabase
      .from("leads")
      .select("meeting_datetime")
      .eq("status", "reuniao_marcada")
      .gte("meeting_datetime", new Date(now - 60 * 60 * 1000).toISOString())
      .lte("meeting_datetime", new Date(horizonEnd).toISOString());
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      const start = Date.parse(row.meeting_datetime as string);
      if (Number.isNaN(start)) continue;
      busy.push({ start, end: start + config.meetingMinutes * 60 * 1000 });
      crmCount++;
    }
  } catch (err) {
    warnings.push(
      `Não consegui ler as reuniões do CRM (${err instanceof Error ? err.message : "erro"}). Confira os horários antes de enviar.`
    );
  }

  // 2) Agenda do Google, quando configurada.
  let googleUsed = false;
  if (googleCalendarConfigured()) {
    try {
      busy.push(...(await fetchGoogleBusy(now, horizonEnd)));
      googleUsed = true;
    } catch (err) {
      warnings.push(
        `${err instanceof Error ? err.message : "Falha ao ler a agenda do Google"}. Usei só as reuniões do CRM.`
      );
    }
  } else {
    warnings.push(
      "A agenda do Google ainda não está ligada: usei só as reuniões já marcadas no CRM. Compromissos fora do CRM não são considerados."
    );
  }

  const slots = computeFreeSlots({ now, busy, config });
  const suggested = pickTwo(slots);

  // Opções para ela trocar um dos dois: até 4 horários de cada um dos 3
  // primeiros dias com vaga, mais os sugeridos (que sempre entram, mesmo
  // quando não estão entre os primeiros do dia).
  const perDay = new Map<string, typeof slots>();
  for (const slot of slots) {
    const list = perDay.get(slot.dayKey) ?? [];
    if (list.length < 4) list.push(slot);
    perDay.set(slot.dayKey, list);
  }
  const candidates = new Map<string, (typeof slots)[number]>();
  for (const list of Array.from(perDay.values()).slice(0, 3)) {
    for (const slot of list) candidates.set(slot.iso, slot);
  }
  for (const slot of suggested) candidates.set(slot.iso, slot);
  const options = Array.from(candidates.values()).sort((a, b) => Date.parse(a.iso) - Date.parse(b.iso));

  return NextResponse.json({
    slots: options.map((s) => ({ iso: s.iso, label: s.label })),
    suggested: suggested.map((s) => ({ iso: s.iso, label: s.label })),
    invite: joinInvite(suggested),
    semana: buildWeek(slots, now),
    sources: { crm: crmCount, google: googleUsed },
    warnings,
  });
}
