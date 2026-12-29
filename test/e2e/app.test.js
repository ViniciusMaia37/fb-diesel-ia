// Testes de ponta a ponta: sobe o Worker localmente (wrangler dev --env test, IA desligada)
// ligado ao Supabase dev. Não usa a chave secreta: entra com um admin de teste (E2E_ADMIN_EMAIL e
// E2E_ADMIN_SENHA em .dev.vars) e faz tudo pelo próprio site, inclusive a gestão de usuários
// (Edge Function pl-admin-usuarios). No CI elas vêm dos secrets do repositório; sem elas, o teste é pulado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { ROOT, lerDevVars } from '../../scripts/supabase-env.js';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const dev = lerDevVars();
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || dev.E2E_ADMIN_EMAIL || '';
const ADMIN_SENHA = process.env.E2E_ADMIN_SENHA || dev.E2E_ADMIN_SENHA || '';
const semChave = (!ADMIN_EMAIL || !ADMIN_SENHA) && 'sem E2E_ADMIN_EMAIL/E2E_ADMIN_SENHA em .dev.vars';

const sufixo = randomUUID().slice(0, 8);
// E-mail fixo: o login no Auth (compartilhado) não é apagado ao excluir do Perito, então é reaproveitado
const CONS_EMAIL = 'e2e-consultor@teste.invalid';
const DOC_TITULO = `Teste zebra ${sufixo}`;
// Estado local do wrangler numa pasta curta (caminhos longos falham no Windows)
const tmp = mkdtempSync(path.join(tmpdir(), 'fbperito-'));
let server;
let limpar = async () => {};

before(async () => {
  if (semChave) return;

  server = spawn(process.execPath, [WRANGLER, 'dev', '--env', 'test', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', tmp], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    let log = '';
    server.stdout.on('data', (d) => (log += d));
    server.stderr.on('data', (d) => (log += d));
    const t = setTimeout(() => reject(new Error('wrangler dev não subiu:\n' + log.slice(-2000))), 60_000);
    const check = async () => {
      try {
        const r = await fetch(`${BASE}/api/auth/me`);
        if (r.status === 401) { clearTimeout(t); return resolve(); }
      } catch { /* ainda subindo */ }
      setTimeout(check, 500);
    };
    check();
    server.on('exit', (c) => reject(new Error(`wrangler saiu: ${c}\n${log.slice(-2000)}`)));
  });
});

after(async () => {
  await limpar().catch(() => {});
  server?.kill();
  try { rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows pode segurar o arquivo */ }
  // a limpeza (consultor e documento de teste) roda pelo site, antes de derrubar o servidor
});

function client() {
  let cookie = '';
  return async (p, { method = 'GET', body, raw = false } = {}) => {
    const res = await fetch(BASE + p, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    if (raw) return res;
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };
}

test('fluxo completo: admin, consultor, chat e histórico', { skip: semChave }, async () => {
  const admin = client();

  assert.equal((await admin('/api/conversations')).status, 401);
  assert.equal((await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN_EMAIL, password: 'errada123' } })).status, 401);
  const login = await admin('/api/auth/login', { method: 'POST', body: { email: ADMIN_EMAIL, password: ADMIN_SENHA } });
  assert.equal(login.status, 200);
  assert.equal((await admin('/api/conversations')).status, 200);
  limpar = async () => {
    const lista = (await admin('/api/admin/users')).data.users || [];
    for (const u of lista.filter((x) => x.email === CONS_EMAIL)) await admin(`/api/admin/users/${u.id}`, { method: 'DELETE' });
    const docs = (await admin('/api/documents')).data.documents || [];
    for (const d of docs.filter((x) => x.title === DOC_TITULO)) await admin(`/api/admin/documents/${d.id}`, { method: 'DELETE' });
  };
  await limpar(); // sobra de uma execução interrompida

  // admin cria consultor. Na 1ª execução nasce no Auth com senha provisória; nas seguintes o login
  // já existe no Auth (compartilhado), então só ganha o perfil e o admin gera uma senha provisória.
  const created = await admin('/api/admin/users', { method: 'POST', body: { name: 'Consultor Teste', email: CONS_EMAIL } });
  assert.equal(created.status, 201);
  const uid = created.data.user.id;
  let temp = created.data.temporaryPassword;
  if (!temp) {
    assert.equal(created.data.existingAccount, true);
    const reset = await admin(`/api/admin/users/${uid}`, { method: 'PATCH', body: { resetPassword: true } });
    assert.equal(reset.status, 200);
    temp = reset.data.temporaryPassword;
  }
  assert.ok(temp && temp.length >= 8);
  assert.equal((await admin('/api/admin/users', { method: 'POST', body: { name: 'Dup', email: CONS_EMAIL } })).status, 409);

  // consultor entra; a senha provisória bloqueia o resto até trocar
  const cons = client();
  const loginCons = await cons('/api/auth/login', { method: 'POST', body: { email: CONS_EMAIL, password: temp } });
  assert.equal(loginCons.status, 200);
  assert.equal(loginCons.data.user.mustChangePassword, true);
  assert.equal((await cons('/api/conversations')).status, 403);
  // troca só com a senha nova (a sessão já comprova quem é); repetir a provisória é recusado
  assert.equal((await cons('/api/auth/change-password', { method: 'POST', body: { newPassword: 'curta' } })).status, 400);
  assert.equal((await cons('/api/auth/change-password', { method: 'POST', body: { newPassword: temp } })).status, 400);
  assert.equal((await cons('/api/auth/change-password', { method: 'POST', body: { newPassword: 'Consultor2026' } })).status, 200);
  // depois do primeiro acesso, trocar sem a senha atual é recusado
  assert.equal((await cons('/api/auth/change-password', { method: 'POST', body: { newPassword: 'NovaSenha2026' } })).status, 403);
  assert.equal((await cons('/api/conversations')).status, 200);
  assert.equal((await cons('/api/admin/users')).status, 403);
  assert.equal((await cons('/api/admin/stats')).status, 403);

  // fontes
  const docs = await cons('/api/documents');
  assert.ok(docs.data.documents.length >= 10, 'base de conhecimento importada');

  // conversa com resposta em streaming (IA desligada devolve os trechos)
  const conv = await cons('/api/conversations', { method: 'POST', body: {} });
  assert.equal(conv.status, 201);
  const id = conv.data.conversation.id;
  const res = await cons(`/api/conversations/${id}/messages`, { method: 'POST', body: { content: 'Qual o valor do ICMS ad rem do diesel?' }, raw: true });
  const text = await res.text();
  assert.match(text, /event: sources/);
  assert.match(text, /ICMS/);
  assert.match(text, /event: done/);

  // histórico salvo e título automático
  const hist = await cons(`/api/conversations/${id}`);
  assert.equal(hist.data.messages.length, 2);
  assert.equal(hist.data.messages[1].role, 'assistant');
  assert.ok(hist.data.messages[1].sources.length > 0);
  assert.match(hist.data.conversation.title, /ICMS/);

  // isolamento (RLS): admin não vê nem apaga conversa do consultor
  assert.equal((await admin(`/api/conversations/${id}`)).status, 404);
  assert.equal((await admin(`/api/conversations/${id}`, { method: 'DELETE' })).status, 404);

  // avaliação 👍/👎: só na resposta da IA da própria conversa; o 👎 aparece no painel do admin
  const [pergunta, resposta] = hist.data.messages;
  assert.equal(resposta.feedback, null);
  assert.equal((await cons(`/api/messages/${pergunta.id}/feedback`, { method: 'PUT', body: { voto: 1 } })).status, 404);
  assert.equal((await admin(`/api/messages/${resposta.id}/feedback`, { method: 'PUT', body: { voto: 1 } })).status, 404);
  assert.equal((await cons(`/api/messages/${resposta.id}/feedback`, { method: 'PUT', body: { voto: 2 } })).status, 400);
  assert.equal((await cons(`/api/messages/${resposta.id}/feedback`, { method: 'PUT', body: { voto: 1 } })).status, 200);
  const voto = await cons(`/api/messages/${resposta.id}/feedback`, { method: 'PUT', body: { voto: -1, comentario: 'Faltou a vigência' } });
  assert.equal(voto.status, 200);
  assert.deepEqual((await cons(`/api/conversations/${id}`)).data.messages[1].feedback, { voto: -1, comentario: 'Faltou a vigência' });
  assert.equal((await cons('/api/admin/feedback')).status, 403);
  const negativas = await admin('/api/admin/feedback');
  const minha = negativas.data.feedback.find((f) => f.comentario === 'Faltou a vigência');
  assert.ok(minha, 'o 👎 do consultor aparece no painel');
  assert.match(minha.pergunta, /ICMS/);
  assert.equal(minha.usuario, 'Consultor Teste');
  assert.equal((await cons(`/api/messages/${resposta.id}/feedback`, { method: 'DELETE' })).status, 200);
  assert.equal((await cons(`/api/conversations/${id}`)).data.messages[1].feedback, null);

  // consultor não cria documento
  assert.equal((await cons('/api/admin/documents', { method: 'POST', body: { title: 'x', content: 'y' } })).status, 403);

  // documento criado pelo admin entra na busca na hora
  const novo = await admin('/api/admin/documents', {
    method: 'POST',
    body: { title: DOC_TITULO, category: 'Teste', content: '## Seção\nPalavra única: xilofonezebra.' },
  });
  assert.equal(novo.status, 201);
  const conv2 = (await cons('/api/conversations', { method: 'POST', body: {} })).data.conversation.id;
  const t2 = await (await cons(`/api/conversations/${conv2}/messages`, { method: 'POST', body: { content: 'xilofonezebra' }, raw: true })).text();
  assert.match(t2, /Teste zebra/);
  assert.equal((await admin(`/api/admin/documents/${novo.data.document.id}`, { method: 'DELETE' })).status, 200);

  // estatísticas do painel
  const stats = await admin('/api/admin/stats');
  assert.equal(stats.status, 200);
  assert.ok(stats.data.documents >= 10);
  assert.equal(typeof stats.data.likes, 'number');
  assert.equal(typeof stats.data.dislikes, 'number');

  // desativar consultor corta o acesso na hora; reativar devolve
  assert.equal((await admin(`/api/admin/users/${uid}`, { method: 'PATCH', body: { active: false } })).status, 200);
  assert.equal((await cons('/api/conversations')).status, 401);
  assert.equal((await cons('/api/auth/login', { method: 'POST', body: { email: CONS_EMAIL, password: 'Consultor2026' } })).status, 403);

  // admin não pode se rebaixar
  const me = (await admin('/api/auth/me')).data.user;
  assert.equal((await admin(`/api/admin/users/${me.id}`, { method: 'PATCH', body: { role: 'consultor' } })).status, 400);

  // excluir consultor tira o perfil (o histórico sai em cascata). O login dele no Auth compartilhado
  // continua existindo, mas sem perfil do Perito ele não entra.
  assert.equal((await admin(`/api/admin/users/${uid}`, { method: 'DELETE' })).status, 200);
  assert.ok(!(await admin('/api/admin/users')).data.users.some((u) => u.id === uid));
  assert.equal((await cons('/api/auth/login', { method: 'POST', body: { email: CONS_EMAIL, password: 'Consultor2026' } })).status, 403);

  // logout encerra a sessão
  assert.equal((await admin('/api/auth/logout', { method: 'POST', body: {} })).status, 200);
  assert.equal((await admin('/api/conversations')).status, 401);

  // CSRF: POST sem JSON é recusado
  const form = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a&password=b' });
  assert.equal(form.status, 415);

  // telas estáticas servidas
  const page = await fetch(BASE + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Perito Legislação FB/);
});

