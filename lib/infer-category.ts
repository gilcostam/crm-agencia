/**
 * Palpite de categoria para leads cujo formulário não pergunta a
 * especialidade (o formulário novo do Meta, ver app/api/webhook/trello).
 *
 * É conservador de propósito: só responde quando o nome da empresa, do lead
 * ou o @ do Instagram traz uma palavra inequívoca. Sem isso devolve null, e
 * a categoria fica em branco para ser digitada no card (um palpite errado
 * mandaria a busca de concorrentes para o nicho errado).
 */
const RULES: Array<[RegExp, string]> = [
  [/odont|dentist|dental|ortodon|implant|endodon|periodon/, "dentista"],
  [/dermat|estetic|harmoniz|cosmet|botox|skin/, "clínica de estética"],
  [/fisio|pilates|quiropra/, "fisioterapia"],
  [/psico|terapeut|psiquiat/, "psicólogo"],
  [/nutri/, "nutricionista"],
  [/veterin|\bpet\b|petshop/, "clínica veterinária"],
  [/oftalm|otica|optica/, "oftalmologista"],
  [/ortoped|traumato/, "ortopedista"],
  [/pediatr/, "pediatra"],
  [/cardio/, "cardiologista"],
  [/ginecolog|obstet/, "ginecologista"],
  [/advoca|juridic/, "advogado"],
];

function normalize(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export function inferCategory(...sources: Array<string | null | undefined>): string | null {
  const text = sources.map(normalize).join(" ");
  if (!text.trim()) return null;
  for (const [pattern, category] of RULES) {
    if (pattern.test(text)) return category;
  }
  return null;
}
