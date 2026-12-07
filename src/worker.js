// FB Consult · Perito Legislação FB — API no Cloudflare Workers (Supabase + Workers AI)
import * as auth from './auth.js';
import { buildIndex, search } from './knowledge.js';
import { aiEnabled, generateAnswer, offlineAnswer, fontesCitadas, limparResposta } from './ai.js';
import { ErroHttp } from './comum/erros.js';
import { authApi, rest, lerJwt, ErroSupabase } from './supabase.js';

const COOKIE_NAME = 'fbsid';
const MAX_BODY = 1_000_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

// ---------- Utilidades HTTP ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(status, data, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...headers },
  });
}

async function readJson(request) {
  // Exigir JSON impede envios de formulários de outros sites (proteção CSRF junto com SameSite=Strict)
  if (!(request.headers.get('content-type') || '').includes('application/json')) {
    throw new HttpError(415, 'Envie os dados em JSON.');
  }
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'Conteúdo muito grande.');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
}

const str = (v, max = 10_000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const agora = () => new Date().toISOString();

function idNumerico(valor, mensagem) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, mensagem);
  return id;
}

function idUsuario(valor) {
  if (!UUID_RE.test(String(valor))) throw new HttpError(404, 'Usuário não encontrado.');
  return String(valor);
}

// ---------- Base de conhecimento (índice de busca em memória) ----------

// Refeito quando muda a quantidade de documentos ou a data da última alteração
let kbCache = { version: null, index: null };
async function getIndex(env, token) {
  const { dados, total } = await rest(env, 'documents?deleted=is.false&select=updated_at&order=updated_at.desc&limit=1', {
    token,
    contar: true,
  });
  const version = `${total}|${dados?.[0]?.updated_at || ''}`;
  if (kbCache.version !== version || !kbCache.index) {
    const { dados: docs } = await rest(
      env,
      'documents?deleted=is.false&select=id,title,category,source,url,verified_at,content',
      { token }
    );
    kbCache = { version, index: buildIndex(docs || []) };
  }
  return kbCache.index;
}

// ---------- Sessão (tokens do Supabase Auth em cookie HttpOnly) ----------

function lerCookieSessao(request) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k !== COOKIE_NAME) continue;
    try {
      const s = JSON.parse(atob(decodeURIComponent(v.join('='))));
      return s && typeof s.a === 'string' && typeof s.r === 'string' ? s : null;
    } catch {
      return null;
    }
  }
  return null;
}

function cookieSessao(sessao, env, secure) {
  const hours = Number(env.SESSION_HOURS || 12);
  const valor = encodeURIComponent(btoa(JSON.stringify(sessao)));
  return `${COOKIE_NAME}=${valor}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${hours * 3600}${secure ? '; Secure' : ''}`;
}

const limparCookieSessao = (secure) =>
  `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;

function usuarioDoPerfil(p) {
  return {
    id: p.id,
    username: p.email, // as telas mostram o "login"; agora é o e-mail
    email: p.email,
    name: p.nome,
    role: p.papel,
    mustChangePassword: !!p.deve_trocar_senha,
  };
}

/**
 * Lê a sessão do cookie, renova o token quando está para vencer e carrega o perfil.
 * O perfil é lido com o token do próprio usuário: se o token for inválido, o Supabase recusa.
 */
async function sessaoDaRequisicao(env, request) {
  const s = lerCookieSessao(request);
  if (!s) return null;
  const hours = Number(env.SESSION_HOURS || 12);
  if (s.s && Date.now() - s.s > hours * 3600_000) return null; // tempo máximo de sessão

  let { a: token, r: refresh } = s;
  let renovada = null;
  const payload = lerJwt(token);
  if (!payload?.exp || payload.exp * 1000 < Date.now() + 60_000) {
    try {
      const t = await authApi(env, '/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refresh } });
      token = t.access_token;
      refresh = t.refresh_token;
      renovada = { a: token, r: refresh, s: s.s || Date.now() };
    } catch {
      return null;
    }
  }

  const sub = lerJwt(token)?.sub;
  if (!UUID_RE.test(String(sub))) return null;
  let perfil;
  try {
    perfil = (await rest(env, `profiles?id=eq.${sub}&select=*`, { token })).dados?.[0];
  } catch (err) {
    if (err instanceof ErroSupabase && (err.status === 401 || err.status === 403)) return null;
    throw err;
  }
  if (!perfil || !perfil.ativo) return null;
  return { user: usuarioDoPerfil(perfil), token, renovada };
}

// ---------- Rotas ----------

const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, handler, auth: opts.auth ?? 'user' });
};

function publicUser(p) {
  return {
    id: p.id,
    username: p.email,
    email: p.email,
    name: p.nome,
    role: p.papel,
    active: !!p.ativo,
    mustChangePassword: !!p.deve_trocar_senha,
    createdAt: p.criado_em,
    lastLoginAt: p.ultimo_acesso_em,
  };
}

async function entrarComSenha(env, email, password) {
  try {
    return await authApi(env, '/token?grant_type=password', { method: 'POST', body: { email, password } });
  } catch (err) {
    if (!(err instanceof ErroSupabase)) throw err;
    if (err.status === 429) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos e tente novamente.');
    if (/banned/i.test(err.message)) throw new HttpError(403, 'Usuário desativado. Fale com o administrador.');
    if (err.status >= 400 && err.status < 500) return null;
    throw err;
  }
}

// --- Autenticação ---

route('POST', '/api/auth/login', async ({ env, request, secure }) => {
  const body = await readJson(request);
  const email = str(body.email ?? body.username, 200).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) throw new HttpError(400, 'Informe o e-mail e a senha.');

  const t = await entrarComSenha(env, email, password);
  if (!t) throw new HttpError(401, 'E-mail ou senha incorretos.');

  const perfil = (await rest(env, `profiles?id=eq.${t.user.id}&select=*`, { token: t.access_token })).dados?.[0];
  if (!perfil || !perfil.ativo) {
    await authApi(env, '/logout', { method: 'POST', token: t.access_token }).catch(() => {});
    throw new HttpError(403, 'Usuário desativado. Fale com o administrador.');
  }
  const { dados } = await rest(env, `profiles?id=eq.${perfil.id}`, {
    method: 'PATCH',
    admin: true,
    body: { ultimo_acesso_em: agora() },
    retornar: true,
  });
  const sessao = { a: t.access_token, r: t.refresh_token, s: Date.now() };
  return json(200, { user: publicUser(dados?.[0] || perfil) }, { 'Set-Cookie': cookieSessao(sessao, env, secure) });
}, { auth: 'none' });

route('POST', '/api/auth/logout', async ({ env, request, secure }) => {
  const s = lerCookieSessao(request);
  if (s) await authApi(env, '/logout', { method: 'POST', token: s.a }).catch(() => {});
  return json(200, { ok: true }, { 'Set-Cookie': limparCookieSessao(secure) });
}, { auth: 'none' });

route('GET', '/api/auth/me', async ({ env, user }) => {
  const enabled = aiEnabled(env);
  return json(200, { user, ai: { enabled, model: enabled ? env.AI_MODEL : null } });
}, { auth: 'any' });

route('POST', '/api/auth/change-password', async ({ env, request, user, secure }) => {
  const body = await readJson(request);
  const atual = String(body.currentPassword || '');
  const t = await entrarComSenha(env, user.email, atual);
  if (!t) throw new HttpError(400, 'A senha atual está incorreta.');
  const newPassword = String(body.newPassword || '');
  const problem = auth.validatePassword(newPassword);
  if (problem) throw new HttpError(400, problem);
  if (newPassword === atual) throw new HttpError(400, 'A nova senha deve ser diferente da atual.');

  await authApi(env, `/admin/users/${user.id}`, { method: 'PUT', admin: true, body: { password: newPassword } });
  await rest(env, `profiles?id=eq.${user.id}`, { method: 'PATCH', admin: true, body: { deve_trocar_senha: false } });
  // Encerra as outras sessões e mantém esta, com o token novo
  await authApi(env, '/logout?scope=others', { method: 'POST', token: t.access_token }).catch(() => {});
  const sessao = { a: t.access_token, r: t.refresh_token, s: Date.now() };
  return json(200, { ok: true }, { 'Set-Cookie': cookieSessao(sessao, env, secure) });
}, { auth: 'any' });

// --- Conversas (sempre com o token do usuário: o RLS garante que são dele) ---

async function ownConversation(env, token, id) {
  const convId = idNumerico(id, 'Conversa não encontrada.');
  const conv = (await rest(env, `conversations?id=eq.${convId}&select=*`, { token })).dados?.[0];
  if (!conv) throw new HttpError(404, 'Conversa não encontrada.');
  return conv;
}

route('GET', '/api/conversations', async ({ env, token }) => {
  const { dados } = await rest(
    env,
    'conversations?select=id,title,created_at,updated_at&order=updated_at.desc,id.desc&limit=500',
    { token }
  );
  return json(200, { conversations: dados || [] });
});

route('POST', '/api/conversations', async ({ env, request, token }) => {
  const body = await readJson(request);
  const title = str(body.title, 120) || 'Nova conversa';
  const { dados } = await rest(env, 'conversations', { method: 'POST', token, body: { title }, retornar: true });
  return json(201, { conversation: dados[0] });
});

route('GET', '/api/conversations/:id', async ({ env, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  const { dados } = await rest(
    env,
    `messages?conversation_id=eq.${conv.id}&select=id,role,content,sources,created_at,feedback(voto,comentario)&order=id.asc`,
    { token }
  );
  const messages = (dados || []).map(({ feedback, ...m }) => ({
    ...m,
    sources: m.sources || [],
    feedback: feedback?.[0] || null, // avaliação do próprio usuário (RLS)
  }));
  return json(200, { conversation: conv, messages });
});

// --- Avaliação das respostas (👍/👎) ---

route('PUT', '/api/messages/:id/feedback', async ({ env, request, token, params }) => {
  const id = idNumerico(params.id, 'Resposta não encontrada.');
  const body = await readJson(request);
  const voto = body.voto === 1 || body.voto === -1 ? body.voto : null;
  if (!voto) throw new HttpError(400, 'Voto inválido.');
  const comentario = str(body.comentario, 1000) || null;
  try {
    // O RLS só aceita respostas da IA nas conversas do próprio usuário
    await rest(env, 'feedback?on_conflict=message_id,user_id', {
      method: 'POST',
      token,
      upsert: true,
      body: { message_id: id, voto, comentario, updated_at: agora() },
    });
  } catch (err) {
    if (err instanceof ErroSupabase && (err.status === 403 || err.status === 409 || err.status === 401)) {
      throw new HttpError(404, 'Resposta não encontrada.');
    }
    throw err;
  }
  return json(200, { feedback: { voto, comentario } });
});

route('DELETE', '/api/messages/:id/feedback', async ({ env, token, params }) => {
  const id = idNumerico(params.id, 'Resposta não encontrada.');
  await rest(env, `feedback?message_id=eq.${id}`, { method: 'DELETE', token });
  return json(200, { ok: true });
});

route('PATCH', '/api/conversations/:id', async ({ env, request, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  const title = str((await readJson(request)).title, 120);
  if (!title) throw new HttpError(400, 'Informe um título.');
  await rest(env, `conversations?id=eq.${conv.id}`, { method: 'PATCH', token, body: { title } });
  return json(200, { ok: true });
});

route('DELETE', '/api/conversations/:id', async ({ env, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  await rest(env, `conversations?id=eq.${conv.id}`, { method: 'DELETE', token }); // mensagens saem em cascata
  return json(200, { ok: true });
});

// Envia uma pergunta e devolve a resposta em streaming (Server-Sent Events)
route('POST', '/api/conversations/:id/messages', async ({ env, ctx, request, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  const content = str((await readJson(request)).content, 8000);
  if (!content) throw new HttpError(400, 'Escreva uma pergunta.');

  const previous =
    (await rest(env, `messages?conversation_id=eq.${conv.id}&select=role,content&order=id.asc`, { token })).dados || [];

  await rest(env, 'messages', { method: 'POST', token, body: { conversation_id: conv.id, role: 'user', content } });
  if (!previous.length && conv.title === 'Nova conversa') {
    const title = content.length > 60 ? content.slice(0, 57).trimEnd() + '…' : content;
    await rest(env, `conversations?id=eq.${conv.id}`, { method: 'PATCH', token, body: { title } });
  }

  // Busca pela pergunta atual; se vier pouco, soma a pergunta anterior (perguntas de continuação)
  const index = await getIndex(env, token);
  const lastUserQuestion = [...previous].reverse().find((m) => m.role === 'user')?.content || '';
  let chunks = search(index, content, 6);
  if (chunks.length < 3 && lastUserQuestion) chunks = search(index, `${content} ${lastUserQuestion}`, 6);

  const sources = chunks.map((c, i) => ({
    n: i + 1,
    docId: c.docId,
    title: c.docTitle,
    heading: c.heading,
    category: c.category,
    url: c.url,
    verifiedAt: c.verifiedAt,
  }));

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = (name, data) => writer.write(encoder.encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`));

  const work = (async () => {
    try {
      await send('sources', { sources });
      let answer = '';
      if (aiEnabled(env)) {
        let partial = '';
        try {
          answer = await generateAnswer(env, [...previous, { role: 'user', content }], chunks, (delta) => {
            partial += delta;
            send('delta', { text: delta });
          });
        } catch (err) {
          // Cota diária esgotada ou IA indisponível: completa com os trechos da base
          console.error('[IA] falha:', err?.message || err);
          const fallback = offlineAnswer(chunks, 'quota');
          answer = partial ? `${partial}\n\n${fallback}` : fallback;
          await send('delta', { text: partial ? `\n\n${fallback}` : fallback });
        }
        if (!answer.trim()) {
          answer = offlineAnswer(chunks, 'quota');
          await send('delta', { text: answer });
        }
      } else {
        answer = offlineAnswer(chunks, 'off');
        await send('delta', { text: answer });
      }

      // Guarda e mostra só as fontes que a resposta citou ([1], [2]...): sem citação, sem fonte
      const bruta = answer;
      answer = limparResposta(answer) || bruta; // tira comentários entre colchetes ("[Nenhum trecho...]")
      const citadas = fontesCitadas(answer, sources);
      const { dados: salva } = await rest(env, 'messages', {
        method: 'POST',
        token,
        body: { conversation_id: conv.id, role: 'assistant', content: answer, sources: citadas },
        retornar: true,
      });
      const { dados: atualizada } = await rest(env, `conversations?id=eq.${conv.id}&select=id,title,updated_at`, {
        method: 'PATCH',
        token,
        body: { updated_at: agora() },
        retornar: true,
      });
      await send('done', {
        messageId: salva?.[0]?.id,
        conversation: atualizada?.[0],
        sources: citadas,
        // texto final limpo, só quando mudou: a tela troca o que mostrou durante o streaming
        ...(answer !== bruta ? { text: answer } : {}),
      });
    } catch (err) {
      console.error('[chat] erro:', err?.message || err);
      await send('error', { message: 'Não foi possível gerar a resposta agora. Tente novamente em instantes.' }).catch(() => {});
    } finally {
      await writer.close().catch(() => {});
    }
  })();
  ctx.waitUntil(work);

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

// --- Fontes (base de conhecimento) ---

route('GET', '/api/documents', async ({ env, token }) => {
  const { dados } = await rest(
    env,
    'documents?deleted=is.false&select=id,slug,title,category,source,url,verified_at,origin,updated_at&order=category.asc,title.asc',
    { token }
  );
  return json(200, { documents: dados || [] });
});

route('GET', '/api/documents/:id', async ({ env, token, params }) => {
  const id = idNumerico(params.id, 'Documento não encontrado.');
  const document = (await rest(env, `documents?id=eq.${id}&deleted=is.false&select=*`, { token })).dados?.[0];
  if (!document) throw new HttpError(404, 'Documento não encontrado.');
  return json(200, { document });
});

// --- Administração: usuários (Supabase Auth com a chave secreta, só no Worker) ---

async function perfil(env, id) {
  return (await rest(env, `profiles?id=eq.${id}&select=*`, { admin: true })).dados?.[0] || null;
}

async function activeAdminsExcept(env, id) {
  const { total } = await rest(env, `profiles?papel=eq.admin&ativo=is.true&id=neq.${id}&select=id`, {
    admin: true,
    contar: true,
  });
  return total ?? 0;
}

route('GET', '/api/admin/users', async ({ env }) => {
  const { dados } = await rest(env, 'profiles?select=*&order=nome.asc', { admin: true });
  return json(200, { users: (dados || []).map(publicUser) });
}, { auth: 'admin' });

route('POST', '/api/admin/users', async ({ env, request }) => {
  const body = await readJson(request);
  const email = str(body.email ?? body.username, 200).toLowerCase();
  const name = str(body.name, 120);
  const role = body.role === 'admin' ? 'admin' : 'consultor';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Informe um e-mail válido.');
  if (!name) throw new HttpError(400, 'Informe o nome.');
  const password = body.password ? String(body.password) : auth.generateTempPassword();
  const problem = auth.validatePassword(password);
  if (problem) throw new HttpError(400, problem);

  let criado;
  try {
    criado = await authApi(env, '/admin/users', {
      method: 'POST',
      admin: true,
      body: {
        email,
        password,
        email_confirm: true,
        user_metadata: { nome: name },
        app_metadata: { criado_pelo_admin: true },
      },
    });
  } catch (err) {
    if (err instanceof ErroSupabase && (err.status === 422 || /already/i.test(err.message))) {
      throw new HttpError(409, 'Já existe um usuário com esse e-mail.');
    }
    throw err;
  }
  const id = criado.id || criado.user?.id;
  const campos = { nome: name, ativo: true, deve_trocar_senha: true, ...(role === 'admin' ? { papel: 'admin' } : {}) };
  const { dados } = await rest(env, `profiles?id=eq.${id}`, { method: 'PATCH', admin: true, body: campos, retornar: true });
  // A senha provisória volta uma única vez, para o administrador repassar ao consultor
  return json(201, { user: publicUser(dados[0]), temporaryPassword: password });
}, { auth: 'admin' });

route('PATCH', '/api/admin/users/:id', async ({ env, request, user: me, params }) => {
  const id = idUsuario(params.id);
  const target = await perfil(env, id);
  if (!target) throw new HttpError(404, 'Usuário não encontrado.');
  const body = await readJson(request);
  const campos = {};
  const result = {};

  if (body.name !== undefined) {
    const name = str(body.name, 120);
    if (!name) throw new HttpError(400, 'Informe o nome.');
    campos.nome = name;
  }
  let banir = null;
  if (body.role !== undefined || body.active !== undefined) {
    const role = body.role === undefined ? target.papel : body.role === 'admin' ? 'admin' : 'consultor';
    const active = body.active === undefined ? !!target.ativo : !!body.active;
    if (id === me.id && (role !== 'admin' || !active)) {
      throw new HttpError(400, 'Você não pode remover o seu próprio acesso de administrador.');
    }
    if (target.papel === 'admin' && target.ativo && (role !== 'admin' || !active) && (await activeAdminsExcept(env, id)) === 0) {
      throw new HttpError(400, 'É preciso manter pelo menos um administrador ativo.');
    }
    campos.papel = role;
    campos.ativo = active;
    if (active !== !!target.ativo) banir = !active;
  }
  let novaSenha = null;
  if (body.resetPassword) {
    novaSenha = body.password ? String(body.password) : auth.generateTempPassword();
    const problem = auth.validatePassword(novaSenha);
    if (problem) throw new HttpError(400, problem);
    campos.deve_trocar_senha = true;
    result.temporaryPassword = novaSenha;
  }

  // Desativar bloqueia o login no Supabase (ban); o perfil inativo já corta o acesso na hora
  const mudancasAuth = {};
  if (banir !== null) mudancasAuth.ban_duration = banir ? '876000h' : 'none';
  if (novaSenha) mudancasAuth.password = novaSenha;
  if (Object.keys(mudancasAuth).length) {
    await authApi(env, `/admin/users/${id}`, { method: 'PUT', admin: true, body: mudancasAuth });
  }
  let atualizado = target;
  if (Object.keys(campos).length) {
    atualizado = (await rest(env, `profiles?id=eq.${id}`, { method: 'PATCH', admin: true, body: campos, retornar: true })).dados[0];
  }
  return json(200, { user: publicUser(atualizado), ...result });
}, { auth: 'admin' });

route('DELETE', '/api/admin/users/:id', async ({ env, user: me, params }) => {
  const id = idUsuario(params.id);
  if (id === me.id) throw new HttpError(400, 'Você não pode excluir o seu próprio usuário.');
  const target = await perfil(env, id);
  if (!target) throw new HttpError(404, 'Usuário não encontrado.');
  if (target.papel === 'admin' && target.ativo && (await activeAdminsExcept(env, id)) === 0) {
    throw new HttpError(400, 'É preciso manter pelo menos um administrador ativo.');
  }
  // Perfil, conversas e mensagens saem em cascata; documentos ficam sem "updated_by"
  await authApi(env, `/admin/users/${id}`, { method: 'DELETE', admin: true });
  return json(200, { ok: true });
}, { auth: 'admin' });

// --- Administração: documentos (token do admin; o RLS confere o papel) ---

function readDocumentBody(body) {
  const title = str(body.title, 200);
  const content = str(body.content, 200_000);
  if (!title) throw new HttpError(400, 'Informe o título.');
  if (!content) throw new HttpError(400, 'Informe o conteúdo.');
  const url = str(body.url, 500);
  if (url && !/^https?:\/\//i.test(url)) throw new HttpError(400, 'O link deve começar com http:// ou https://');
  const verifiedAt = str(body.verifiedAt, 10);
  if (verifiedAt && !/^\d{4}-\d{2}-\d{2}$/.test(verifiedAt)) throw new HttpError(400, 'Data de verificação inválida.');
  return {
    title,
    content,
    category: str(body.category, 80) || 'Geral',
    source: str(body.source, 500) || null,
    url: url || null,
    verified_at: verifiedAt || null,
  };
}

route('POST', '/api/admin/documents', async ({ env, request, user, token }) => {
  const d = readDocumentBody(await readJson(request));
  const slug = `admin/${Date.now()}-${d.title.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 60)}`;
  const { dados } = await rest(env, 'documents', {
    method: 'POST',
    token,
    body: { ...d, slug, origin: 'admin', updated_by: user.id },
    retornar: true,
  });
  return json(201, { document: dados[0] });
}, { auth: 'admin' });

route('PUT', '/api/admin/documents/:id', async ({ env, request, user, token, params }) => {
  const id = idNumerico(params.id, 'Documento não encontrado.');
  const d = readDocumentBody(await readJson(request));
  // Ao editar pelo painel, o documento passa a ser "admin" e não é sobrescrito por reimportações
  const { dados } = await rest(env, `documents?id=eq.${id}&deleted=is.false`, {
    method: 'PATCH',
    token,
    body: { ...d, origin: 'admin', updated_at: agora(), updated_by: user.id },
    retornar: true,
  });
  if (!dados?.length) throw new HttpError(404, 'Documento não encontrado.');
  return json(200, { document: dados[0] });
}, { auth: 'admin' });

route('DELETE', '/api/admin/documents/:id', async ({ env, token, params }) => {
  // Exclusão lógica: some da base, mas o registro fica para não ser reimportado do arquivo
  const id = idNumerico(params.id, 'Documento não encontrado.');
  const { dados } = await rest(env, `documents?id=eq.${id}&deleted=is.false&select=id`, {
    method: 'PATCH',
    token,
    body: { deleted: true, updated_at: agora() },
    retornar: true,
  });
  if (!dados?.length) throw new HttpError(404, 'Documento não encontrado.');
  return json(200, { ok: true });
}, { auth: 'admin' });

route('GET', '/api/admin/feedback', async ({ env, token }) => {
  const { dados } = await rest(env, 'rpc/avaliacoes_negativas', { method: 'POST', token, body: { limite: 50 } });
  return json(200, { feedback: dados || [] });
}, { auth: 'admin' });

route('GET', '/api/admin/stats', async ({ env, token }) => {
  const { dados } = await rest(env, 'rpc/estatisticas', { method: 'POST', token, body: {} });
  return json(200, dados);
}, { auth: 'admin' });

// ---------- Entrada do Worker ----------

async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const secure = url.protocol === 'https:';
  let renovada = null;
  try {
    const match = routes
      .map((r) => ({ r, m: r.method === request.method && url.pathname.match(r.re) }))
      .find((x) => x.m);
    if (!match) throw new HttpError(404, 'Rota não encontrada.');
    const { r, m } = match;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));

    let user = null;
    let token = null;
    if (r.auth !== 'none') {
      const sessao = await sessaoDaRequisicao(env, request);
      if (!sessao) {
        return json(401, { error: 'Sessão expirada. Entre novamente.' }, { 'Set-Cookie': limparCookieSessao(secure) });
      }
      ({ user, token, renovada } = sessao);
      // Quem está com senha provisória só pode trocar a senha
      if (r.auth !== 'any' && user.mustChangePassword) throw new HttpError(403, 'Troque a sua senha provisória para continuar.');
      if (r.auth === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Acesso restrito ao administrador.');
    }
    const res = await r.handler({ env, ctx, request, user, token, params, secure });
    // Token renovado nesta requisição: grava o cookie novo (se a rota não gravou outro)
    if (renovada && !res.headers.has('Set-Cookie')) res.headers.append('Set-Cookie', cookieSessao(renovada, env, secure));
    return res;
  } catch (err) {
    // HttpError (código atual) e ErroHttp (módulos novos, docs/contratos.md) são falhas esperadas
    const esperado = err instanceof HttpError || err instanceof ErroHttp;
    if (!esperado) console.error(err instanceof ErroSupabase ? `[supabase ${err.status}] ${err.message}` : err);
    const res = json(esperado ? err.status : 500, { error: esperado ? err.message : 'Erro interno do servidor.' });
    if (renovada) res.headers.append('Set-Cookie', cookieSessao(renovada, env, secure));
    return res;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
