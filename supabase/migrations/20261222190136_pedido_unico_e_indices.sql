-- Um pedido de pagamento vivo por lançamento. Antes só o botão da tela
-- impedia dois pedidos para a mesma conta: duas abas (ou duas pessoas) ao
-- mesmo tempo geravam dois PIX. Agora o segundo pedido é recusado pelo banco.
create unique index if not exists payment_intents_um_vivo_por_lancamento
  on public.payment_intents (record_id)
  where status in ('PENDING_APPROVAL', 'AWAITING_APPROVAL');

-- Toda leitura do sistema filtra por empresa, e a tabela de lançamentos não
-- tinha índice por ela.
create index if not exists financial_records_tenant_idx on public.financial_records (tenant_id);
create index if not exists financial_records_conta_idx on public.financial_records (tenant_id, "bankId");
create index if not exists financial_records_assinatura_idx
  on public.financial_records (asaas_subscription_id) where asaas_subscription_id is not null;
create index if not exists clients_tenant_idx on public.clients (tenant_id);
create index if not exists profiles_tenant_idx on public.profiles (tenant_id);
create index if not exists tenant_members_tenant_idx on public.tenant_members (tenant_id);
