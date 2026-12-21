"use client";

import { useState } from "react";

interface CategoriaEditavelProps {
  leadId: string;
  /** Categoria atual do lead (pode estar vazia ou errada). */
  value: string | null;
  /** Chamado depois que o servidor confirmou a gravação. */
  onSaved: (category: string) => void;
  /** Texto de ajuda sob o campo. */
  hint?: string;
}

/** Campo para corrigir a categoria do lead (ex.: "dentista", "ortodontista").
 * A categoria é o que a busca de concorrentes usa; quando o formulário traz
 * errada ou vazia, a busca não funciona, e é aqui que ela corrige. Grava só a
 * categoria (PATCH /api/leads/:id) e não envia mensagem a ninguém. */
export default function CategoriaEditavel({ leadId, value, onSaved, hint }: CategoriaEditavelProps) {
  const [draft, setDraft] = useState(value ?? "");
  // Quando o valor de fora muda (lead trocado, ou salvo em outro lugar),
  // o campo acompanha, sem apagar o que ela está digitando.
  const [lastValue, setLastValue] = useState(value ?? "");
  if ((value ?? "") !== lastValue) {
    setLastValue(value ?? "");
    setDraft(value ?? "");
  }

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const trimmed = draft.trim();
  const changed = trimmed !== (value ?? "").trim();

  async function save() {
    if (!trimmed || !changed || saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch(`/api/leads/${leadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: trimmed }),
      });
      if (!res.ok) throw new Error();
      onSaved(trimmed);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch {
      setError("Não consegui salvar a categoria. Tente de novo.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <div className="flex gap-1.5">
        <input
          type="text"
          value={draft}
          maxLength={80}
          onChange={(e) => {
            setDraft(e.target.value);
            setSaved(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
          placeholder="ex.: dentista, ortodontista, dermatologista"
          className="min-w-0 flex-1 rounded border border-neutral-300 bg-white px-2 py-1 text-sm text-neutral-800"
        />
        <button
          type="button"
          onClick={save}
          disabled={!trimmed || !changed || saving}
          className="rounded-md bg-neutral-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-40"
        >
          {saving ? "Salvando..." : "Salvar"}
        </button>
      </div>
      {saved && <p className="mt-0.5 text-[11px] text-emerald-700">Categoria salva.</p>}
      {error && <p className="mt-0.5 text-[11px] text-amber-700">{error}</p>}
      {hint && !saved && !error && <p className="mt-0.5 text-[11px] text-neutral-400">{hint}</p>}
    </div>
  );
}
