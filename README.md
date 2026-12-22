# MirAI Finance (Ancóra)

Sistema financeiro da MirAI Consult: cobranças e pagamentos pelo Asaas, lançamentos, conciliação do extrato, DRE gerencial e fechamento do mês. Desde 22/12/2026 só a MirAI Consult usa o sistema.

## Como é feito

- **Tela**: React 19 + TypeScript + Vite, Tailwind compilado no build. Publicada pela Vercel a cada push na `main`.
- **Banco e login**: Supabase (projeto `ajdqvacuudavitiehopy`). Cada tabela é protegida por empresa (RLS).
- **Asaas**: quatro funções do Supabase em `supabase/functions/`.
  - `asaas-proxy`: tudo que a tela pede ao Asaas (cobrança, assinatura, PIX, TED, boleto). A chave do Asaas fica só aqui.
  - `asaas-webhook`: recebe os avisos do Asaas (cobrança paga, transferência feita).
  - `asaas-sync`: lê o extrato a cada 5 minutos e a conta inteira de hora em hora.
  - `asaas-transfer-approval`: segunda conferência de saque, chamada pelo Asaas quando a validação de saque está ligada no painel dele.
- **Outras funções**: `alerts-generate` (alertas diários do sino), `kaivaa-repasses` (repasses do MDT) e `uso-anthropic` (gasto de IA por chave; precisa do segredo `ANTHROPIC_ADMIN_KEY`).

## Regras que valem para o sistema todo

- **Visão de caixa, uma data por lançamento**: o mês do lançamento é o do DRE (`src/lib/dataLancamento.ts`).
- **"Hoje" é o dia em São Paulo**: sempre `hojeISO()` de `src/lib/hoje.ts`, nunca `new Date().toISOString()`.
- **Saldo de conta**: sempre `saldoDaConta()` de `src/lib/saldo.ts` (saldo inicial + o que já caiu na conta).
- **Leitura do banco nas funções**: sempre `lerTudo()` de `supabase/functions/_shared/banco.ts`. A API corta em 1.000 linhas sem avisar.
- **Um pedido de pagamento por lançamento**: garantido por índice único em `payment_intents`.
- **Mês fechado fica travado**: tabela `fechamentos` e gatilho `travar_mes_fechado`. Baixa e conciliação continuam valendo.
- **Histórico**: toda criação, alteração e exclusão das tabelas principais vai para a tabela `historico`.

## Rodar na máquina

```bash
npm install
npm run dev        # http://localhost:3000
npm run check      # tipos + testes das regras
npm run build      # o mesmo que a Vercel roda
```

O endereço e a chave pública do Supabase estão em `src/lib/supabaseClient.ts`; não há `.env`.

## Verificação e publicação

- **A cada push** o GitHub roda tipos, testes e build ([.github/workflows/verificar.yml](.github/workflows/verificar.yml)). O build da Vercel roda os mesmos testes: com regra quebrada, a versão nova não vai ao ar.
- **Testes das regras** ficam em `src/lib/__tests__/`. Regra nova entra com teste.
- **Funções do Supabase**: o GitHub publica as que mudam ([.github/workflows/publicar-funcoes.yml](.github/workflows/publicar-funcoes.yml)) quando o secret `SUPABASE_ACCESS_TOKEN` existe no repositório. Sem ele o passo só avisa, e a publicação é pelo terminal:
  `npx -y supabase@latest functions deploy <nome> --project-ref ajdqvacuudavitiehopy --use-api --yes`.
  Com o secret, **dar push em `supabase/functions/` é publicar em produção**, inclusive o código que movimenta dinheiro.
- **Mudanças de banco** ficam em `supabase/migrations/`, com o número de versão registrado no Supabase. O que apaga dados fica em `supabase/manual/`, para colar no SQL Editor.

## O que ainda não existe

- **Esquema base no repositório**: as migrações cobrem de dezembro de 2026 em diante. As tabelas originais foram criadas direto no Supabase, então não dá para montar um banco de teste só com o repo. Falta um `supabase db dump` (precisa de Docker) ou um branch do Supabase.
- **Ambiente de teste**: tudo é testado em produção. As regras têm teste automático; as telas, não.
