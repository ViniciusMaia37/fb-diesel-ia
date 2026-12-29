// RLS dos trechos da base: roda as migrações reais num Postgres em memória (PGlite), sem rede e sem Supabase.
// O login do Supabase é compartilhado com outros apps da FB: estar logado não basta para ler os trechos.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';

const MIGRACOES = new URL('../../supabase/migrations/', import.meta.url);
const ATIVO = '00000000-0000-4000-8000-000000000001';
const DESATIVADO = '00000000-0000-4000-8000-000000000002';
const DE_FORA = '00000000-0000-4000-8000-000000000003'; // tem login no Auth, mas é de outro app da FB
const EMBEDDING = JSON.stringify([1, ...Array(1023).fill(0)]);

let db;

// Simula o que o Supabase já traz pronto: papéis, auth.users, auth.uid() e permissões padrão do schema public
const BASE_SUPABASE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create schema extensions;
  create table auth.users (
    id uuid primary key, email text,
    raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}'
  );
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema public, auth, extensions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

/** Executa a consulta como a API do Supabase faria: com o papel e o usuário do token. */
function como(papel, usuarioId, sql, parametros = []) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [usuarioId ?? '']);
    await tx.exec(`set local role ${papel}`);
    return (await tx.query(sql, parametros)).rows;
  });
}

const lerTabela = (papel, id) => como(papel, id, 'select texto from public.pl_document_chunks');
const buscar = (papel, id) =>
  como(papel, id, 'select texto from public.pl_buscar_trechos($1::extensions.vector, $2, 6)', [EMBEDDING, 'CIOT']);

before(async () => {
  db = await PGlite.create({ extensions: { vector } });
  await db.exec(BASE_SUPABASE);
  for (const nome of readdirSync(MIGRACOES).filter((n) => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(new URL(nome, MIGRACOES), 'utf8'));
  }
  await db.query(
    `insert into auth.users (id, email, raw_app_meta_data) values
       ($1, 'ativo@teste.invalid', '{"pl_app":"perito"}'),
       ($2, 'desativado@teste.invalid', '{"pl_app":"perito"}'),
       ($3, 'outro-app@teste.invalid', '{}')`,
    [ATIVO, DESATIVADO, DE_FORA],
  );
  await db.query('update public.pl_profiles set ativo = false where id = $1', [DESATIVADO]);
  const { rows } = await db.query(
    `insert into public.pl_documents (slug, title, content) values ('ciot', 'CIOT', 'x') returning id`,
  );
  await como('service_role', null, 'select public.pl_substituir_trechos($1, $2::jsonb)', [
    rows[0].id,
    JSON.stringify([{ ordem: 0, documento_titulo: 'CIOT', secao: 'Quem emite', texto: 'O contratante gera o CIOT.', embedding: JSON.parse(EMBEDDING) }]),
  ]);
});

after(() => db?.close());

test('usuário ativo do Perito lê os trechos pela tabela e pela busca', async () => {
  assert.equal((await lerTabela('authenticated', ATIVO)).length, 1);
  assert.equal((await buscar('authenticated', ATIVO)).length, 1);
});

test('usuário de fora do Perito, mesmo logado, não lê os trechos', async () => {
  const { rows } = await db.query('select 1 from public.pl_profiles where id = $1', [DE_FORA]);
  assert.equal(rows.length, 0, 'o usuário de fora não tem perfil no Perito');
  assert.deepEqual(await lerTabela('authenticated', DE_FORA), []);
  assert.deepEqual(await buscar('authenticated', DE_FORA), []);
});

test('usuário desativado no Perito não lê os trechos', async () => {
  assert.deepEqual(await lerTabela('authenticated', DESATIVADO), []);
  assert.deepEqual(await buscar('authenticated', DESATIVADO), []);
});

test('sem login não há acesso à tabela nem à busca', async () => {
  await assert.rejects(lerTabela('anon', null), /permission denied/);
  await assert.rejects(buscar('anon', null), /permission denied/);
});

test('documento excluído pelo painel some da busca, e volta se for restaurado', async () => {
  await db.query(`update public.pl_documents set deleted = true where slug = 'ciot'`);
  assert.deepEqual(await buscar('authenticated', ATIVO), []);
  await db.query(`update public.pl_documents set deleted = false where slug = 'ciot'`);
  assert.equal((await buscar('authenticated', ATIVO)).length, 1);
});
