-- Perito Legislação FB · tabelas iniciais no Supabase (substitui o D1)
--
-- O projeto Supabase é COMPARTILHADO com outros apps da FB (o Auth é um só). Por isso:
--   * tudo deste app tem o prefixo pl_ (tabelas, funções, índices e gatilho);
--   * o gatilho em auth.users só age para usuários criados por este app (app_metadata.pl_app = 'perito');
--   * desativar alguém é só ativo = false em pl_profiles (nunca ban, que bloquearia a pessoa em todos os apps);
--   * excluir alguém apaga só o perfil e o histórico daqui; o login (auth.users) continua existindo.
-- RLS ligado em todas as tabelas. O Worker usa o token do próprio usuário,
-- então o banco garante que cada consultor só enxerga as próprias conversas.

-- pgvector: usado pelos trechos da base (etapa 4a). Fica aqui para existir antes de qualquer tabela que o use.
create extension if not exists vector with schema extensions;

-- ---------- Perfis ----------

create table public.pl_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  nome text not null default '',
  papel text not null default 'consultor' check (papel in ('admin', 'consultor')),
  ativo boolean not null default false,
  deve_trocar_senha boolean not null default true,
  criado_em timestamptz not null default now(),
  ultimo_acesso_em timestamptz
);

-- Cria o perfil junto com o usuário, só para quem foi criado por este app.
-- app_metadata só é gravado com a chave secreta (Edge Function pl-admin-usuarios);
-- o próprio usuário não consegue defini-lo. Usuários dos outros apps da FB são ignorados.
create function public.pl_criar_perfil()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.pl_profiles (id, email, nome, ativo)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data ->> 'nome', ''), true)
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger pl_ao_criar_usuario
after insert on auth.users
for each row
when (new.raw_app_meta_data ->> 'pl_app' = 'perito')
execute function public.pl_criar_perfil();

-- A API de administração do Auth grava o app_metadata num UPDATE logo depois do INSERT,
-- então o perfil também nasce quando o pl_app aparece (e só nessa hora).
create trigger pl_ao_marcar_usuario
after update of raw_app_meta_data on auth.users
for each row
when (new.raw_app_meta_data ->> 'pl_app' = 'perito'
      and (old.raw_app_meta_data ->> 'pl_app') is distinct from 'perito')
execute function public.pl_criar_perfil();

-- Usuário logado com perfil ativo neste app
create function public.pl_ativo()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.pl_profiles where id = (select auth.uid()) and ativo);
$$;

create function public.pl_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.pl_profiles
    where id = (select auth.uid()) and papel = 'admin' and ativo
  );
$$;

alter table public.pl_profiles enable row level security;

-- Leitura do próprio perfil (ou de todos, para o admin).
-- Alterações só pelas funções abaixo ou pela Edge Function pl-admin-usuarios.
create policy "pl perfil: ler o próprio ou admin" on public.pl_profiles
for select to authenticated
using (id = (select auth.uid()) or (select public.pl_is_admin()));

-- Registra o último acesso do próprio usuário (chamado no login)
create function public.pl_registrar_acesso()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.pl_profiles set ultimo_acesso_em = now() where id = (select auth.uid()) and ativo;
$$;

-- Marca que o próprio usuário já trocou a senha provisória (chamado depois da troca no Auth)
create function public.pl_senha_trocada()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.pl_profiles set deve_trocar_senha = false where id = (select auth.uid()) and ativo;
$$;

-- Procura no Auth compartilhado o id de um e-mail (pessoa que já usa outro app da FB).
-- Só a Edge Function pl-admin-usuarios (service_role) pode chamar.
create function public.pl_id_por_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1;
$$;

-- ---------- Conversas e mensagens ----------

create table public.pl_conversations (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.pl_profiles (id) on delete cascade,
  title text not null default 'Nova conversa',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index pl_conversations_user_idx on public.pl_conversations (user_id, updated_at desc);

alter table public.pl_conversations enable row level security;

create policy "pl conversas: só as próprias" on public.pl_conversations
for all to authenticated
using (user_id = (select auth.uid()) and (select public.pl_ativo()))
with check (user_id = (select auth.uid()) and (select public.pl_ativo()));

create table public.pl_messages (
  id bigint generated always as identity primary key,
  conversation_id bigint not null references public.pl_conversations (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  sources jsonb,
  created_at timestamptz not null default now()
);
create index pl_messages_conversation_idx on public.pl_messages (conversation_id, id);

alter table public.pl_messages enable row level security;

create policy "pl mensagens: só das próprias conversas" on public.pl_messages
for all to authenticated
using (exists (
  select 1 from public.pl_conversations c
  where c.id = conversation_id and c.user_id = (select auth.uid())
) and (select public.pl_ativo()))
with check (exists (
  select 1 from public.pl_conversations c
  where c.id = conversation_id and c.user_id = (select auth.uid())
) and (select public.pl_ativo()));

-- ---------- Base de conhecimento ----------

create table public.pl_documents (
  id bigint generated always as identity primary key,
  slug text not null unique,
  title text not null,
  category text not null default 'Geral',
  source text,
  url text,
  verified_at date,
  content text not null,
  origin text not null default 'arquivo' check (origin in ('arquivo', 'admin')),
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.pl_profiles (id) on delete set null
);

alter table public.pl_documents enable row level security;

create policy "pl documentos: usuários do app leem" on public.pl_documents
for select to authenticated
using ((select public.pl_ativo()));

create policy "pl documentos: admin cria" on public.pl_documents
for insert to authenticated
with check ((select public.pl_is_admin()));

create policy "pl documentos: admin altera" on public.pl_documents
for update to authenticated
using ((select public.pl_is_admin()))
with check ((select public.pl_is_admin()));

-- ---------- Estatísticas do painel (só admin) ----------

create function public.pl_estatisticas()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.pl_is_admin() then
    raise exception 'Acesso restrito ao administrador.' using errcode = '42501';
  end if;
  return json_build_object(
    'users', (select count(*) from public.pl_profiles where ativo),
    'conversations', (select count(*) from public.pl_conversations),
    'questions', (select count(*) from public.pl_messages where role = 'user'),
    'questionsLast30', (select count(*) from public.pl_messages where role = 'user' and created_at >= now() - interval '30 days'),
    'documents', (select count(*) from public.pl_documents where not deleted)
  );
end;
$$;

-- Funções só para usuários logados; o gatilho não é chamado por ninguém diretamente
revoke execute on function public.pl_criar_perfil() from public, anon, authenticated;
revoke execute on function public.pl_ativo() from public, anon;
revoke execute on function public.pl_is_admin() from public, anon;
revoke execute on function public.pl_registrar_acesso() from public, anon;
revoke execute on function public.pl_senha_trocada() from public, anon;
revoke execute on function public.pl_estatisticas() from public, anon;
revoke execute on function public.pl_id_por_email(text) from public, anon, authenticated;
grant execute on function public.pl_id_por_email(text) to service_role;
grant execute on function public.pl_ativo() to authenticated;
grant execute on function public.pl_is_admin() to authenticated;
grant execute on function public.pl_registrar_acesso() to authenticated;
grant execute on function public.pl_senha_trocada() to authenticated;
grant execute on function public.pl_estatisticas() to authenticated;
