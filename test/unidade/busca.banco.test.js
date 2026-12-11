// Testes da busca híbrida no banco (src/ia/busca.js), sem rede: Workers AI e Supabase simulados
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buscarTrechos } from '../../src/ia/index.js';
import { avaliarEmMemoria, avaliarNoBanco, documentosDaBase, perguntasDeAvaliacao, META } from '../../scripts/avaliar-busca.js';

const fetchOriginal = globalThis.fetch;
const TOKEN = 'token-do-usuario';
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

function envBanco(chamadasAI) {
  return {
    SUPABASE_URL: 'https://teste.supabase.co',
    SUPABASE_ANON_KEY: 'chave-publicavel-falsa',
    AI: {
      run: async (modelo, entrada) => {
        chamadasAI.push({ modelo, entrada });
        return { data: entrada.text.map(() => Array(1024).fill(0.5)) };
      },
    },
  };
}

test('buscarTrechos com banco: embedding da pergunta + função pl_buscar_trechos, no formato Trecho', async () => {
  const pedidos = [];
  globalThis.fetch = async (url, opcoes) => {
    pedidos.push({ url: String(url), corpo: JSON.parse(opcoes.body), cabecalhos: opcoes.headers });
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
  const trechos = await buscarTrechos(envBanco(chamadasAI), '  Quem emite o MDF-e?  ', { limite: 4, token: TOKEN });

  assert.equal(chamadasAI.length, 1);
  assert.equal(chamadasAI[0].modelo, '@cf/baai/bge-m3');
  assert.deepEqual(chamadasAI[0].entrada.text, ['Quem emite o MDF-e?']);

  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].url, 'https://teste.supabase.co/rest/v1/rpc/pl_buscar_trechos');
  // Sem chave secreta: chave publicável + token do usuário (o RLS protege)
  assert.equal(pedidos[0].cabecalhos.apikey, 'chave-publicavel-falsa');
  assert.equal(pedidos[0].cabecalhos.Authorization, `Bearer ${TOKEN}`);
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
  assert.deepEqual(await buscarTrechos(envBanco(chamadasAI), '   ', { token: TOKEN }), []);
  assert.equal(chamadasAI.length, 0);
});

test('buscarTrechos com banco: sem token responde 401 sem chamar a IA nem o banco', async () => {
  globalThis.fetch = async () => assert.fail('não deveria chamar o banco');
  const chamadasAI = [];
  await assert.rejects(buscarTrechos(envBanco(chamadasAI), 'CIOT'), (e) => e.status === 401);
  assert.equal(chamadasAI.length, 0);
});

test('buscarTrechos com banco: sessão recusada pelo Supabase vira 401', async () => {
  globalThis.fetch = async () => Response.json({ message: 'JWT expired' }, { status: 401 });
  await assert.rejects(buscarTrechos(envBanco([]), 'CIOT', { token: TOKEN }), (e) => e.status === 401);
});

test('buscarTrechos com banco: erro do Supabase vira erro com mensagem clara', async () => {
  globalThis.fetch = async () => Response.json({ message: 'function pl_buscar_trechos does not exist' }, { status: 404 });
  await assert.rejects(buscarTrechos(envBanco([]), 'CIOT', { token: TOKEN }), /Falha ao buscar os trechos/);
});

test('falha na geração do embedding mantém a busca por texto no banco', async () => {
  const env = envBanco([]);
  env.AI.run = async () => { throw new Error('cota de embeddings esgotada'); };
  globalThis.fetch = async (url, opcoes) => {
    assert.match(String(url), /\/rpc\/pl_buscar_trechos$/);
    assert.deepEqual(JSON.parse(opcoes.body), { p_embedding: null, p_texto: 'CIOT', p_limite: 6 });
    return Response.json([{ documento_id: 73, documento_titulo: 'CIOT', secao: 'Emissão', texto: 'Regra', relevancia: 0.016 }]);
  };

  const trechos = await buscarTrechos(env, 'CIOT', { token: TOKEN });
  assert.equal(trechos[0].documentoId, 73);
});

test('avaliação no banco exige configuração e usa o slug associado ao id real', async () => {
  const perguntas = [{ pergunta: 'Quem emite o CIOT?', esperado: 'legislacao/ciot' }];
  await assert.rejects(avaliarNoBanco({}, perguntas), /configure SUPABASE_URL/);
  globalThis.fetch = async (url) => {
    const pedido = new URL(url);
    if (pedido.pathname.endsWith('/pl_documents')) {
      assert.equal(pedido.searchParams.get('select'), 'id,slug');
      assert.equal(pedido.searchParams.get('slug'), 'in.("legislacao/ciot")');
      return Response.json([{ id: 73, slug: 'legislacao/ciot' }]);
    }
    assert.match(pedido.pathname, /\/rpc\/pl_buscar_trechos$/);
    return Response.json([{ documento_id: 73, documento_titulo: 'CIOT', texto: 'Regra', relevancia: 0.032 }]);
  };

  await assert.rejects(avaliarNoBanco(envBanco([]), perguntas), /usuário de teste/);
  const resultado = await avaliarNoBanco(envBanco([]), perguntas, { token: TOKEN });
  assert.equal(resultado.acertos, 1);
  assert.deepEqual(resultado.resultados[0].encontrados, ['legislacao/ciot']);
});

test(`conjunto de avaliação em memória atinge a meta (${META}/15)`, async () => {
  const docs = documentosDaBase();
  const perguntas = perguntasDeAvaliacao();
  assert.equal(perguntas.length, 15);
  assert.ok(perguntas.every((p) => docs.some((d) => d.slug === p.esperado)), 'todo documento esperado existe na base');
  const r = await avaliarEmMemoria(perguntas);
  assert.ok(r.acertos >= META, `acertou ${r.acertos}/15`);
});
