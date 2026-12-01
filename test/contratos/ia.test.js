// Contrato de src/ia (docs/contratos.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { indexarDocumento, removerDocumento, buscarTrechos, gerarResposta } from '../../src/ia/index.js';
import { parseMarkdown } from '../../src/knowledge.js';
import { assertTrecho, assertErroHttp } from './formatos.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Documentos no formato do contrato (Documento), lidos da base pública
function documentosDaBase() {
  const dir = path.join(RAIZ, 'knowledge', 'legislacao');
  return readdirSync(dir).map((arquivo, i) => {
    const { meta, body } = parseMarkdown(readFileSync(path.join(dir, arquivo), 'utf8'));
    return {
      id: i + 1,
      slug: `legislacao/${arquivo.replace(/\.md$/, '')}`,
      titulo: meta.titulo,
      categoria: meta.categoria,
      fonte: meta.fonte,
      url: meta.url,
      verificadoEm: meta.verificado_em,
      origem: 'arquivo',
      atualizadoEm: '2026-12-01T00:00:00Z',
      conteudo: body,
    };
  });
}

test('indexarDocumento devolve a quantidade de trechos', async () => {
  const env = {};
  const r = await indexarDocumento(env, { id: 1, titulo: 'T', categoria: 'C', conteudo: '## A\nTexto um\n\n## B\nTexto dois' });
  assert.deepEqual(r, { trechos: 2 });
});

test('indexarDocumento: 400 sem id ou sem conteúdo', async () => {
  await assertErroHttp(indexarDocumento({}, { titulo: 'Sem id', conteudo: '## A\nTexto' }), 400);
  await assertErroHttp(indexarDocumento({}, { id: 1, titulo: 'Sem conteúdo' }), 400);
});

test('reindexar substitui os trechos; removerDocumento tira o documento da busca', async () => {
  const env = {};
  await indexarDocumento(env, { id: 7, titulo: 'ICMS', categoria: 'Tributário', conteudo: '## Valor\nICMS ad rem de R$ 1,17 por litro' });
  await indexarDocumento(env, { id: 7, titulo: 'ICMS', categoria: 'Tributário', conteudo: '## Valor\nICMS ad rem de R$ 1,30 por litro' });
  const antes = await buscarTrechos(env, 'ICMS ad rem litro');
  assert.equal(antes.length, 1, 'a versão antiga foi substituída');
  assert.match(antes[0].texto, /1,30/);

  await removerDocumento(env, 7);
  assert.deepEqual(await buscarTrechos(env, 'ICMS ad rem litro'), []);
  await removerDocumento(env, 7); // repetir não falha
});

test('buscarTrechos devolve Trechos ordenados por relevância e respeita o limite', async () => {
  const env = {};
  for (const d of documentosDaBase()) await indexarDocumento(env, d);
  const trechos = await buscarTrechos(env, 'percentual de biodiesel B15', { limite: 3 });
  assert.ok(trechos.length > 0 && trechos.length <= 3);
  trechos.forEach(assertTrecho);
  for (let i = 1; i < trechos.length; i++) assert.ok(trechos[i - 1].relevancia >= trechos[i].relevancia);
  assert.match(trechos[0].documentoTitulo, /biodiesel/i);
});

test('buscarTrechos sem documentos ou pergunta vazia devolve lista vazia', async () => {
  assert.deepEqual(await buscarTrechos({}, 'ICMS'), []);
  const env = {};
  await indexarDocumento(env, { id: 1, titulo: 'T', categoria: 'C', conteudo: '## A\nTexto' });
  assert.deepEqual(await buscarTrechos(env, ''), []);
});

test('gerarResposta chama aoReceberTexto e devolve { texto, origem }', async () => {
  const env = {};
  for (const d of documentosDaBase()) await indexarDocumento(env, d);
  const trechos = await buscarTrechos(env, 'tanque suplementar capacidade');
  const pedacos = [];
  const r = await gerarResposta(env, [{ papel: 'user', conteudo: 'Qual a capacidade máxima?' }], trechos, (p) => pedacos.push(p));
  assert.equal(typeof r.texto, 'string');
  assert.ok(['ia', 'trechos'].includes(r.origem));
  assert.equal(pedacos.join(''), r.texto, 'os pedaços enviados formam o texto completo');
  assert.match(r.texto, /\[1\]/, 'cita o primeiro trecho');
});
