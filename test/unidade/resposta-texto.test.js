// Ajustes no texto e nas fontes das respostas da IA (bugs encontrados no teste do site)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pedacoComoTexto, dataBR, hojeBR, fontesCitadas, resumirTrecho, limparResposta } from '../../src/ai.js';
import { renderMarkdown } from '../../public/js/markdown.js';

test('pedaço numérico do Workers AI recupera o espaço perdido ("julgada em2023")', () => {
  assert.equal(pedacoComoTexto(2023, 'julgada em'), ' 2023');
  assert.equal(pedacoComoTexto(2026, 'Verificado em:'), ' 2026');
  assert.equal(pedacoComoTexto(2027, '31/01/'), '2027');
  assert.equal(pedacoComoTexto(' texto', 'a'), ' texto');
  assert.equal(pedacoComoTexto(undefined, 'a'), '');
});

test('datas no formato brasileiro', () => {
  assert.equal(dataBR('2026-11-27'), '27/11/2026');
  assert.match(hojeBR(new Date('2026-12-04T15:00:00Z')), /^04\/12\/2026$/);
});

test('só as fontes citadas na resposta são guardadas', () => {
  const fontes = [{ n: 1 }, { n: 2 }, { n: 3 }];
  assert.deepEqual(fontesCitadas('Regra [1] e exceção [3][1].', fontes).map((f) => f.n), [1, 3]);
  assert.deepEqual(fontesCitadas('A base não cobre esse assunto.', fontes), []);
});

test('Markdown renderiza tabelas', () => {
  const html = renderMarkdown('| Período | Valor |\n|---|---|\n| Até 31/01/2027 | **R$ 1,17** |');
  assert.match(html, /<table>/);
  assert.match(html, /<th>Período<\/th>/);
  assert.match(html, /<strong>R\$ 1,17<\/strong>/);
});

test('resumo do trecho (IA desligada) não corta linha de tabela no meio', () => {
  const linhas = Array.from({ length: 30 }, (_, i) => `| linha ${i} | valor ${i} |`).join('\n');
  const r = resumirTrecho(linhas);
  assert.ok(r.length < linhas.length);
  assert.match(r, /\|\n\n…$/);
  assert.equal(resumirTrecho('curto'), 'curto');
});

test('remove comentários entre colchetes e mantém citações e links', () => {
  assert.equal(limparResposta('Bom dia! Como posso ajudar hoje? [Nenhum trecho necessário]'), 'Bom dia! Como posso ajudar hoje?');
  assert.equal(limparResposta('Valor R$ 1,17 [1][3].'), 'Valor R$ 1,17 [1][3].');
  assert.equal(limparResposta('Veja [o portal](https://www.gov.br) [sem fonte]'), 'Veja [o portal](https://www.gov.br)');
});
