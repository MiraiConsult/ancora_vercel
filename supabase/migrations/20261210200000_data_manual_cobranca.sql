-- Data da cobrança mudada na mão (ex.: pagamento que vale para outro mês).
-- O sync do Asaas reescreve dueDate/competenceDate a cada rodada; com
-- data_manual ele repete a data gravada em vez da do Asaas.
alter table public.financial_records
  add column if not exists data_manual boolean not null default false;
