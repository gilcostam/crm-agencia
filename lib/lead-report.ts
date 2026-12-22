import type { Lead } from "@/lib/types";

/**
 * Relatório do lead: junta tudo o que o CRM sabe sobre ele (contato, respostas
 * do formulário e anotações) num texto organizado, pra ser lido na tela e
 * colado numa IA na hora de preparar a abordagem.
 *
 * As respostas do formulário não têm coluna própria: ficam no `raw_payload`,
 * em formatos diferentes conforme a origem (card do Trello, formulário do
 * Meta ou linha de planilha). Aqui os três viram a mesma lista.
 */

export interface LeadReportRow {
  label: string;
  value: string;
}

export interface LeadReportSection {
  title: string;
  rows: LeadReportRow[];
}

/** Rótulos do card do Trello que ficam mais claros em português. */
const FORM_LABELS: Record<string, string> = {
  name: "Nome",
  company: "Empresa/Clínica",
  city: "Cidade",
  phone: "Telefone",
  specialty: "Especialidade",
  "has google my business?": "Tem Google Meu Negócio?",
  "biggest challenge": "Maior desafio",
  "e-mail": "E-mail",
};

/** Identificadores internos do Meta: não dizem nada sobre o lead. */
const TECHNICAL_FIELDS = new Set(["formulário (id)", "anúncio (id)"]);

type Field = [string, string];

function fieldsFromTrelloDesc(desc: string): Field[] {
  const fields: Field[] = [];
  for (const raw of desc.split("\n")) {
    const line = raw.trim();
    const match = /^\*\*([^*]+?):\*\*\s*(.*)$/.exec(line);
    if (match) {
      fields.push([match[1].trim(), match[2].trim()]);
    } else if (line && fields.length) {
      // Resposta aberta que quebrou em mais de uma linha.
      const last = fields[fields.length - 1];
      last[1] = last[1] ? `${last[1]}\n${line}` : line;
    }
  }
  return fields;
}

function formFields(payload: unknown): Field[] {
  if (!payload || typeof payload !== "object") return [];
  const p = payload as {
    trello_card?: { desc?: string };
    field_data?: { name?: string; values?: string[] }[];
    csv_row?: Record<string, unknown>;
  };
  if (p.trello_card?.desc) return fieldsFromTrelloDesc(p.trello_card.desc);
  if (Array.isArray(p.field_data)) {
    return p.field_data.map((f) => [f.name ?? "", (f.values ?? []).join(", ")]);
  }
  if (p.csv_row) {
    return Object.entries(p.csv_row).map(([k, v]) => [k, String(v ?? "")]);
  }
  return [];
}

/** Respostas de múltipla escolha chegam com "_" no lugar dos espaços. Links,
 * e-mails e @perfis ficam como vieram, porque neles o "_" é de verdade. */
function readable(value: string): string {
  const v = value.trim();
  if (!v.includes("_") || /@|:\/\/|www\.|\.com/i.test(v)) return v;
  return v.replace(/_/g, " ").replace(/ {2,}/g, " ").trim();
}

const normalize = (v: string) => v.toLowerCase().replace(/[_\s]+/g, " ").trim();
const digits = (v: string) => v.replace(/\D/g, "");

function sameValue(a: string, b: string): boolean {
  if (normalize(a) === normalize(b)) return true;
  // Telefone: "+55 (31) 9..." e "5531 9..." são o mesmo número.
  return digits(a).length >= 8 && digits(a) === digits(b);
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function buildLeadReport(
  lead: Lead,
  statusLabel: string
): { sections: LeadReportSection[]; text: string } {
  const rows = (pairs: [string, string | null | undefined][]): LeadReportRow[] =>
    pairs
      .filter(([, value]) => value && value.trim())
      .map(([label, value]) => ({ label, value: value!.trim() }));

  const contact = rows([
    ["Nome", lead.full_name],
    ["Telefone", lead.phone],
    ["E-mail", lead.email],
    ["Instagram", lead.instagram ? `@${lead.instagram}` : null],
    ["Cidade", lead.city],
    ["Categoria", lead.category],
  ]);

  // Resposta igual ao que já está no contato não se repete. Se for diferente
  // (dado corrigido no CRM), as duas aparecem e nada se perde.
  const known = contact.map((r) => r.value);
  const answers: LeadReportRow[] = [];
  for (const [rawLabel, rawValue] of formFields(lead.raw_payload)) {
    const key = rawLabel.trim().toLowerCase();
    const value = readable(rawValue);
    if (!key || !value || TECHNICAL_FIELDS.has(key)) continue;
    if (known.some((k) => sameValue(k, value))) continue;
    const header = rawLabel.trim();
    const label = FORM_LABELS[key] ?? header.charAt(0).toUpperCase() + header.slice(1);
    answers.push({ label, value });
  }

  // As observações dos leads do Trello repetem as respostas acima: ficam só
  // as linhas que trazem algo novo.
  const shown = [...known, ...answers.map((a) => a.value)];
  const notes = (lead.notes ?? "")
    .split("\n")
    .filter((line) => {
      const l = line.trim();
      if (!l || l.startsWith("Lista original no Trello:")) return false;
      const value = l.slice(l.indexOf(":") + 1);
      return !shown.some((s) => sameValue(s, value));
    })
    .join("\n");

  const crm = rows([
    ["Status", statusLabel],
    ["Origem", lead.source],
    ["Recebido em", formatDateTime(lead.created_at)],
    ["Reunião marcada para", formatDateTime(lead.meeting_datetime)],
    ["Anotações da reunião", lead.meeting_notes],
    ["Observações", notes],
  ]);

  const sections = [
    { title: "Contato", rows: contact },
    { title: "Respostas do formulário", rows: answers },
    { title: "No CRM", rows: crm },
  ].filter((s) => s.rows.length > 0);

  const text = sections
    .map((s) => `${s.title.toUpperCase()}\n${s.rows.map((r) => `${r.label}: ${r.value}`).join("\n")}`)
    .join("\n\n");

  return { sections, text };
}
