"use client";

import { useEffect, useMemo, useState } from "react";
import { Lead } from "@/lib/types";
import { sanitizeInternationalPhone } from "@/lib/international-phone";
import {
  NOTA_EMAIL_PREPARADO,
  NOTA_SMS_PREPARADO,
  OUTREACH_HOOK_LABELS,
  OUTREACH_STEP_LABELS,
  OutreachChannel,
  OutreachHook,
  OutreachLanguage,
  OutreachStep,
  buildOutreachMessage,
  isPlausibleEmail,
  readLeadSheetData,
  smsSegments,
} from "@/lib/outreach-templates";

// Mesma chave do composer de WhatsApp: o nome é um só, digitado uma vez.
const CONSULTANT_NAME_KEY = "nolimits_crm_wa_consultor_nome";
const POSTAL_ADDRESS_KEY = "nolimits_crm_us_postal_address";
const SENDER_EMAIL_KEY = "nolimits_crm_us_sender_email";

/**
 * Janela de SMS e e-mail pra leads dos EUA/Canadá (ver lib/outreach-templates.ts
 * pro porquê). Não envia nada: monta o texto e abre o app de mensagens ou de
 * e-mail já preenchido, e a pessoa aperta enviar. Cada abertura vira uma nota
 * na timeline do lead, que também conta como "contato registrado" na travessa
 * de perda sem contato.
 */
export default function OutreachModal({
  lead,
  channel,
  onClose,
  onLogged,
}: {
  lead: Lead;
  channel: OutreachChannel;
  onClose: () => void;
  onLogged?: () => void;
}) {
  const isSms = channel === "sms";
  const digits = sanitizeInternationalPhone(lead.phone);

  const [language, setLanguage] = useState<OutreachLanguage>(lead.outreach_language === "pt" ? "pt" : "en");
  const [step, setStep] = useState<OutreachStep>("primeiro");
  // Dados que a planilha de prospecção já trouxe (avaliações, fato conferido, nível).
  const sheet = useMemo(() => readLeadSheetData(lead.raw_payload), [lead.raw_payload]);
  const [hook, setHook] = useState<OutreachHook>(() =>
    sheet.fatoEn || sheet.fatoPt
      ? "fato_verificado"
      : sheet.nivel === "B"
      ? "sem_site"
      : sheet.nivel === "C"
      ? "site_fraco"
      : "generico"
  );
  const [contato, setContato] = useState("");
  const [avaliacoes, setAvaliacoes] = useState(sheet.avaliacoes);
  const [consultor, setConsultor] = useState("");
  const [endereco, setEndereco] = useState("");
  const [emailRemetente, setEmailRemetente] = useState("");
  const [toEmail, setToEmail] = useState(lead.email ?? "");
  const [emailSaved, setEmailSaved] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [bodyEdited, setBodyEdited] = useState<string | null>(null);
  const [subjectEdited, setSubjectEdited] = useState<string | null>(null);
  const [copied, setCopied] = useState<"body" | "subject" | null>(null);
  const [logging, setLogging] = useState(false);

  useEffect(() => {
    setConsultor(window.localStorage.getItem(CONSULTANT_NAME_KEY) ?? "");
    setEndereco(window.localStorage.getItem(POSTAL_ADDRESS_KEY) ?? "");
    setEmailRemetente(window.localStorage.getItem(SENDER_EMAIL_KEY) ?? "");
  }, []);

  function handleConsultorChange(value: string) {
    setConsultor(value);
    window.localStorage.setItem(CONSULTANT_NAME_KEY, value);
  }

  function handleEnderecoChange(value: string) {
    setEndereco(value);
    window.localStorage.setItem(POSTAL_ADDRESS_KEY, value);
  }

  function handleEmailRemetenteChange(value: string) {
    setEmailRemetente(value);
    window.localStorage.setItem(SENDER_EMAIL_KEY, value);
  }

  function handleLanguageChange(next: OutreachLanguage) {
    setLanguage(next);
    setBodyEdited(null);
    setSubjectEdited(null);
    // Lembra a escolha no lead, igual ao composer de WhatsApp. Melhor esforço.
    fetch(`/api/leads/${lead.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ outreach_language: next }),
    }).catch(() => {});
  }

  const generated = useMemo(
    () =>
      buildOutreachMessage(channel, step, hook, language, {
        contato: contato.trim(),
        negocio: lead.full_name?.trim() || (language === "pt" ? "o seu negócio" : "your business"),
        cidade: lead.city?.trim() ?? "",
        categoria: lead.category?.trim() ?? "",
        avaliacoes: avaliacoes.replace(/\D/g, ""),
        fato: language === "pt" ? sheet.fatoPt || sheet.fatoEn : sheet.fatoEn || sheet.fatoPt,
        consultor: consultor.trim(),
        endereco,
        emailRemetente,
      }),
    [channel, step, hook, language, sheet, contato, avaliacoes, consultor, endereco, emailRemetente, lead.full_name, lead.city, lead.category]
  );

  const body = bodyEdited ?? generated.body;
  const subject = subjectEdited ?? generated.subject;
  const edited = bodyEdited !== null || subjectEdited !== null;
  const sms = isSms ? smsSegments(body) : null;

  const emailOk = isPlausibleEmail(toEmail);
  const addressOk = endereco.trim().length >= 8;
  // Sem o nome, o texto sairia com o marcador "[seu nome]": trava os dois canais.
  const blockReason = !consultor.trim()
    ? 'Preencha "Seu nome": ele assina a mensagem.'
    : isSms
    ? null
    : !emailOk
    ? "Informe o e-mail do lead."
    : !addressOk
    ? "Preencha o endereço postal (a lei CAN-SPAM exige no rodapé)."
    : null;

  async function logEvent(finalText: string) {
    setLogging(true);
    try {
      await fetch(`/api/leads/${lead.id}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "note",
          message: `${isSms ? NOTA_SMS_PREPARADO : NOTA_EMAIL_PREPARADO} (${OUTREACH_STEP_LABELS[step]}${
            isSms ? "" : `, assunto "${subject}"`
          }): "${finalText.slice(0, 200)}${finalText.length > 200 ? "…" : ""}"`,
        }),
      });
      onLogged?.();
    } catch {
      // melhor esforço: o app já abriu, a nota é só histórico
    } finally {
      setLogging(false);
    }
  }

  function handleOpenSms() {
    if (!digits || !body.trim() || blockReason) return;
    // iPhone/iPad/Mac pedem "&body=", Android e o resto pedem "?body=".
    const apple = /iPhone|iPad|Macintosh|Mac OS/i.test(navigator.userAgent);
    window.location.href = `sms:+${digits}${apple ? "&" : "?"}body=${encodeURIComponent(body)}`;
    logEvent(body);
  }

  function handleOpenGmail() {
    if (blockReason) return;
    const url =
      `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(toEmail.trim())}` +
      `&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.open(url, "_blank", "noopener,noreferrer");
    logEvent(body);
  }

  function handleOpenMailApp() {
    if (blockReason) return;
    window.location.href =
      `mailto:${encodeURIComponent(toEmail.trim())}?subject=${encodeURIComponent(subject)}` +
      `&body=${encodeURIComponent(body)}`;
    logEvent(body);
  }

  async function handleCopy(which: "body" | "subject") {
    try {
      await navigator.clipboard.writeText(which === "body" ? body : subject);
      setCopied(which);
      setTimeout(() => setCopied((c) => (c === which ? null : c)), 2000);
    } catch {
      // clipboard pode falhar em contexto não seguro
    }
  }

  async function handleSaveEmail() {
    if (!emailOk) return;
    setSavingEmail(true);
    try {
      const res = await fetch(`/api/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: toEmail.trim() }),
      });
      if (res.ok) {
        setEmailSaved(true);
        onLogged?.();
      }
    } catch {
      // sem tratamento: o botão volta ao normal e dá pra tentar de novo
    } finally {
      setSavingEmail(false);
    }
  }

  const inputCls = "w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm";
  const labelCls = "mb-1 block text-[10px] font-medium uppercase tracking-wide text-neutral-500";

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h3 className="font-serif text-lg text-neutral-900">
              {isSms ? "SMS" : "E-mail"}: {lead.full_name || "Sem nome"}
            </h3>
            <p className="text-xs text-neutral-400">
              {isSms ? lead.phone || "sem telefone" : lead.email || "sem e-mail cadastrado"}
            </p>
            <div className="mt-1.5 inline-flex overflow-hidden rounded-md border border-sky-300">
              {(["en", "pt"] as const).map((l, i) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => handleLanguageChange(l)}
                  className={`px-2 py-0.5 text-[11px] font-medium ${i > 0 ? "border-l border-sky-300" : ""} ${
                    language === l ? "bg-sky-600 text-white" : "bg-white text-sky-700 hover:bg-sky-50"
                  }`}
                >
                  {l === "en" ? "English" : "Português"}
                </button>
              ))}
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-lg leading-none text-neutral-400 hover:text-neutral-900"
            aria-label="Fechar"
          >
            ✕
          </button>
        </div>

        <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block">
            <span className={labelCls}>Toque</span>
            <select
              value={step}
              onChange={(e) => {
                setStep(e.target.value as OutreachStep);
                setBodyEdited(null);
                setSubjectEdited(null);
              }}
              className={inputCls}
            >
              {(Object.keys(OUTREACH_STEP_LABELS) as OutreachStep[]).map((s) => (
                <option key={s} value={s}>
                  {OUTREACH_STEP_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Seu nome</span>
            <input
              type="text"
              value={consultor}
              onChange={(e) => handleConsultorChange(e.target.value)}
              placeholder="ex.: Gil"
              className={inputCls}
            />
          </label>
          {step === "primeiro" && (
            <label className="block sm:col-span-2">
              <span className={labelCls}>Observação (marque só uma que você conferiu)</span>
              <select
                value={hook}
                onChange={(e) => {
                  setHook(e.target.value as OutreachHook);
                  setBodyEdited(null);
                  setSubjectEdited(null);
                }}
                className={inputCls}
              >
                {(Object.keys(OUTREACH_HOOK_LABELS) as OutreachHook[]).map((h) => (
                  <option key={h} value={h}>
                    {OUTREACH_HOOK_LABELS[h]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="block">
            <span className={labelCls}>Primeiro nome do dono (opcional)</span>
            <input
              type="text"
              value={contato}
              onChange={(e) => setContato(e.target.value)}
              placeholder="ex.: Mike"
              className={inputCls}
            />
          </label>
          <label className="block">
            <span className={labelCls}>Avaliações no Google (opcional)</span>
            <input
              type="text"
              inputMode="numeric"
              value={avaliacoes}
              onChange={(e) => setAvaliacoes(e.target.value)}
              placeholder="ex.: 42"
              className={inputCls}
            />
          </label>
          {!isSms && (
            <>
              <label className="block sm:col-span-2">
                <span className={labelCls}>E-mail do lead</span>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={toEmail}
                    onChange={(e) => {
                      setToEmail(e.target.value);
                      setEmailSaved(false);
                    }}
                    placeholder="owner@business.com"
                    className={inputCls}
                  />
                  {emailOk && toEmail.trim() !== (lead.email ?? "") && !emailSaved && (
                    <button
                      type="button"
                      onClick={handleSaveEmail}
                      disabled={savingEmail}
                      className="shrink-0 rounded-md border border-neutral-300 px-2 py-1 text-[11px] font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50"
                    >
                      {savingEmail ? "Salvando..." : "Salvar no lead"}
                    </button>
                  )}
                  {emailSaved && <span className="shrink-0 self-center text-[11px] text-emerald-600">Salvo</span>}
                </div>
              </label>
              <label className="block sm:col-span-2">
                <span className={labelCls}>Seu e-mail na assinatura (opcional)</span>
                <input
                  type="email"
                  value={emailRemetente}
                  onChange={(e) => handleEmailRemetenteChange(e.target.value)}
                  placeholder="voce@seudominio.com"
                  className={inputCls}
                />
                <span className="mt-0.5 block text-[10px] text-neutral-400">
                  É o endereço para onde o lead responde. Fica salvo neste navegador, não no código.
                </span>
              </label>
              <label className="block sm:col-span-2">
                <span className={labelCls}>Endereço postal da No Limits (rodapé obrigatório, CAN-SPAM)</span>
                <input
                  type="text"
                  value={endereco}
                  onChange={(e) => handleEnderecoChange(e.target.value)}
                  placeholder="rua, número, cidade, estado, CEP, país"
                  className={inputCls}
                />
                <span className="mt-0.5 block text-[10px] text-neutral-400">
                  Fica salvo neste navegador, você preenche uma vez só.
                </span>
              </label>
            </>
          )}
        </div>

        {!isSms && (
          <div className="mb-2">
            <label className={labelCls}>Assunto</label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubjectEdited(e.target.value)}
              className={inputCls}
            />
          </div>
        )}

        <textarea
          value={body}
          onChange={(e) => setBodyEdited(e.target.value)}
          rows={isSms ? 7 : 14}
          className="mb-1 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm text-neutral-800"
        />
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {sms ? (
            <span className={`text-[11px] ${sms.segments > 2 ? "text-amber-700" : "text-neutral-400"}`}>
              {sms.chars} caracteres, {sms.segments} {sms.segments === 1 ? "mensagem" : "mensagens"} na operadora
              {sms.unicode ? " (acentos reduzem o limite por mensagem)" : ""}
            </span>
          ) : (
            <span />
          )}
          {edited && (
            <button
              type="button"
              onClick={() => {
                setBodyEdited(null);
                setSubjectEdited(null);
              }}
              className="text-[11px] text-neutral-400 underline decoration-dotted hover:text-neutral-700"
            >
              Restaurar texto do modelo
            </button>
          )}
        </div>
        {edited && (
          <p className="mb-3 text-[11px] text-amber-700">
            Texto editado à mão: mudar os campos acima não altera mais a mensagem até restaurar o modelo.
          </p>
        )}

        {isSms && !digits && (
          <p className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Este lead não tem um telefone dos EUA/Canadá válido, então o botão de SMS fica desligado. Copie o texto
            se quiser mandar por outro caminho.
          </p>
        )}
        {blockReason && (
          <p className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {blockReason}
          </p>
        )}

        <div className="mb-3 flex flex-wrap gap-2">
          {isSms ? (
            <button
              type="button"
              onClick={handleOpenSms}
              disabled={!digits || !body.trim() || Boolean(blockReason) || logging}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
            >
              Abrir app de mensagens (SMS)
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handleOpenGmail}
                disabled={Boolean(blockReason) || logging}
                className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
              >
                Abrir no Gmail
              </button>
              <button
                type="button"
                onClick={handleOpenMailApp}
                disabled={Boolean(blockReason) || logging}
                className="inline-flex items-center gap-1.5 rounded-md border border-sky-300 px-3 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-50"
              >
                Abrir app de e-mail
              </button>
              <button
                type="button"
                onClick={() => handleCopy("subject")}
                className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
              >
                {copied === "subject" ? "Copiado!" : "Copiar assunto"}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => handleCopy("body")}
            className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
          >
            {copied === "body" ? "Copiado!" : isSms ? "Copiar" : "Copiar texto"}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
          >
            Fechar
          </button>
        </div>

        <p className="text-[11px] leading-relaxed text-neutral-400">
          {isSms
            ? "Nada é enviado sozinho: o app de mensagens abre com o texto pronto e você aperta enviar. Um SMS por vez, para número comercial; o texto já traz a saída STOP. Em computador, o SMS só sai pelo Mac se o iPhone estiver com o envio de mensagens de texto ativado."
            : "Nada é enviado sozinho: o e-mail abre pronto e você aperta enviar. O rodapé com endereço e a saída \"no\" já está no texto. Use um domínio de envio separado e mande no máximo 10 a 15 por dia."}{" "}
          Cada abertura vira uma nota na linha do tempo do lead.
        </p>
      </div>
    </div>
  );
}
