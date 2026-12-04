// Senhas e tokens (src/auth.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, validatePassword, generateTempPassword } from '../../src/auth.js';

test('hash e verificação de senha', async () => {
  const h = await hashPassword('Segredo2026');
  assert.ok(await verifyPassword('Segredo2026', h));
  assert.ok(!(await verifyPassword('segredo2026', h)));
  assert.ok(!(await verifyPassword('Segredo2026', 'formato-invalido')));
});

test('regras de senha', () => {
  assert.equal(validatePassword('Abc12345'), null);
  assert.match(validatePassword('curta1'), /8 caracteres/);
  assert.match(validatePassword('somenteletras'), /letras e números/);
});

test('senha provisória tem 12 caracteres, letras e números', () => {
  for (let i = 0; i < 50; i++) {
    const s = generateTempPassword();
    assert.equal(s.length, 12);
    assert.equal(validatePassword(s), null);
  }
});
