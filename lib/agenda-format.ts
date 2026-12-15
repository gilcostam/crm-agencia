/** Junta os horários do convite: "hoje às 15h30 ou amanhã às 10h".
 * Fica fora de lib/agenda.ts porque aquele arquivo usa `crypto` (servidor) e
 * o composer, que roda no navegador, também precisa desta função. */
export function joinInvite(slots: Array<{ label: string }>): string {
  const labels = slots.map((s) => s.label);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} ou ${labels[labels.length - 1]}`;
}
