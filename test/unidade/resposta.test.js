// Testes da resposta da IA (src/ia/resposta.js), sem rede: Workers AI e Gemini são simulados
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateAnswer } from '../../src/ai.js';
import { gerarResposta, provedorAtivo, ehFonteOficial, linksDaWeb } from '../../src/ia/resposta.js';
import { montarInstrucoes, recortarHistorico } from '../../src/ia/prompt.js';

const TRECHOS = [
  {
    documentoId: 1, documentoTitulo: 'CIOT', secao: 'Quem emite', categoria: 'Regulatório (ANTT)',
    fonte: 'Lei 13.703/2018', url: 'https://www.gov.br/antt', verificadoEm: '2026-12-01',
    texto: 'Com TAC, o contratante gera o CIOT.', relevancia: 3,
  },
];
const HISTORICO = [{ papel: 'user', conteudo: 'Quem gera o CIOT?' }];

// Stream SSE a partir de uma lista de textos (cada um vira um pedaço do stream)
function streamSSE(pedacos) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const p of pedacos) c.enqueue(enc.encode(p));
      c.close();
    },
  });
}

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

test('provedorAtivo escolhe a IA pela configuração', () => {
  assert.equal(provedorAtivo({}), null);
  assert.equal(provedorAtivo({ AI: {} }), 'workers-ai');
  assert.equal(provedorAtivo({ AI: {}, AI_MODE: 'off' }), null);
  assert.equal(provedorAtivo({ IA_PROVEDOR: 'gemini' }), null, 'sem chave cai no plano B');
  assert.equal(provedorAtivo({ IA_PROVEDOR: 'gemini', GEMINI_API_KEY: 'x' }), 'gemini');
});

test('sem IA responde com os trechos (plano B)', async () => {
  const pedacos = [];
  const r = await gerarResposta({}, HISTORICO, TRECHOS, (p) => pedacos.push(p));
  assert.equal(r.origem, 'trechos');
  assert.match(r.texto, /\[1\]/);
  assert.equal(pedacos.join(''), r.texto);
});

test('Workers AI: lê o streaming, inclusive linha quebrada entre pedaços', async () => {
  let pedido;
  const env = {
    AI_MODEL: '@cf/teste',
    AI: {
      run: async (modelo, entrada) => {
        pedido = { modelo, entrada };
        return streamSSE(['data: {"response":"Com TAC, "}\n\ndata: {"resp', 'onse":"o contratante gera [1]."}\n\n', 'data: [DONE]\n\n']);
      },
    },
  };
  const pedacos = [];
  const r = await gerarResposta(env, HISTORICO, TRECHOS, (p) => pedacos.push(p));
  assert.deepEqual(r, { texto: 'Com TAC, o contratante gera [1].', origem: 'ia' });
  assert.equal(pedacos.join(''), r.texto);
  assert.equal(pedido.modelo, '@cf/teste');
  assert.equal(pedido.entrada.stream, true);
  assert.equal(pedido.entrada.messages[0].role, 'system');
  assert.match(pedido.entrada.messages[0].content, /\[1\]\nDocumento: CIOT/);
  assert.doesNotMatch(pedido.entrada.messages[0].content, /ORDEM DE CONFIABILIDADE/, 'sem busca na web');
  assert.deepEqual(pedido.entrada.messages.at(-1), { role: 'user', content: 'Quem gera o CIOT?' });
});

test('Workers AI: pedaço numérico não se perde no streaming (site atual e módulo novo)', async () => {
  const env = {
    AI_MODEL: '@cf/teste',
    AI: { run: async () => streamSSE(['data: {"response":"julgada em"}\n\n', 'data: {"response":2023}\n\n', 'data: [DONE]\n\n']) },
  };
  assert.equal(await generateAnswer(env, [{ role: 'user', content: 'Quando?' }], [], () => {}), 'julgada em 2023');
  const r = await gerarResposta(env, HISTORICO, TRECHOS);
  assert.equal(r.texto, 'julgada em 2023');
});

test('Workers AI com erro antes de responder (cota esgotada) cai no plano B', async () => {
  const env = { AI: { run: async () => { throw new Error('quota exceeded'); } } };
  const r = await gerarResposta(env, HISTORICO, TRECHOS);
  assert.equal(r.origem, 'trechos');
  assert.match(r.texto, /cota diária/);
});

test('Gemini com busca no Google: texto, links classificados e sugestões de pesquisa', async () => {
  let pedido;
  globalThis.fetch = async (url, opcoes) => {
    pedido = { url, opcoes, corpo: JSON.parse(opcoes.body) };
    const parte1 = { candidates: [{ content: { parts: [{ text: 'Pensando…', thought: true }, { text: 'O contratante gera ' }] } }] };
    const parte2 = {
      candidates: [{
        content: { parts: [{ text: 'o CIOT (fonte oficial: gov.br) [1].' }] },
        finishReason: 'STOP',
        groundingMetadata: {
          searchEntryPoint: { renderedContent: '<div class="chip">CIOT</div>' },
          groundingChunks: [
            { web: { uri: 'https://vertexaisearch.cloud.google.com/redirect/a', title: 'gov.br' } },
            { web: { uri: 'https://vertexaisearch.cloud.google.com/redirect/b', title: 'setcesp.org.br' } },
            { web: { uri: 'https://vertexaisearch.cloud.google.com/redirect/a', title: 'gov.br' } },
          ],
        },
      }],
    };
    return new Response(streamSSE([`data: ${JSON.stringify(parte1)}\r\n\r\n`, `data: ${JSON.stringify(parte2)}\r\n\r\n`]), { status: 200 });
  };
  const env = { IA_PROVEDOR: 'gemini', GEMINI_API_KEY: 'chave-falsa', IA_BUSCA_WEB: 'on' };
  const pedacos = [];
  const r = await gerarResposta(env, [{ papel: 'user', conteudo: 'Oi' }, { papel: 'assistant', conteudo: 'Olá' }, ...HISTORICO], TRECHOS, (p) => pedacos.push(p));

  assert.equal(r.origem, 'ia');
  assert.equal(r.texto, 'O contratante gera o CIOT (fonte oficial: gov.br) [1].', 'ignora o "pensamento" do modelo');
  assert.equal(pedacos.join(''), r.texto);
  assert.deepEqual(r.web.links.map((l) => [l.dominio, l.oficial]), [['gov.br', true], ['setcesp.org.br', false]]);
  assert.match(r.web.sugestoesPesquisa, /chip/);

  assert.match(pedido.url, /models\/gemini-3\.5-flash-lite:streamGenerateContent\?alt=sse$/);
  assert.equal(pedido.opcoes.headers['x-goog-api-key'], 'chave-falsa');
  assert.ok(pedido.opcoes.signal instanceof AbortSignal);
  assert.equal(pedido.corpo.generationConfig.temperature, undefined);
  assert.deepEqual(pedido.corpo.tools, [{ googleSearch: {} }]);
  assert.match(pedido.corpo.systemInstruction.parts[0].text, /ORDEM DE CONFIABILIDADE/);
  assert.deepEqual(pedido.corpo.contents.map((c) => c.role), ['user', 'model', 'user']);
});

test('Gemini sem busca na web não envia a ferramenta do Google', async () => {
  let corpo;
  globalThis.fetch = async (url, opcoes) => {
    corpo = JSON.parse(opcoes.body);
    return new Response(streamSSE([`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Resposta [1].' }] }, finishReason: 'STOP' }] })}\n\n`]));
  };
  const r = await gerarResposta({ IA_PROVEDOR: 'gemini', GEMINI_API_KEY: 'x' }, HISTORICO, TRECHOS);
  assert.equal(r.texto, 'Resposta [1].');
  assert.equal(corpo.tools, undefined);
  assert.equal(r.web, undefined);
  assert.match(corpo.systemInstruction.parts[0].text, /Use SOMENTE as informações dos trechos/);
});

test('Gemini com limite de uso (429) cai no plano B', async () => {
  globalThis.fetch = async () => new Response('{"error":{"code":429}}', { status: 429 });
  const r = await gerarResposta({ IA_PROVEDOR: 'gemini', GEMINI_API_KEY: 'x' }, HISTORICO, TRECHOS);
  assert.equal(r.origem, 'trechos');
  assert.match(r.texto, /cota diária/);
});

test('Gemini sem texto cai no plano B sem atribuir a falha à cota', async () => {
  const env = { IA_PROVEDOR: 'gemini', GEMINI_API_KEY: 'x' };
  for (const evento of [
    { candidates: [{ content: { parts: [{ text: 'Raciocínio', thought: true }] }, finishReason: 'MAX_TOKENS' }] },
    { candidates: [{ finishReason: 'SAFETY' }] },
    { error: { code: 503 } },
  ]) {
    globalThis.fetch = async () => new Response(streamSSE([`data: ${JSON.stringify(evento)}\n\n`]));
    const pedacos = [];
    const r = await gerarResposta(env, HISTORICO, TRECHOS, (p) => pedacos.push(p));
    assert.equal(r.origem, 'trechos');
    assert.match(r.texto, /não conseguiu gerar uma resposta/);
    assert.match(r.texto, /\[1\]/);
    assert.deepEqual(pedacos, [r.texto]);
  }
});

test('Gemini que atinge o limite após emitir texto avisa sobre a interrupção', async () => {
  const evento = { candidates: [{ content: { parts: [{ text: 'Resposta parcial' }] }, finishReason: 'MAX_TOKENS' }] };
  globalThis.fetch = async () => new Response(streamSSE([`data: ${JSON.stringify(evento)}\n\n`]));
  const r = await gerarResposta({ IA_PROVEDOR: 'gemini', GEMINI_API_KEY: 'x' }, HISTORICO, TRECHOS);
  assert.equal(r.origem, 'ia');
  assert.match(r.texto, /^Resposta parcial[\s\S]*limite de tamanho/);
});

test('erro no meio da resposta avisa a interrupção, sem misturar com o plano B', async () => {
  const env = {
    AI: {
      run: async () => {
        let leituras = 0;
        return new ReadableStream({
          pull(c) {
            leituras += 1;
            if (leituras === 1) c.enqueue(new TextEncoder().encode('data: {"response":"Começo da resposta"}\n\n'));
            else c.error(new Error('conexão caiu'));
          },
        });
      },
    },
  };
  const pedacos = [];
  const r = await gerarResposta(env, HISTORICO, TRECHOS, (p) => pedacos.push(p));
  assert.equal(r.origem, 'ia');
  assert.match(r.texto, /^Começo da resposta/);
  assert.match(r.texto, /interrompida/);
  assert.equal(pedacos.join(''), r.texto);
});

test('falha na entrega cancela o stream e propaga o erro sem chamar o callback de novo', async () => {
  let cancelou = false;
  const stream = new ReadableStream({
    start(controlador) {
      controlador.enqueue(new TextEncoder().encode('data: {"response":"Começo da resposta"}\n\n'));
    },
    cancel() { cancelou = true; },
  });
  const erro = new SyntaxError('o cliente fechou a conexão');
  const pedacos = [];
  await assert.rejects(gerarResposta({ AI: { run: async () => stream } }, HISTORICO, TRECHOS, async (p) => {
    pedacos.push(p);
    throw erro;
  }), (recebido) => recebido === erro);

  assert.equal(cancelou, true);
  assert.equal(stream.locked, false);
  assert.deepEqual(pedacos, ['Começo da resposta']);
});

test('limita mensagens antigas sem cortar a pergunta atual nem incluir mensagens vazias', () => {
  const pergunta = 'x'.repeat(2000) + ' Qual é o prazo?';
  const falasAntigas = Array.from({ length: 9 }, (_, i) => ({ papel: i % 2 ? 'assistant' : 'user', conteudo: `Fala ${i}` }));
  const recentes = recortarHistorico([
    ...falasAntigas,
    { papel: 'assistant', conteudo: 'y'.repeat(2100) },
    { papel: 'assistant', conteudo: null },
    { papel: 'user', conteudo: pergunta },
  ]);
  assert.deepEqual(recentes[0], falasAntigas[4]);
  assert.equal(recentes.length, 7);
  assert.equal(recentes.at(-2).conteudo, 'y'.repeat(2000) + '…');
  assert.equal(recentes.at(-1).conteudo, pergunta);
  assert.match(montarInstrucoes([], { buscaWeb: false }), /Nenhum trecho relevante/);
});

test('classifica fonte oficial x secundária pelo domínio', () => {
  for (const d of ['planalto.gov.br', 'gov.br', 'www.gov.br', 'legis.senado.leg.br', 'portal.stf.jus.br', 'mpf.mp.br']) {
    assert.equal(ehFonteOficial(d), true, d);
  }
  for (const d of ['setcesp.org.br', 'totvs.com', 'gov.br.golpe.com', '']) assert.equal(ehFonteOficial(d), false, d);
  const { links } = linksDaWeb({ groundingChunks: [{ web: { uri: 'https://www.planalto.gov.br/lei', title: 'Lei 13.703' } }] });
  assert.equal(links[0].dominio, 'planalto.gov.br', 'sem domínio no título, usa o endereço');
  assert.equal(links[0].oficial, true);
});
