"use client";

import { useState } from "react";

interface AnotacaoReuniaoProps {
  leadId: string;
  /** Anotação atual da reunião (vazia se ainda não escreveram nada). */
  value: string | null;
  /** Chamado depois que o servidor confirmou a gravação. */
  onSaved: (notes: string) => void;
  /** Mostra o campo recolhido (usado na janela de conversa, que já é cheia). */
  compact?: boolean;
}

const MAX = 4000;

/** Campo para registrar o que aconteceu na reunião com o lead: interesse,
 * pedido para falar de novo mais tarde, problema que ele relatou, objeção,
 * próximo passo combinado. É separado das "Observações" gerais, que também
 * recebem os registros automáticos do CRM (mensagens preparadas etc.), para a
 * anotação da reunião não se perder no meio delas. Grava só esse texto
 * (PATCH /api/leads/:id) e não envia mensagem a ninguém. */
export default function AnotacaoReuniao({ leadId, value, onSaved, compact }: AnotacaoReuniaoProps) {
  const [draft, setDraft] = useState(value ?? "");
  // Quando o valor de fora muda (lead trocado, ou salvo em outro lugar), o
  // campo acompanha, sem apagar o que está sendo digitado.
  const [lastValue, setLastValue] = useState(value ?? "");
  if ((value ?? "") !== lastValue) {
    setLastValue(value ?? "");
    setDraft(value ?? "");
  }

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const changed = draft.trim() !== (value ?? "").trim();

  async function save() {
    if (!changed || saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch(`/api/leads/${leadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meeting_notes: draft.trim() || null }),
      });
      if (!res.ok) throw new Error();
      onSaved(draft.trim());
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch {
      setError("Não consegui salvar a anotação. Tente de novo.");
    } finally {
      setSaving(false);
    }
  }

  const body = (
    <div onClick={(e) => e.stopPropagation()}>
      <textarea
        value={draft}
        maxLength={MAX}
        rows={compact ? 3 : 4}
        onChange={(e) => {
          setDraft(e.target.value);
          setSaved(false);
        }}
        placeholder="ex.: Interessado, mas pediu para falar de novo no fim do mês. / Problema: o perfil no Google foi suspenso."
        className="w-full resize-y rounded border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-800"
      />
      <div className="mt-1 flex items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={!changed || saving}
          className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-40"
        >
          {saving ? "Salvando..." : "Salvar anotação"}
        </button>
        {saved && <span className="text-[11px] text-emerald-700">Anotação salva.</span>}
        {error && <span className="text-[11px] text-amber-700">{error}</span>}
        {draft.length > MAX - 300 && (
          <span className="ml-auto text-[11px] text-neutral-400">
            {draft.length}/{MAX}
          </span>
        )}
      </div>
    </div>
  );

  if (!compact) {
    return (
      <div>
        <label className="mb-1 block text-xs font-medium uppercase tracking-wide text-neutral-500">
          Anotações da reunião
        </label>
        {body}
      </div>
    );
  }

  // Compacto: recolhido quando está vazio, aberto quando já tem anotação, para
  // quem conversa com o lead ver o que ficou combinado sem precisar procurar.
  return (
    <details open={Boolean(value?.trim())} className="mb-3 rounded-md border border-amber-200 bg-amber-50 p-2.5">
      <summary className="cursor-pointer text-[10px] font-medium uppercase tracking-wide text-amber-800">
        Anotações da reunião{value?.trim() ? "" : " (vazio)"}
      </summary>
      <div className="mt-2">{body}</div>
    </details>
  );
}
