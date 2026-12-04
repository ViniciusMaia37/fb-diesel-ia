// Contrato de src/db (docs/contratos.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarRepositorios } from '../../src/db/index.js';
import { assertConversa, assertMensagem, assertDocumento, assertDocumentoResumo, assertErroHttp } from './formatos.js';

const ana = { id: '00000000-0000-0000-0000-0000000000aa', papel: 'consultor' };
const bia = { id: '00000000-0000-0000-0000-0000000000bb', papel: 'consultor' };
const admin = { id: '00000000-0000-0000-0000-0000000000ad', papel: 'admin' };

test('conversas: criar, listar, obter, renomear, tocar e excluir', async () => {
  const env = {};
  const r = criarRepositorios(env, ana);
  const c = await r.conversas.criar();
  assertConversa(c);
  assert.equal(c.titulo, 'Nova conversa');

  const c2 = await r.conversas.criar({ titulo: 'ICMS' });
  await new Promise((ok) => setTimeout(ok, 5));
  await r.conversas.tocar(c.id);
  const lista = await r.conversas.listar();
  lista.forEach(assertConversa);
  assert.deepEqual(lista.map((x) => x.id), [c.id, c2.id], 'mais recente primeiro');

  assert.equal((await r.conversas.renomear(c.id, 'Biodiesel')).titulo, 'Biodiesel');
  await r.conversas.excluir(c.id);
  assert.equal(await r.conversas.obter(c.id), null);
  await assertErroHttp(r.conversas.excluir(c.id), 404);
});

test('mensagens: inserir e listar em ordem; exclusão da conversa apaga as mensagens', async () => {
  const env = {};
  const r = criarRepositorios(env, ana);
  const c = await r.conversas.criar();
  const m1 = await r.mensagens.inserir({ conversaId: c.id, papel: 'user', conteudo: 'Pergunta' });
  const m2 = await r.mensagens.inserir({ conversaId: c.id, papel: 'assistant', conteudo: 'Resposta', fontes: [{ n: 1 }] });
  assertMensagem(m1);
  assertMensagem(m2);
  assert.deepEqual(m1.fontes, []);
  assert.deepEqual((await r.mensagens.listar(c.id)).map((m) => m.id), [m1.id, m2.id]);
  await assertErroHttp(r.mensagens.inserir({ conversaId: c.id, papel: 'sistema', conteudo: 'x' }), 400);

  await r.conversas.excluir(c.id);
  await assertErroHttp(r.mensagens.listar(c.id), 404);
});

test('isolamento: um usuário não vê nem altera a conversa de outro', async () => {
  const env = {};
  const daAna = criarRepositorios(env, ana);
  const daBia = criarRepositorios(env, bia);
  const c = await daAna.conversas.criar({ titulo: 'Privada' });
  await daAna.mensagens.inserir({ conversaId: c.id, papel: 'user', conteudo: 'segredo da Ana' });

  assert.deepEqual(await daBia.conversas.listar(), []);
  assert.equal(await daBia.conversas.obter(c.id), null);
  await assertErroHttp(daBia.mensagens.listar(c.id), 404);
  await assertErroHttp(daBia.mensagens.inserir({ conversaId: c.id, papel: 'user', conteudo: 'x' }), 404);
  await assertErroHttp(daBia.conversas.renomear(c.id, 'invadida'), 404);
  await assertErroHttp(daBia.conversas.excluir(c.id), 404);
});

test('documentos: só admin salva e exclui; todos leem', async () => {
  const env = {};
  const repAdmin = criarRepositorios(env, admin);
  const repAna = criarRepositorios(env, ana);

  const d = await repAdmin.documentos.salvar({ titulo: 'ICMS', categoria: 'Tributário', conteudo: '## Seção\nTexto' });
  assertDocumento(d);
  assert.equal(d.origem, 'admin');

  const lista = await repAna.documentos.listar();
  lista.forEach(assertDocumentoResumo);
  assert.equal(lista.length, 1);
  assertDocumento(await repAna.documentos.obter(d.id));

  await assertErroHttp(repAna.documentos.salvar({ titulo: 'X', conteudo: 'Y' }), 403);
  await assertErroHttp(repAna.documentos.excluir(d.id), 403);

  const editado = await repAdmin.documentos.salvar({ ...d, titulo: 'ICMS monofásico' });
  assert.equal(editado.id, d.id);
  assert.equal(editado.titulo, 'ICMS monofásico');

  await repAdmin.documentos.excluir(d.id);
  assert.equal(await repAna.documentos.obter(d.id), null);
});

test('sem usuário: 401', () => {
  assert.throws(() => criarRepositorios({}, null), (e) => e.status === 401);
});
