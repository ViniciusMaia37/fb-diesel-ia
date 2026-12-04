// Testes da busca híbrida no banco (src/ia/busca.js), sem rede: Workers AI e Supabase simulados
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buscarTrechos } from '../../src/ia/index.js';
import { avaliar, documentosDaBase, perguntasDeAvaliacao, META } from '../../scripts/avaliar-busca.js';
import { indexarDocumento } from '../../src/ia/index.js';

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

function envBanco(chamadasAI) {
  return {
    SUPABASE_URL: 'https://teste.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'chave-de-servico-falsa',
    AI: {
      run: async (modelo, entrada) => {
        chamadasAI.push({ modelo, entrada });
        return { data: entrada.text.map(() => Array(1024).fill(0.5)) };
      },
    },
  };
}

test('buscarTrechos com banco: embedding da pergunta + função buscar_trechos, no formato Trecho', async () => {
  const pedidos = [];
  globalThis.fetch = async (url, opcoes) => {
    pedidos.push({ url: String(url), corpo: JSON.parse(opcoes.body) });
    return Response.json([
      {
        documento_id: 7, documento_titulo: 'MDF-e', secao: 'Quem emite', categoria: 'Documentos fiscais',
        fonte: 'Ajuste SINIEF 21/2010', url: 'https://www.confaz.fazenda.gov.br', verificado_em: '2026-12-02',
        texto: 'O emitente do CT-e.', relevancia: 0.0328,
      },
      { documento_id: 3, documento_titulo: 'CIOT', secao: 'Vínculo', categoria: null, fonte: null, url: null, verificado_em: null, texto: 'Vai no MDF-e.', relevancia: 0.0161 },
    ]);
  };
  const chamadasAI = [];
  const trechos = await buscarTrechos(envBanco(chamadasAI), '  Quem emite o MDF-e?  ', { limite: 4 });

  assert.equal(chamadasAI.length, 1);
  assert.equal(chamadasAI[0].modelo, '@cf/baai/bge-m3');
  assert.deepEqual(chamadasAI[0].entrada.text, ['Quem emite o MDF-e?']);

  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].url, 'https://teste.supabase.co/rest/v1/rpc/buscar_trechos');
  assert.equal(pedidos[0].corpo.p_embedding.length, 1024);
  assert.equal(pedidos[0].corpo.p_texto, 'Quem emite o MDF-e?');
  assert.equal(pedidos[0].corpo.p_limite, 4);

  assert.deepEqual(trechos[0], {
    documentoId: 7, documentoTitulo: 'MDF-e', secao: 'Quem emite', categoria: 'Documentos fiscais',
    fonte: 'Ajuste SINIEF 21/2010', url: 'https://www.confaz.fazenda.gov.br', verificadoEm: '2026-12-02',
    texto: 'O emitente do CT-e.', relevancia: 0.0328,
  });
  assert.equal(trechos[1].fonte, null);
});

test('buscarTrechos com banco: pergunta vazia não chama a IA nem o banco', async () => {
  globalThis.fetch = async () => assert.fail('não deveria chamar o banco');
  const chamadasAI = [];
  assert.deepEqual(await buscarTrechos(envBanco(chamadasAI), '   '), []);
  assert.equal(chamadasAI.length, 0);
});

test('buscarTrechos com banco: erro do Supabase vira erro com mensagem clara', async () => {
  globalThis.fetch = async () => Response.json({ message: 'function buscar_trechos does not exist' }, { status: 404 });
  await assert.rejects(buscarTrechos(envBanco([]), 'CIOT'), /Falha ao buscar os trechos/);
});

test(`conjunto de avaliação em memória atinge a meta (${META}/15)`, async () => {
  const docs = documentosDaBase();
  const env = {};
  for (const d of docs) await indexarDocumento(env, d);
  const porId = new Map(docs.map((d) => [d.id, d.slug]));
  const perguntas = perguntasDeAvaliacao();
  assert.equal(perguntas.length, 15);
  assert.ok(perguntas.every((p) => docs.some((d) => d.slug === p.esperado)), 'todo documento esperado existe na base');
  const r = await avaliar(env, perguntas, (id) => porId.get(id));
  assert.ok(r.acertos >= META, `acertou ${r.acertos}/15`);
});
