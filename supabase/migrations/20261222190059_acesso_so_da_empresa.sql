-- Fecha o que um usuário logado de outra empresa (ou sem login) conseguia ver
-- ou chamar. Em 22/12/2026 só a MirAI Consult usa o sistema.

-- 1) Contas do Kaivaa: a política era "using (true)", então qualquer login lia
--    o nome de todos os clientes do Kaivaa. Agora só a empresa dona do produto.
alter policy kaivaa_contas_ler on public.kaivaa_contas
  using (exists (
    select 1 from public.products p
    where p.id::text = '76dce5c6-f450-4ce9-8ef9-282a138a3c33'
      and p.tenant_id = (select public.get_my_tenant_id())
  ));

-- 2) Perfis: a política tinha "or is_super_admin = true" olhando a LINHA, não
--    quem pergunta — todo login enxergava o perfil do super admin.
alter policy profiles_select on public.profiles
  using (tenant_id = (select public.get_my_tenant_id()) or id = (select auth.uid()));
alter policy profiles_update on public.profiles
  using (tenant_id = (select public.get_my_tenant_id()) or id = (select auth.uid()))
  with check (tenant_id = (select public.get_my_tenant_id()) or id = (select auth.uid()));

-- 3) As políticas repetidas e as três funções mortas (import_chart_of_accounts,
--    import_financial_records, ensure_tenant_column) são apagadas no roteiro
--    supabase/manual/20261222_colar_no_sql_editor.sql: o conector não roda DROP.
--    Aqui elas só perdem o acesso.
revoke execute on function
  public.import_chart_of_accounts(jsonb),
  public.import_financial_records(jsonb),
  public.ensure_tenant_column(text)
from public, anon, authenticated;

-- 4) Sem login só se chama o que precisa: a leitura do Kaivaa (confere a
--    própria chave) e as três funções que as políticas usam.
revoke execute on function
  public.grant_tenant_access(text, uuid, text),
  public.revoke_tenant_access(uuid, uuid),
  public.switch_tenant(uuid),
  public.tenant_access_list(uuid),
  public.my_tenants(),
  public.is_admin_of(uuid),
  public.handle_new_user(),
  public.set_tenant_id(),
  public.set_record_tenant_id(),
  public.set_revenue_type_tenant_id(),
  public.update_updated_at_column(),
  public.guard_profile_changes(),
  public.guard_org_settings_changes()
from public, anon;

grant execute on function
  public.grant_tenant_access(text, uuid, text),
  public.revoke_tenant_access(uuid, uuid),
  public.switch_tenant(uuid),
  public.tenant_access_list(uuid),
  public.my_tenants(),
  public.is_admin_of(uuid)
to authenticated, service_role;

-- 5) Caminho de busca fixo nas funções que ainda não tinham.
alter function public.get_my_tenant_id() set search_path = public;
alter function public.is_super_admin() set search_path = public;
alter function public.tenant_id() set search_path = public;
alter function public.set_tenant_id() set search_path = public;
alter function public.set_record_tenant_id() set search_path = public;
alter function public.set_revenue_type_tenant_id() set search_path = public;
alter function public.update_updated_at_column() set search_path = public;

-- 6) Cadastro fechado: a tela de login criava uma empresa nova para qualquer
--    pessoa. Usuário novo só entra convidado por um administrador (invite_user).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  user_tenant_id uuid;
  user_name_text text;
begin
  if new.raw_user_meta_data ->> 'company_name' is not null then
    raise exception 'O cadastro de novas empresas está fechado.' using errcode = '42501';
  end if;

  -- Convite: o administrador criou o usuário com a empresa no app_metadata.
  user_tenant_id := nullif(new.raw_app_meta_data ->> 'tenant_id', '')::uuid;
  user_name_text := new.raw_user_meta_data ->> 'name';

  if user_tenant_id is not null and user_name_text is not null then
    insert into public.profiles (id, tenant_id, name, email, role, permissions, avatar)
    values (
      new.id,
      user_tenant_id,
      user_name_text,
      new.email,
      coalesce(new.raw_user_meta_data ->> 'role', 'collaborator'),
      coalesce(new.raw_user_meta_data -> 'permissions', '{}'::jsonb),
      substring(user_name_text from 1 for 2)
    )
    on conflict (id) do nothing;
  end if;

  return new;
end;
$$;
