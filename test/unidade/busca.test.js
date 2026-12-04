// Busca BM25 e divisão em trechos (src/knowledge.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndex, search, parseMarkdown, splitIntoChunks } from '../../src/knowledge.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('a busca encontra os documentos certos', () => {
  const dir = path.join(RAIZ, 'knowledge', 'legislacao');
  const docs = readdirSync(dir).map((f, i) => {
    const { meta, body } = parseMarkdown(readFileSync(path.join(dir, f), 'utf8'));
    return { id: i, title: meta.titulo, category: meta.categoria, content: body };
  });
  const index = buildIndex(docs);
  const top = (q) => search(index, q, 3).map((c) => c.docTitle).join(' | ');
  assert.match(top('percentual de biodiesel B15'), /biodiesel/i);
  assert.match(top('capacidade máxima tanque suplementar caminhão'), /suplementar/i);
  assert.match(top('crédito PIS COFINS transportadora lucro real'), /PIS/i);
  assert.match(top('ARLA consumo emulador'), /ARLA/i);
});

test('divisão em trechos: um por seção, sem seções vazias', () => {
  const chunks = splitIntoChunks({
    id: 1,
    title: 'Doc',
    category: 'C',
    content: 'Introdução solta\n\n## Primeira\nTexto 1\n\n## Vazia\n\n### Terceira\nTexto 3',
  });
  assert.deepEqual(chunks.map((c) => c.heading), ['Introdução', 'Primeira', 'Terceira']);
  assert.equal(chunks[1].text, 'Texto 1');
});

test('frontmatter é lido e separado do corpo', () => {
  const { meta, body } = parseMarkdown('---\ntitulo: X\ncategoria: Y\n---\n\n## A\nB');
  assert.deepEqual(meta, { titulo: 'X', categoria: 'Y' });
  assert.equal(body, '## A\nB');
});
