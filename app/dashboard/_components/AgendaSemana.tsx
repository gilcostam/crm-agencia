"use client";

import { useEffect, useState } from "react";

export interface AgendaSemanaSlot {
  iso: string;
  hora: string;
  /** Como se fala no convite: "hoje às 15h", "quinta-feira às 14h". */
  label: string;
}

export interface AgendaSemanaDia {
  dayKey: string;
  titulo: string;
  slots: AgendaSemanaSlot[];
}

interface AgendaSemanaProps {
  /** Quando existe, os horários viram botões. Sem ele, o painel só mostra. */
  onPick?: (slot: { iso: string; label: string }, dias: AgendaSemanaDia[]) => void;
  /** Horários (ISO) a destacar como escolhidos. */
  selected?: string[];
  /** Texto curto de ajuda sob o título, dizendo o que o clique faz. */
  hint?: string;
}

/** Horários livres dos próximos 5 dias úteis (ver lib/agenda.ts). Fica visível
 * enquanto ela conversa com o lead, para responder "tenho quinta às 14h" sem
 * abrir a agenda do Google. Só lê: não grava nada e não envia mensagem. */
export default function AgendaSemana({ onPick, selected = [], hint }: AgendaSemanaProps) {
  const [dias, setDias] = useState<AgendaSemanaDia[]>([]);
  const [avisos, setAvisos] = useState<string[]>([]);
  const [fonte, setFonte] = useState<{ crm: number; google: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  // `rodada` só serve para o botão "Atualizar" pedir a leitura de novo. O
  // estado de "lendo" é ligado no clique, e não dentro do efeito.
  const [rodada, setRodada] = useState(0);

  useEffect(() => {
    let cancelado = false;
    fetch("/api/agenda/horarios", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || "não consegui ler a agenda");
        return data;
      })
      .then((data) => {
        if (cancelado) return;
        setDias((data.semana ?? []) as AgendaSemanaDia[]);
        setAvisos((data.warnings ?? []) as string[]);
        setFonte(data.sources ?? null);
        setErro(null);
      })
      .catch((err) => {
        if (!cancelado) setErro(err instanceof Error ? err.message : "erro ao ler a agenda");
      })
      .finally(() => {
        if (!cancelado) setLoading(false);
      });
    return () => {
      cancelado = true;
    };
  }, [rodada]);

  function atualizar() {
    setLoading(true);
    setRodada((r) => r + 1);
  }

  return (
    <details open className="mb-4 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2">
      <summary className="flex cursor-pointer select-none items-center justify-between gap-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
        <span>Agenda da semana</span>
        <span className="flex items-center gap-2 normal-case tracking-normal">
          {fonte && (
            <span className="text-[11px] font-normal text-neutral-400">
              {fonte.google ? "Google + CRM" : "só CRM"}
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              atualizar();
            }}
            disabled={loading}
            className="rounded border border-neutral-300 bg-white px-1.5 py-0.5 text-[11px] font-normal text-neutral-600 hover:bg-neutral-100 disabled:opacity-50"
          >
            {loading ? "Lendo..." : "Atualizar"}
          </button>
        </span>
      </summary>

      {hint && <p className="mt-1 text-[11px] text-neutral-500">{hint}</p>}
      {erro && <p className="mt-1 text-[11px] text-amber-700">{erro}</p>}
      {!erro && loading && dias.length === 0 && (
        <p className="mt-1 text-[11px] text-neutral-400">Olhando a agenda...</p>
      )}

      <div className="mt-1.5 space-y-1">
        {dias.map((dia) => (
          <div key={dia.dayKey} className="flex items-start gap-2">
            <span className="w-24 shrink-0 pt-0.5 text-[11px] font-medium text-neutral-600">{dia.titulo}</span>
            {dia.slots.length === 0 ? (
              <span className="pt-0.5 text-[11px] text-neutral-400">sem horário livre</span>
            ) : (
              <span className="flex flex-wrap gap-1">
                {dia.slots.map((s) => {
                  const on = selected.includes(s.iso);
                  const base = "rounded-full border px-2 py-0.5 text-[11px]";
                  if (!onPick) {
                    return (
                      <span key={s.iso} className={`${base} border-neutral-200 bg-white text-neutral-600`}>
                        {s.hora}
                      </span>
                    );
                  }
                  return (
                    <button
                      key={s.iso}
                      type="button"
                      onClick={() => onPick({ iso: s.iso, label: s.label }, dias)}
                      className={`${base} ${
                        on
                          ? "border-neutral-900 bg-neutral-900 text-white"
                          : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-100"
                      }`}
                    >
                      {s.hora}
                    </button>
                  );
                })}
              </span>
            )}
          </div>
        ))}
      </div>

      {avisos.map((a, i) => (
        <p key={i} className="mt-1 text-[11px] text-sky-700">
          {a}
        </p>
      ))}
    </details>
  );
}
