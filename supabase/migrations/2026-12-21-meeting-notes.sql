-- Anotações da reunião com o lead (interesse, pedido de retorno mais tarde,
-- problema relatado, próximo passo combinado).
--
-- Separado de `notes` (observações gerais), que também recebe registros
-- automáticos do CRM, para a anotação da reunião não se perder no meio deles.
--
-- Rodar no SQL Editor do Supabase. É aditivo e idempotente: não altera
-- nenhuma linha existente e pode ser executado duas vezes sem erro.

alter table public.leads
  add column if not exists meeting_notes text;

comment on column public.leads.meeting_notes is
  'O que aconteceu na reunião com o lead: interesse, pedido de retorno, problema relatado, próximo passo.';
