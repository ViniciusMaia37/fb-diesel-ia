-- Etapa 4a (dono: Felipe): trechos da base de conhecimento com embeddings e busca híbrida.
-- Depende da tabela public.pl_documents (etapa 2a, Vinicius), com id bigint.
-- A migração da 2a precisa ter data e hora MENORES que a deste arquivo.
-- Tabelas com prefixo pl_ porque o projeto Supabase é compartilhado com outros apps da FB.

-- pgvector no schema "extensions" (padrão do Supabase)
create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------------
-- Trechos indexados. Os dados do documento (título, categoria, fonte...) são
-- copiados aqui na indexação, para a busca não depender das colunas de pl_documents.
-- ---------------------------------------------------------------------------
create table public.pl_document_chunks (
  id               bigint generated always as identity primary key,
  documento_id     bigint not null references public.pl_documents (id) on delete cascade,
  ordem            integer not null,
  documento_titulo text not null,
  secao            text not null,
  categoria        text,
  fonte            text,
  url              text,
  verificado_em    date,
  texto            text not null,
  embedding        extensions.vector(1024) not null,
  busca            tsvector generated always as (
                     setweight(to_tsvector('portuguese', documento_titulo || ' ' || secao), 'A')
                     || setweight(to_tsvector('portuguese', texto), 'B')
                   ) stored,
  criado_em        timestamptz not null default now(),
  unique (documento_id, ordem)
);

comment on table public.pl_document_chunks is 'Trechos da base de conhecimento com embeddings (bge-m3, 1024 dimensões). Grava só o servidor.';

create index pl_document_chunks_embedding_idx
  on public.pl_document_chunks using hnsw (embedding extensions.vector_cosine_ops);
create index pl_document_chunks_busca_idx
  on public.pl_document_chunks using gin (busca);

-- RLS: só usuários ativos do Perito leem (o login é compartilhado com outros apps da FB);
-- ninguém grava pela API (só o servidor, com a service role)
alter table public.pl_document_chunks enable row level security;

create policy "pl trechos: usuários do app leem"
  on public.pl_document_chunks for select
  to authenticated
  using ((select public.pl_ativo()));

revoke all on public.pl_document_chunks from public, anon, authenticated;
grant select on public.pl_document_chunks to authenticated;
grant select, insert, delete on public.pl_document_chunks to service_role;

-- ---------------------------------------------------------------------------
-- Substitui todos os trechos de um documento numa única transação.
-- p_trechos: [{ ordem, documento_titulo, secao, categoria, fonte, url, verificado_em, texto, embedding }]
-- (embedding como lista de 1024 números)
-- ---------------------------------------------------------------------------
create or replace function public.pl_substituir_trechos(p_documento_id bigint, p_trechos jsonb)
returns integer
language plpgsql
security invoker
set search_path = public, extensions
as $$
declare
  v_total integer;
begin
  -- Serializa reindexações simultâneas do mesmo documento até o fim da transação.
  perform pg_catalog.pg_advisory_xact_lock(p_documento_id);
  delete from public.pl_document_chunks where documento_id = p_documento_id;

  insert into public.pl_document_chunks
    (documento_id, ordem, documento_titulo, secao, categoria, fonte, url, verificado_em, texto, embedding)
  select p_documento_id, t.ordem, t.documento_titulo, t.secao, t.categoria, t.fonte, t.url,
         nullif(btrim(t.verificado_em), '')::date, t.texto, (t.embedding)::text::extensions.vector(1024)
  from jsonb_to_recordset(coalesce(p_trechos, '[]'::jsonb)) as t(
    ordem integer, documento_titulo text, secao text, categoria text, fonte text,
    url text, verificado_em text, texto text, embedding jsonb
  );

  get diagnostics v_total = row_count;
  return v_total;
end;
$$;

revoke execute on function public.pl_substituir_trechos(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.pl_substituir_trechos(bigint, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Busca híbrida: combina a busca por significado (vetor) com a busca por palavras
-- (texto completo em português) usando Reciprocal Rank Fusion (RRF).
-- Trechos que aparecem bem nas duas listas sobem para o topo.
-- ---------------------------------------------------------------------------
create or replace function public.pl_buscar_trechos(
  p_embedding extensions.vector(1024),
  p_texto text,
  p_limite integer default 6
)
returns table (
  documento_id     bigint,
  documento_titulo text,
  secao            text,
  categoria        text,
  fonte            text,
  url              text,
  verificado_em    date,
  texto            text,
  relevancia       double precision
)
language sql
stable
security invoker
set search_path = public, extensions
set hnsw.ef_search = 200
as $$
  with parametros as (
    select greatest(1, least(coalesce(p_limite, 6), 50)) as limite,
           -- palavras da pergunta ligadas por OU (a pergunta raramente tem todas as palavras do trecho)
           nullif(replace(plainto_tsquery('portuguese', coalesce(p_texto, ''))::text, '&', '|'), '')::tsquery as consulta
  ),
  -- O painel só marca o documento como excluído (não apaga a linha), então o cascade não basta
  excluidos as (
    select d.id from public.pl_documents d where d.deleted
  ),
  por_vetor as (
    select c.id, row_number() over (order by c.embedding <=> p_embedding) as posicao
    from public.pl_document_chunks c
    where p_embedding is not null
      and c.documento_id not in (select id from excluidos)
    order by c.embedding <=> p_embedding
    limit (select limite * 4 from parametros)
  ),
  por_texto as (
    select c.id, row_number() over (order by ts_rank_cd(c.busca, p.consulta) desc, c.id) as posicao
    from public.pl_document_chunks c cross join parametros p
    where c.busca @@ p.consulta
      and c.documento_id not in (select id from excluidos)
    order by ts_rank_cd(c.busca, p.consulta) desc, c.id
    limit (select limite * 4 from parametros)
  ),
  combinados as (
    select coalesce(v.id, t.id) as id,
           coalesce(1.0 / (60 + v.posicao), 0) + coalesce(1.0 / (60 + t.posicao), 0) as relevancia
    from por_vetor v
    full outer join por_texto t on t.id = v.id
  )
  select c.documento_id, c.documento_titulo, c.secao, c.categoria, c.fonte, c.url,
         c.verificado_em, c.texto, k.relevancia::double precision
  from combinados k
  join public.pl_document_chunks c on c.id = k.id
  order by k.relevancia desc, c.documento_id, c.ordem
  limit (select limite from parametros);
$$;

revoke execute on function public.pl_buscar_trechos(extensions.vector, text, integer) from public, anon;
grant execute on function public.pl_buscar_trechos(extensions.vector, text, integer) to authenticated, service_role;
