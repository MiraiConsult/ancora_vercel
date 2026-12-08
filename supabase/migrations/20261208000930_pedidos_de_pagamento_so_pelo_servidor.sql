-- Aplicada em produção em 07/12/2026, depois de publicar o asaas-proxy v22
-- (que passou a gravar os pedidos com a chave de serviço).

-- payment_intents é o que libera um saque na validação do Asaas
-- (asaas-transfer-approval). Antes qualquer usuário logado podia inserir e
-- alterar linhas nela; agora só as funções do servidor (chave de serviço)
-- escrevem. O app continua podendo ler os pedidos da própria empresa.
revoke insert, update, delete, truncate, references, trigger on public.payment_intents from anon, authenticated;
revoke select on public.payment_intents from anon;

alter policy payment_intents_tenant_policy on public.payment_intents
  to authenticated
  using (tenant_id = public.get_my_tenant_id())
  with check (false);
