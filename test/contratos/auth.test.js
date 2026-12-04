// Contrato de src/auth (docs/contratos.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exigirUsuario, exigirAdmin } from '../../src/auth/index.js';
import { assertUsuario, assertErroHttp } from './formatos.js';

const env = {
  USUARIOS_STUB: {
    'tok-admin': { id: '00000000-0000-0000-0000-000000000001', email: 'admin@teste.local', nome: 'Admin', papel: 'admin' },
    'tok-cons': { id: '00000000-0000-0000-0000-000000000002', email: 'cons@teste.local', nome: 'Consultor', papel: 'consultor' },
    'tok-novo': { id: '00000000-0000-0000-0000-000000000003', email: 'novo@teste.local', nome: 'Novo', papel: 'consultor', deveTrocarSenha: true },
  },
};
const req = (token) => new Request('https://teste.local/api', { headers: token ? { Authorization: `Bearer ${token}` } : {} });

test('exigirUsuario devolve um Usuario completo', async () => {
  const u = await exigirUsuario(req('tok-cons'), env);
  assertUsuario(u);
  assert.equal(u.papel, 'consultor');
});

test('exigirUsuario: 401 sem sessão ou com token inválido', async () => {
  await assertErroHttp(exigirUsuario(req(null), env), 401);
  await assertErroHttp(exigirUsuario(req('nao-existe'), env), 401);
});

test('exigirUsuario: 403 com senha provisória, salvo quando permitido', async () => {
  await assertErroHttp(exigirUsuario(req('tok-novo'), env), 403);
  const u = await exigirUsuario(req('tok-novo'), env, { permitirSenhaProvisoria: true });
  assert.equal(u.deveTrocarSenha, true);
});

test('exigirAdmin: libera admin e barra consultor com 403', async () => {
  assertUsuario(await exigirAdmin(req('tok-admin'), env));
  await assertErroHttp(exigirAdmin(req('tok-cons'), env), 403);
});
