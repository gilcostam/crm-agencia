"use client";

import { useState } from "react";
import { STATUS_LABELS, type Lead } from "@/lib/types";
import { buildLeadReport } from "@/lib/lead-report";

/** Botão "Relatório do lead" da ficha: mostra os dados organizados na tela,
 * com um botão pra copiar tudo de uma vez. */
export function RelatorioLead({ lead }: { lead: Lead }) {
  const [open, setOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");

  const report = open ? buildLeadReport(lead, STATUS_LABELS[lead.status] ?? lead.status) : null;

  async function copy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report.text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  function close() {
    setOpen(false);
    setCopyState("idle");
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
      >
        📋 Relatório do lead
      </button>

      {report && (
        // stopPropagation: sem ele, o clique sobe até o fundo da ficha e a fecha junto.
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4"
          onClick={(e) => {
            e.stopPropagation();
            close();
          }}
        >
          <div
            role="dialog"
            aria-label="Relatório do lead"
            className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-xl bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3">
              <h3 className="text-sm font-semibold text-neutral-900">Relatório do lead</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={copy}
                  className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-700"
                >
                  {copyState === "copied" ? "Copiado ✓" : "Copiar tudo"}
                </button>
                <button
                  type="button"
                  onClick={close}
                  className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                >
                  Fechar
                </button>
              </div>
            </div>
            {copyState === "failed" && (
              <p className="px-5 pt-3 text-xs text-red-600">
                Não consegui copiar sozinho. Selecione o texto abaixo e copie.
              </p>
            )}
            <div className="select-text overflow-y-auto px-5 py-4 text-sm text-neutral-800">
              {report.sections.map((section) => (
                <section key={section.title} className="mb-4 last:mb-0">
                  <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-500">
                    {section.title}
                  </h4>
                  {section.rows.map((row, i) => (
                    <p key={`${row.label}-${i}`} className="whitespace-pre-line break-words py-0.5">
                      <span className="font-medium">{row.label}:</span> {row.value}
                    </p>
                  ))}
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
