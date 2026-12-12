import type { SupabaseClient } from "@supabase/supabase-js";
import * as webpush from "web-push";

/**
 * Avisos push de "novo lead chegou" (Web Push, grátis, funciona com o CRM
 * fechado). Requer NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e
 * VAPID_SUBJECT no ambiente; sem elas vira no-op (loga e segue), nunca
 * quebra o fluxo que chamou — mesmo contrato "nunca lança" de
 * lib/whatsapp-automation.ts e lib/serper.ts.
 */

type NewLeadInfo = {
  full_name: string | null;
  city: string | null;
  source?: string | null;
};

let configured = false;

function ensureConfigured(): boolean {
  if (configured) return true;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return false;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  configured = true;
  return true;
}

export async function notifyNewLead(
  supabase: SupabaseClient,
  lead: NewLeadInfo
): Promise<void> {
  try {
    if (!ensureConfigured()) {
      console.warn("notifyNewLead: variáveis VAPID não configuradas, aviso push não enviado.");
      return;
    }

    const { data: subs, error } = await supabase
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth");
    if (error) {
      console.error("notifyNewLead: erro ao buscar inscrições:", error.message);
      return;
    }
    if (!subs || subs.length === 0) return;

    const name = lead.full_name?.trim() || "Lead sem nome";
    const where = lead.city?.trim() ? ` (${lead.city.trim()})` : "";
    const payload = JSON.stringify({
      title: "Novo lead chegou!",
      body: `${name}${where}`,
      url: "/dashboard",
    });

    const deadIds: string[] = [];
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload
          );
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            deadIds.push(sub.id);
          } else {
            console.error("notifyNewLead: falha ao enviar push:", err);
          }
        }
      })
    );

    if (deadIds.length > 0) {
      await supabase.from("push_subscriptions").delete().in("id", deadIds);
    }
  } catch (err) {
    console.error("notifyNewLead: erro inesperado:", err);
  }
}
