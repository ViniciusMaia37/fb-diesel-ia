-- Perito Legislação FB · tabelas iniciais no Supabase (substitui o D1)
-- Login: Supabase Auth (auth.users). Dados do consultor: public.profiles.
-- RLS ligado em todas as tabelas. O Worker usa o token do próprio usuário,
-- então o banco garante que cada consultor só enxerga as próprias conversas.

-- ---------- Perfis ----------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  nome text not null default '',
  papel text not null default 'consultor' check (papel in ('admin', 'consultor')),
  ativo boolean not null default false,
  deve_trocar_senha boolean not null default true,
  criado_em timestamptz not null default now(),
  ultimo_acesso_em timestamptz
);

-- Cria o perfil junto com o usuário. Só nasce ativo quem foi criado pelo administrador
-- (app_metadata.criado_pelo_admin, que o próprio usuário não consegue definir).
-- Assim, um cadastro aberto por fora do site nunca ganha acesso.
create function public.criar_perfil()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, nome, ativo)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'nome', ''),
    coalesce(new.raw_app_meta_data ->> 'criado_pelo_admin', '') = 'true'
  );
  return new;
end;
$$;

create trigger ao_criar_usuario
after insert on auth.users
for each row execute function public.criar_perfil();

create function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and papel = 'admin' and ativo
  );
$$;

alter table public.profiles enable row level security;

-- Leitura do próprio perfil (ou de todos, para o admin). Alterações só pelo Worker com a service role.
create policy "perfil: ler o próprio ou admin" on public.profiles
for select to authenticated
using (id = (select auth.uid()) or (select public.is_admin()));

-- ---------- Conversas e mensagens ----------

create table public.conversations (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title text not null default 'Nova conversa',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_user_idx on public.conversations (user_id, updated_at desc);

alter table public.conversations enable row level security;

create policy "conversas: só as próprias" on public.conversations
for all to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

create table public.messages (
  id bigint generated always as identity primary key,
  conversation_id bigint not null references public.conversations (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  sources jsonb,
  created_at timestamptz not null default now()
);
create index messages_conversation_idx on public.messages (conversation_id, id);

alter table public.messages enable row level security;

create policy "mensagens: só das próprias conversas" on public.messages
for all to authenticated
using (exists (
  select 1 from public.conversations c
  where c.id = conversation_id and c.user_id = (select auth.uid())
))
with check (exists (
  select 1 from public.conversations c
  where c.id = conversation_id and c.user_id = (select auth.uid())
));

-- ---------- Base de conhecimento ----------

create table public.documents (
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
  updated_by uuid references public.profiles (id) on delete set null
);

alter table public.documents enable row level security;

create policy "documentos: todos leem" on public.documents
for select to authenticated
using (true);

create policy "documentos: admin cria" on public.documents
for insert to authenticated
with check ((select public.is_admin()));

create policy "documentos: admin altera" on public.documents
for update to authenticated
using ((select public.is_admin()))
with check ((select public.is_admin()));

-- ---------- Estatísticas do painel (só admin) ----------

create function public.estatisticas()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito ao administrador.' using errcode = '42501';
  end if;
  return json_build_object(
    'users', (select count(*) from public.profiles where ativo),
    'conversations', (select count(*) from public.conversations),
    'questions', (select count(*) from public.messages where role = 'user'),
    'questionsLast30', (select count(*) from public.messages where role = 'user' and created_at >= now() - interval '30 days'),
    'documents', (select count(*) from public.documents where not deleted)
  );
end;
$$;

-- Funções só para usuários logados; o trigger não é chamado por ninguém diretamente
revoke execute on function public.criar_perfil() from public, anon, authenticated;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.estatisticas() from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.estatisticas() to authenticated;
