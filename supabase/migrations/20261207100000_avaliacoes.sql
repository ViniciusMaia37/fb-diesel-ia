-- Avaliação das respostas (👍/👎 com comentário opcional).
-- Cada consultor avalia só respostas das próprias conversas; o admin lê todas para revisar a base.

create table public.pl_feedback (
  id bigint generated always as identity primary key,
  message_id bigint not null references public.pl_messages (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.pl_profiles (id) on delete cascade,
  voto smallint not null check (voto in (-1, 1)),
  comentario text check (char_length(comentario) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (message_id, user_id)
);
create index pl_feedback_voto_idx on public.pl_feedback (voto, created_at desc);

alter table public.pl_feedback enable row level security;

-- Só respostas da IA ("assistant") de conversas do próprio usuário
create policy "pl avaliação: ler as próprias ou admin" on public.pl_feedback
for select to authenticated
using (user_id = (select auth.uid()) or (select public.pl_is_admin()));

create policy "pl avaliação: criar nas próprias respostas" on public.pl_feedback
for insert to authenticated
with check (
  user_id = (select auth.uid())
  and exists (
    select 1 from public.pl_messages m
    join public.pl_conversations c on c.id = m.conversation_id
    where m.id = message_id and m.role = 'assistant' and c.user_id = (select auth.uid())
  )
);

create policy "pl avaliação: alterar a própria" on public.pl_feedback
for update to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

create policy "pl avaliação: apagar a própria" on public.pl_feedback
for delete to authenticated
using (user_id = (select auth.uid()));

-- Avaliações negativas para o painel do admin, com a pergunta e a resposta.
-- security definer porque o admin não lê as conversas dos outros pela RLS; a função confere o papel.
create function public.pl_avaliacoes_negativas(limite int default 50)
returns table (
  id bigint, criado_em timestamptz, comentario text, usuario text,
  pergunta text, resposta text, fontes jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.pl_is_admin() then
    raise exception 'Acesso restrito ao administrador.' using errcode = '42501';
  end if;
  return query
    select f.id, f.updated_at, f.comentario, p.nome,
           (select q.content from public.pl_messages q
             where q.conversation_id = m.conversation_id and q.role = 'user' and q.id < m.id
             order by q.id desc limit 1),
           m.content, m.sources
      from public.pl_feedback f
      join public.pl_messages m on m.id = f.message_id
      join public.pl_profiles p on p.id = f.user_id
     where f.voto = -1
     order by f.updated_at desc
     limit least(greatest(limite, 1), 200);
end;
$$;

revoke execute on function public.pl_avaliacoes_negativas(int) from public, anon;
grant execute on function public.pl_avaliacoes_negativas(int) to authenticated;

-- Painel: contagem de 👍 e 👎
create or replace function public.pl_estatisticas()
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
    'documents', (select count(*) from public.pl_documents where not deleted),
    'likes', (select count(*) from public.pl_feedback where voto = 1),
    'dislikes', (select count(*) from public.pl_feedback where voto = -1)
  );
end;
$$;
