-- Amarras da tabela de lançamentos. Até aqui ela aceitava qualquer coisa:
-- conta e cliente que não existem, pago sem data, texto vazio no lugar de nulo.

-- 1) Limpeza do que já está gravado, sem mudar nenhum número de tela:
--    texto vazio vira nulo, e pago sem data de pagamento recebe a data do
--    lançamento (é a que as telas já usavam nesse caso).
update public.financial_records set
  "bankId" = nullif(btrim("bankId"), ''),
  "companyId" = nullif(btrim("companyId"), ''),
  "rubricId" = nullif(btrim("rubricId"), ''),
  "revenueTypeId" = nullif(btrim("revenueTypeId"), ''),
  product_id = nullif(btrim(product_id), ''),
  "paymentDate" = nullif(btrim("paymentDate"), '')
where "bankId" = '' or "companyId" = '' or "rubricId" = '' or "revenueTypeId" = ''
   or product_id = '' or "paymentDate" = '';

update public.financial_records set "paymentDate" = left("dueDate", 10)
where status = 'Pago' and "paymentDate" is null and "dueDate" is not null;

-- 2) Daqui em diante todo lançamento entra arrumado, venha da tela, do sync ou
--    do webhook: datas só com o dia, vazio vira nulo, pago sempre tem data.
create or replace function public.normalizar_lancamento()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new."dueDate" := nullif(left(btrim(new."dueDate"), 10), '');
  new."competenceDate" := nullif(left(btrim(new."competenceDate"), 10), '');
  new."paymentDate" := nullif(left(btrim(new."paymentDate"), 10), '');
  new."bankId" := nullif(btrim(new."bankId"), '');
  new."companyId" := nullif(btrim(new."companyId"), '');
  new."rubricId" := nullif(btrim(new."rubricId"), '');
  new."revenueTypeId" := nullif(btrim(new."revenueTypeId"), '');
  new.product_id := nullif(btrim(new.product_id), '');
  new.supplier_id := nullif(btrim(new.supplier_id), '');
  if new.status = 'Pago' and new."paymentDate" is null then
    new."paymentDate" := coalesce(new."dueDate", to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD'));
  end if;
  return new;
end;
$$;
revoke execute on function public.normalizar_lancamento() from public, anon;

create or replace trigger a_normalizar_lancamento
  before insert or update on public.financial_records
  for each row execute function public.normalizar_lancamento();

-- 3) O que o lançamento tem de ser. Os dados de hoje já obedecem a tudo isto.
alter table public.financial_records
  alter column tenant_id set not null,
  alter column amount set not null,
  alter column type set not null,
  alter column status set not null;

alter table public.financial_records
  add constraint financial_records_tipo_chk check (type in ('Receita', 'Despesa')),
  add constraint financial_records_status_chk check (status in ('Pago', 'Pendente', 'Atrasado')),
  add constraint financial_records_sinal_chk
    check ((type = 'Receita' and amount >= 0) or (type = 'Despesa' and amount <= 0)),
  add constraint financial_records_datas_chk check (
    ("dueDate" is null or "dueDate" ~ '^\d{4}-\d{2}-\d{2}$')
    and ("competenceDate" is null or "competenceDate" ~ '^\d{4}-\d{2}-\d{2}$')
    and ("paymentDate" is null or "paymentDate" ~ '^\d{4}-\d{2}-\d{2}$')),
  add constraint financial_records_pago_com_data_chk check (status <> 'Pago' or "paymentDate" is not null);

-- 4) Ligações com os cadastros. Conta com lançamento e rubrica em uso não
--    podem ser apagadas; cliente apagado deixa o lançamento sem cliente.
--    As de conta e cliente entram sem conferir o passado: as empresas que
--    saíram têm 8 contas e 15 clientes órfãos. A conferência (VALIDATE) roda
--    no roteiro manual, depois de os dados delas saírem.
alter table public.financial_records
  add constraint financial_records_empresa_fk
    foreign key (tenant_id) references public.organization_settings(id),
  add constraint financial_records_rubrica_fk
    foreign key ("rubricId", tenant_id) references public.chart_of_accounts(id, tenant_id)
    on update cascade on delete restrict,
  add constraint financial_records_conta_fk
    foreign key ("bankId") references public.banks(id)
    on update cascade on delete restrict not valid,
  add constraint financial_records_cliente_fk
    foreign key ("companyId") references public.clients(id)
    on update cascade on delete set null not valid;
