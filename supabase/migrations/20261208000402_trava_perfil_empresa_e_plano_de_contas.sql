-- Aplicada em produção em 07/12/2026.

-- 1) PERFIL
-- Antes, a política profiles_update deixava qualquer usuário logado reescrever a
-- própria linha inteira: empresa (tenant_id), papel (role), permissões e
-- is_super_admin. Como as funções do Asaas confiavam nesse perfil, bastava
-- trocar o tenant_id para passar a operar a conta Asaas de outra empresa.
-- Agora essas colunas só mudam por quem pode.
create or replace function public.guard_profile_changes()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_tenant uuid;
  v_admin boolean;
begin
  -- Só vale para chamadas diretas do app. As funções do banco (switch_tenant,
  -- invite_user, handle_new_user) e a chave de serviço rodam com outro papel.
  if current_user not in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    v_tenant := new.tenant_id;
  else
    v_tenant := old.tenant_id;
  end if;

  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.tenant_id = v_tenant
  ) into v_admin;

  if tg_op = 'INSERT' then
    if not v_admin or coalesce(new.is_super_admin, false) then
      raise exception 'Somente um administrador pode cadastrar usuários.' using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if not v_admin or old.id = auth.uid() then
      raise exception 'Somente um administrador pode remover outro usuário.' using errcode = '42501';
    end if;
    return old;
  end if;

  if new.id is distinct from old.id
     or new.tenant_id is distinct from old.tenant_id
     or coalesce(new.is_super_admin, false) is distinct from coalesce(old.is_super_admin, false) then
    raise exception 'A empresa e o nível de acesso do perfil não podem ser alterados por aqui.' using errcode = '42501';
  end if;

  if not v_admin then
    if old.id is distinct from auth.uid() then
      raise exception 'Somente um administrador pode alterar outro usuário.' using errcode = '42501';
    end if;
    if new.role is distinct from old.role or new.permissions is distinct from old.permissions then
      raise exception 'Somente um administrador pode alterar papel e permissões.' using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

create trigger guard_profile_changes
  before insert or update or delete on public.profiles
  for each row execute function public.guard_profile_changes();

-- 2) DADOS DA EMPRESA
-- Qualquer membro podia alterar organization_settings, inclusive desligar
-- require_payment_approval. Agora só administrador da própria empresa.
create or replace function public.guard_org_settings_changes()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if new.id is distinct from old.id then
    raise exception 'O identificador da empresa não pode ser alterado.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.tenant_id = old.id
  ) then
    raise exception 'Somente um administrador pode alterar os dados da empresa.' using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger guard_org_settings_changes
  before update on public.organization_settings
  for each row execute function public.guard_org_settings_changes();

-- 3) PLANO DE CONTAS
-- A política de inserção só exigia tenant_id preenchido, para qualquer papel:
-- dava para gravar rubrica na empresa dos outros. Passa a exigir a própria.
alter policy chart_of_accounts_insert on public.chart_of_accounts
  with check (tenant_id = public.get_my_tenant_id());
