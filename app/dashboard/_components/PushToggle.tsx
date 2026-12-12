"use client";

import { useEffect, useState } from "react";

type State = "loading" | "unsupported" | "needs-install" | "off" | "on" | "denied";

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function isIos() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/** Botão "Ativar avisos de novos leads" (Web Push, ver lib/push.ts). */
export default function PushToggle() {
  const [state, setState] = useState<State>("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      // iPhone só libera push com o CRM instalado na tela inicial.
      if (isIos() && !isStandalone()) return setState("needs-install");
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        return setState("unsupported");
      }
      if (Notification.permission === "denied") return setState("denied");
      try {
        const reg = await navigator.serviceWorker.register("/sw.js");
        const sub = await reg.pushManager.getSubscription();
        setState(sub && Notification.permission === "granted" ? "on" : "off");
      } catch {
        setState("unsupported");
      }
    })();
  }, []);

  async function enable() {
    setError(null);
    try {
      const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!publicKey) throw new Error("Chave de avisos não configurada no servidor.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setState(permission === "denied" ? "denied" : "off");
      const reg = await navigator.serviceWorker.register("/sw.js");
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        }));
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub.toJSON()),
      });
      if (res.status === 401) throw new Error("Sua sessão expirou. Atualize a página e faça login de novo.");
      if (!res.ok) throw new Error("Não consegui salvar a inscrição. Tente de novo.");
      setState("on");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao ativar os avisos.");
    }
  }

  async function disable() {
    setError(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscribe", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setState("off");
    } catch {
      setError("Erro ao desativar os avisos.");
    }
  }

  if (state === "loading" || state === "unsupported") return null;

  return (
    <div className="px-2 pb-1">
      {state === "needs-install" && (
        <p className="px-3 py-2 text-xs text-neutral-500">
          Pra receber avisos no iPhone: toque em Compartilhar → &quot;Adicionar à Tela de Início&quot; e abra o CRM
          por esse ícone.
        </p>
      )}
      {state === "denied" && (
        <p className="px-3 py-2 text-xs text-neutral-500">
          Avisos bloqueados neste aparelho. Libere nas configurações do navegador pra este site.
        </p>
      )}
      {state === "off" && (
        <button
          onClick={enable}
          className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900"
        >
          🔔 Ativar avisos de novos leads
        </button>
      )}
      {state === "on" && (
        <button
          onClick={disable}
          className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm font-medium text-green-700 hover:bg-neutral-100"
          title="Clique pra desativar os avisos neste aparelho"
        >
          🔔 Avisos ativados
        </button>
      )}
      {error && <p className="px-3 pb-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
