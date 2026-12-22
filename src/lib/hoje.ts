/**
 * "Hoje" do sistema: o dia em São Paulo, como AAAA-MM-DD.
 *
 * Nunca usar `new Date().toISOString().slice(0, 10)` para isso: é o dia em UTC,
 * e depois das 21h de Brasília já é amanhã — uma baixa do dia 31 caía no mês
 * seguinte. A regra é a mesma das funções do servidor (uma fonte só).
 */
import { hojeSP } from '../../supabase/functions/_shared/banco';

export const hojeISO = (agora?: Date): string => hojeSP(agora);

/** O mês corrente em São Paulo, como AAAA-MM. */
export const mesAtualISO = (agora?: Date): string => hojeSP(agora).slice(0, 7);
