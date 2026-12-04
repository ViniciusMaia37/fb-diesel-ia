// Validadores dos tipos definidos em docs/contratos.md.
// A versão provisória (stub) e a versão real de cada módulo precisam passar nos mesmos testes.
import assert from 'node:assert/strict';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function assertUsuario(u) {
  assert.equal(typeof u.id, 'string');
  assert.equal(typeof u.email, 'string');
  assert.equal(typeof u.nome, 'string');
  assert.ok(['admin', 'consultor'].includes(u.papel), `papel inválido: ${u.papel}`);
  assert.equal(typeof u.deveTrocarSenha, 'boolean');
  assert.equal(typeof u.accessToken, 'string');
}

export function assertConversa(c) {
  assert.ok(Number.isInteger(c.id));
  assert.equal(typeof c.titulo, 'string');
  assert.match(c.criadaEm, ISO);
  assert.match(c.atualizadaEm, ISO);
  assert.deepEqual(Object.keys(c).sort(), ['atualizadaEm', 'criadaEm', 'id', 'titulo']);
}

export function assertMensagem(m) {
  assert.ok(Number.isInteger(m.id));
  assert.ok(Number.isInteger(m.conversaId));
  assert.ok(['user', 'assistant'].includes(m.papel));
  assert.equal(typeof m.conteudo, 'string');
  assert.ok(Array.isArray(m.fontes));
  assert.match(m.criadaEm, ISO);
}

const CAMPOS_RESUMO = ['atualizadoEm', 'categoria', 'fonte', 'id', 'origem', 'slug', 'titulo', 'url', 'verificadoEm'];

export function assertDocumentoResumo(d) {
  assert.deepEqual(Object.keys(d).sort(), CAMPOS_RESUMO);
  assert.ok(Number.isInteger(d.id));
  assert.ok(['arquivo', 'admin'].includes(d.origem));
}

export function assertDocumento(d) {
  assert.deepEqual(Object.keys(d).sort(), [...CAMPOS_RESUMO, 'conteudo'].sort());
  assert.equal(typeof d.conteudo, 'string');
}

export function assertTrecho(t) {
  assert.deepEqual(
    Object.keys(t).sort(),
    ['categoria', 'documentoId', 'documentoTitulo', 'fonte', 'relevancia', 'secao', 'texto', 'url', 'verificadoEm']
  );
  assert.equal(typeof t.texto, 'string');
  assert.equal(typeof t.relevancia, 'number');
}

/** Executa a promessa e confere que ela falha com ErroHttp do status esperado. */
export async function assertErroHttp(promessa, status) {
  await assert.rejects(promessa, (e) => {
    assert.equal(e.name, 'ErroHttp');
    assert.equal(e.status, status);
    assert.equal(typeof e.message, 'string');
    return true;
  });
}
