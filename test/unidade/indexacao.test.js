// Testes da indexação (src/ia/indexacao.js e src/ia/armazenamento.js), sem rede:
// a Workers AI e o Supabase são simulados.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  dividirEmTrechos, textoParaEmbedding, gerarEmbeddings, MAX_CARACTERES_TRECHO, DIMENSOES, MODELO_EMBEDDING,
} from '../../src/ia/indexacao.js';
import { bancoConfigurado } from '../../src/ia/armazenamento.js';
import { buscarTrechos, indexarDocumento, removerDocumento, reindexarTudo } from '../../src/ia/index.js';

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

const vetor = (n = DIMENSOES) => Array.from({ length: n }, (_, i) => i / n);

// Workers AI falsa: devolve um vetor por texto e registra as chamadas
function aiFalsa() {
  const chamadas = [];
  return {
    chamadas,
    run: async (modelo, entrada) => {
      chamadas.push({ modelo, quantidade: entrada.text.length, textos: entrada.text });
      return { shape: [entrada.text.length, DIMENSOES], data: entrada.text.map(() => vetor()) };
    },
  };
}

// Supabase falso: registra os pedidos HTTP (Edge Function e REST)
function supabaseFalso(resposta = { status: 200, corpo: 2 }) {
  const pedidos = [];
  globalThis.fetch = async (url, opcoes = {}) => {
    pedidos.push({
      url: String(url), metodo: opcoes.method || 'GET', corpo: opcoes.body ? JSON.parse(opcoes.body) : null, cabecalhos: opcoes.headers,
    });
    return new Response(resposta.status === 204 ? null : JSON.stringify(resposta.corpo), {
      status: resposta.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return pedidos;
}

const ENV_BANCO = () => ({
  SUPABASE_URL: 'https://teste.supabase.co',
  SUPABASE_ANON_KEY: 'chave-publicavel-falsa',
  AI: aiFalsa(),
});

const TOKEN = 'token-do-admin';
const COM_TOKEN = { token: TOKEN };

const DOC = {
  id: 42,
  titulo: 'MDF-e',
  categoria: 'Documentos fiscais',
  fonte: 'Ajuste SINIEF 21/2010',
  url: 'https://www.confaz.fazenda.gov.br',
  verificadoEm: '2026-12-02',
  conteudo: 'Texto de abertura.\n\n## Quem emite\nO emitente do CT-e.\n\n### Dispensa\nMEI não emite.\n\n## Vazia\n',
};

test('dividirEmTrechos separa pelos títulos e numera em ordem', () => {
  const t = dividirEmTrechos(DOC);
  assert.deepEqual(t, [
    { ordem: 0, secao: 'Introdução', texto: 'Texto de abertura.' },
    { ordem: 1, secao: 'Quem emite', texto: 'O emitente do CT-e.' },
    { ordem: 2, secao: 'Dispensa', texto: 'MEI não emite.' },
  ]);
});

test('dividirEmTrechos respeita o tamanho máximo, preferindo parágrafos', () => {
  const paragrafo = 'Frase de teste com algumas palavras. '.repeat(20).trim(); // ~740 caracteres
  const conteudo = `## Longa\n${Array(5).fill(paragrafo).join('\n\n')}\n\n## Gigante\n${'x'.repeat(MAX_CARACTERES_TRECHO * 2 + 10)}`;
  const t = dividirEmTrechos({ id: 1, titulo: 'T', conteudo });
  assert.ok(t.every((x) => x.texto.length <= MAX_CARACTERES_TRECHO), 'nenhum trecho passa do limite');
  const longa = t.filter((x) => x.secao === 'Longa');
  assert.equal(longa.length, 3, '5 parágrafos de ~740 caracteres viram 3 trechos');
  assert.ok(longa.every((x) => !x.texto.startsWith('\n')));
  assert.equal(t.filter((x) => x.secao === 'Gigante').length, 3, 'texto sem pausas é cortado no limite');
  assert.deepEqual(t.map((x) => x.ordem), t.map((_, i) => i));
});

test('textoParaEmbedding inclui título e seção', () => {
  assert.equal(textoParaEmbedding(DOC, { secao: 'Quem emite', texto: 'O emitente.' }), 'MDF-e — Quem emite\n\nO emitente.');
});

test('gerarEmbeddings chama a Workers AI em lotes de 20 e confere as dimensões', async () => {
  const ai = aiFalsa();
  const v = await gerarEmbeddings({ AI: ai }, Array.from({ length: 45 }, (_, i) => `texto ${i}`));
  assert.equal(v.length, 45);
  assert.deepEqual(ai.chamadas.map((c) => c.quantidade), [20, 20, 5]);
  assert.ok(ai.chamadas.every((c) => c.modelo === MODELO_EMBEDDING));

  await assert.rejects(gerarEmbeddings({}, ['a']), /Workers AI não configurado/);
  await assert.rejects(gerarEmbeddings({ AI: { run: async () => ({ data: [vetor(384)] }) } }, ['a']), /384 dimensões/);
  await assert.rejects(gerarEmbeddings({ AI: { run: async () => ({ data: [] }) } }, ['a']), /esperava 1/);
});

test('bancoConfigurado exige URL e chave publicável (o Worker não tem a chave secreta)', () => {
  assert.equal(bancoConfigurado({}), false);
  assert.equal(bancoConfigurado({ SUPABASE_URL: 'x' }), false);
  assert.equal(bancoConfigurado({ SUPABASE_URL: 'x', SUPABASE_SERVICE_ROLE_KEY: 'y' }), false);
  assert.equal(bancoConfigurado({ SUPABASE_URL: 'x', SUPABASE_ANON_KEY: 'y' }), true);
});

test('indexarDocumento com banco: gera embeddings e grava pela Edge Function pl-ia-trechos', async () => {
  const pedidos = supabaseFalso({ status: 200, corpo: { trechos: 3 } });
  const env = ENV_BANCO();
  const r = await indexarDocumento(env, DOC, COM_TOKEN);
  assert.deepEqual(r, { trechos: 3 });

  assert.equal(env.AI.chamadas.length, 1);
  assert.match(env.AI.chamadas[0].textos[1], /^MDF-e — Quem emite/);

  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].url, 'https://teste.supabase.co/functions/v1/pl-ia-trechos');
  assert.equal(pedidos[0].metodo, 'POST');
  assert.equal(pedidos[0].cabecalhos.apikey, 'chave-publicavel-falsa');
  assert.equal(pedidos[0].cabecalhos.Authorization, `Bearer ${TOKEN}`);
  const { acao, documentoId, trechos } = pedidos[0].corpo;
  assert.equal(acao, 'substituir');
  assert.equal(documentoId, 42);
  assert.equal(trechos.length, 3);
  assert.deepEqual(
    { ...trechos[1], embedding: trechos[1].embedding.length },
    {
      ordem: 1, documento_titulo: 'MDF-e', secao: 'Quem emite', categoria: 'Documentos fiscais',
      fonte: 'Ajuste SINIEF 21/2010', url: 'https://www.confaz.fazenda.gov.br', verificado_em: '2026-12-02',
      texto: 'O emitente do CT-e.', embedding: DIMENSOES,
    },
  );
});

test('indexarDocumento com banco: erro da Edge Function vira erro com mensagem clara', async () => {
  supabaseFalso({ status: 404, corpo: { erro: 'Documento não encontrado.' } });
  await assert.rejects(indexarDocumento(ENV_BANCO(), DOC, COM_TOKEN), /Falha ao gravar os trechos: Documento não encontrado/);
});

test('indexarDocumento com banco: sem token responde 401 sem gerar embeddings', async () => {
  const pedidos = supabaseFalso();
  const env = ENV_BANCO();
  await assert.rejects(indexarDocumento(env, DOC), (e) => e.status === 401);
  assert.equal(pedidos.length, 0);
  assert.equal(env.AI.chamadas.length, 0);
});

test('indexarDocumento com banco: quem não é admin recebe o 403 da Edge Function', async () => {
  supabaseFalso({ status: 403, corpo: { erro: 'Acesso restrito ao administrador.' } });
  await assert.rejects(indexarDocumento(ENV_BANCO(), DOC, COM_TOKEN), (e) => e.status === 403 && /administrador/.test(e.message));
});

test('valida título, data e trechos antes de indexar no banco', async () => {
  const pedidos = supabaseFalso();
  const env = ENV_BANCO();
  for (const alteracao of [{ titulo: ' ' }, { verificadoEm: '2026-02-30' }, { conteudo: '## Título sem texto' }]) {
    await assert.rejects(indexarDocumento(env, { ...DOC, ...alteracao }, COM_TOKEN), (e) => e.status === 400);
  }
  assert.equal(pedidos.length, 0);
  assert.equal(env.AI.chamadas.length, 0);
});

test('indexarDocumento continua validando id e conteúdo (400) antes de chamar o banco', async () => {
  const pedidos = supabaseFalso();
  await assert.rejects(indexarDocumento(ENV_BANCO(), { titulo: 'Sem id', conteudo: '## A\nx' }), (e) => e.status === 400);
  await assert.rejects(indexarDocumento(ENV_BANCO(), { id: 1, titulo: 'Vazio', conteudo: ' ' }), (e) => e.status === 400);
  assert.equal(pedidos.length, 0);
});

test('removerDocumento com banco apaga os trechos pela Edge Function', async () => {
  const pedidos = supabaseFalso({ status: 200, corpo: { ok: true } });
  await removerDocumento(ENV_BANCO(), 42, COM_TOKEN);
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].metodo, 'POST');
  assert.equal(pedidos[0].url, 'https://teste.supabase.co/functions/v1/pl-ia-trechos');
  assert.deepEqual(pedidos[0].corpo, { acao: 'remover', documentoId: 42 });
  assert.equal(pedidos[0].cabecalhos.Authorization, `Bearer ${TOKEN}`);
});

test('sem binding AI, a remoção limpa a memória mesmo com variáveis do Supabase', async () => {
  const pedidos = supabaseFalso();
  const env = { ...ENV_BANCO(), AI: undefined };
  await indexarDocumento(env, DOC);
  assert.ok((await buscarTrechos(env, 'emitente')).length > 0);
  await removerDocumento(env, DOC.id);
  assert.deepEqual(await buscarTrechos(env, 'emitente'), []);
  assert.equal(pedidos.length, 0);
});

test('a indexação no banco mantém os trechos disponíveis em memória', async () => {
  supabaseFalso({ status: 200, corpo: { trechos: 3 } });
  const env = ENV_BANCO();
  await indexarDocumento(env, DOC, COM_TOKEN);
  const ai = env.AI;
  env.AI = undefined;
  assert.ok((await buscarTrechos(env, 'emitente')).some((trecho) => trecho.documentoId === DOC.id));
  env.AI = ai;
});

test('reindexarTudo indexa todos, informa o progresso e não para no documento com erro', async () => {
  const env = {}; // sem banco: usa a memória
  const progresso = [];
  const r = await reindexarTudo(env, [
    { id: 1, titulo: 'A', conteudo: '## A\nUm\n\n## B\nDois' },
    { id: 2, titulo: 'Quebrado', conteudo: '' },
    { id: 3, titulo: 'C', conteudo: '## C\nTrês' },
  ], (p) => progresso.push(`${p.feitos}/${p.total}`));
  assert.equal(r.documentos, 2);
  assert.equal(r.trechos, 3);
  assert.deepEqual(r.falhas.map((f) => f.id), [2]);
  assert.deepEqual(progresso, ['1/3', '2/3', '3/3']);
});
