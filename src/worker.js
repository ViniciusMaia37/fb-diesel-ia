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
  const { dados, total } = await rest(env, 'pl_documents?deleted=is.false&select=updated_at&order=updated_at.desc&limit=1', {
    token,
    contar: true,
  });
  const version = `${total}|${dados?.[0]?.updated_at || ''}`;
  if (kbCache.version !== version || !kbCache.index) {
    const { dados: docs } = await rest(
      env,
      'pl_documents?deleted=is.false&select=id,title,category,source,url,verified_at,content',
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
    perfil = (await rest(env, `pl_profiles?id=eq.${sub}&select=*`, { token })).dados?.[0];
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

  const perfil = (await rest(env, `pl_profiles?id=eq.${t.user.id}&select=*`, { token: t.access_token })).dados?.[0];
  if (!perfil || !perfil.ativo) {
    await authApi(env, '/logout', { method: 'POST', token: t.access_token }).catch(() => {});
    throw new HttpError(403, 'Usuário desativado. Fale com o administrador.');
  }
  await rest(env, 'rpc/pl_registrar_acesso', { method: 'POST', token: t.access_token, body: {} }).catch(() => {});
  const sessao = { a: t.access_token, r: t.refresh_token, s: Date.now() };
  return json(200, { user: publicUser({ ...perfil, ultimo_acesso_em: agora() }) }, { 'Set-Cookie': cookieSessao(sessao, env, secure) });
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

// Troca de senha do primeiro acesso: só a senha nova. A pessoa acabou de entrar com a senha
// provisória, então a sessão já comprova quem é. Fica restrita a quem ainda deve trocar a senha:
// como o Auth é compartilhado, uma sessão roubada não pode trocar a senha da FB inteira sem a atual.
route('POST', '/api/auth/change-password', async ({ env, request, user, token }) => {
  if (!user.mustChangePassword) throw new HttpError(403, 'A troca de senha aqui é só para o primeiro acesso.');
  const body = await readJson(request);
  const newPassword = String(body.newPassword || '');
  const problem = auth.validatePassword(newPassword);
  if (problem) throw new HttpError(400, problem);

  // A troca é feita com o token do próprio usuário (sem chave secreta). O Auth é compartilhado:
  // a senha nova vale também nos outros apps da FB.
  try {
    await authApi(env, '/user', { method: 'PUT', token, body: { password: newPassword } });
  } catch (err) {
    if (err instanceof ErroSupabase && err.corpo?.error_code === 'same_password') {
      throw new HttpError(400, 'A nova senha deve ser diferente da atual.');
    }
    if (err instanceof ErroSupabase && err.status === 422) {
      throw new HttpError(400, 'A senha não atende às regras de segurança do login. Tente outra.');
    }
    throw err;
  }
  await rest(env, 'rpc/pl_senha_trocada', { method: 'POST', token, body: {} });
  // Encerra as outras sessões e mantém esta
  await authApi(env, '/logout?scope=others', { method: 'POST', token }).catch(() => {});
  return json(200, { ok: true });
}, { auth: 'any' });

// --- Conversas (sempre com o token do usuário: o RLS garante que são dele) ---

async function ownConversation(env, token, id) {
  const convId = idNumerico(id, 'Conversa não encontrada.');
  const conv = (await rest(env, `pl_conversations?id=eq.${convId}&select=*`, { token })).dados?.[0];
  if (!conv) throw new HttpError(404, 'Conversa não encontrada.');
  return conv;
}

route('GET', '/api/conversations', async ({ env, token }) => {
  const { dados } = await rest(
    env,
    'pl_conversations?select=id,title,created_at,updated_at&order=updated_at.desc,id.desc&limit=500',
    { token }
  );
  return json(200, { conversations: dados || [] });
});

route('POST', '/api/conversations', async ({ env, request, token }) => {
  const body = await readJson(request);
  const title = str(body.title, 120) || 'Nova conversa';
  const { dados } = await rest(env, 'pl_conversations', { method: 'POST', token, body: { title }, retornar: true });
  return json(201, { conversation: dados[0] });
});

route('GET', '/api/conversations/:id', async ({ env, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  const { dados } = await rest(
    env,
    `pl_messages?conversation_id=eq.${conv.id}&select=id,role,content,sources,created_at,feedback:pl_feedback(voto,comentario)&order=id.asc`,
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
    await rest(env, 'pl_feedback?on_conflict=message_id,user_id', {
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
  await rest(env, `pl_feedback?message_id=eq.${id}`, { method: 'DELETE', token });
  return json(200, { ok: true });
});

route('PATCH', '/api/conversations/:id', async ({ env, request, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  const title = str((await readJson(request)).title, 120);
  if (!title) throw new HttpError(400, 'Informe um título.');
  await rest(env, `pl_conversations?id=eq.${conv.id}`, { method: 'PATCH', token, body: { title } });
  return json(200, { ok: true });
});

route('DELETE', '/api/conversations/:id', async ({ env, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  await rest(env, `pl_conversations?id=eq.${conv.id}`, { method: 'DELETE', token }); // mensagens saem em cascata
  return json(200, { ok: true });
});

// Envia uma pergunta e devolve a resposta em streaming (Server-Sent Events)
route('POST', '/api/conversations/:id/messages', async ({ env, ctx, request, token, params }) => {
  const conv = await ownConversation(env, token, params.id);
  const content = str((await readJson(request)).content, 8000);
  if (!content) throw new HttpError(400, 'Escreva uma pergunta.');

  const previous =
    (await rest(env, `pl_messages?conversation_id=eq.${conv.id}&select=role,content&order=id.asc`, { token })).dados || [];

  await rest(env, 'pl_messages', { method: 'POST', token, body: { conversation_id: conv.id, role: 'user', content } });
  if (!previous.length && conv.title === 'Nova conversa') {
    const title = content.length > 60 ? content.slice(0, 57).trimEnd() + '…' : content;
    await rest(env, `pl_conversations?id=eq.${conv.id}`, { method: 'PATCH', token, body: { title } });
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
      const { dados: salva } = await rest(env, 'pl_messages', {
        method: 'POST',
        token,
        body: { conversation_id: conv.id, role: 'assistant', content: answer, sources: citadas },
        retornar: true,
      });
      const { dados: atualizada } = await rest(env, `pl_conversations?id=eq.${conv.id}&select=id,title,updated_at`, {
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
    'pl_documents?deleted=is.false&select=id,slug,title,category,source,url,verified_at,origin,updated_at&order=category.asc,title.asc',
    { token }
  );
  return json(200, { documents: dados || [] });
});

route('GET', '/api/documents/:id', async ({ env, token, params }) => {
  const id = idNumerico(params.id, 'Documento não encontrado.');
  const document = (await rest(env, `pl_documents?id=eq.${id}&deleted=is.false&select=*`, { token })).dados?.[0];
  if (!document) throw new HttpError(404, 'Documento não encontrado.');
  return json(200, { document });
});

// --- Administração: usuários (Edge Function pl-admin-usuarios; a chave secreta fica só no Supabase) ---

/** Chama a Edge Function com o token do admin logado. Ela confere o papel e faz o resto. */
async function gestaoUsuarios(env, token, corpo) {
  const url = `${env.SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/pl-admin-usuarios`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  const dados = await res.json().catch(() => ({}));
  if (!res.ok) {
    const status = [400, 401, 403, 404, 409].includes(res.status) ? res.status : 502;
    throw new HttpError(status, dados.erro || 'Não foi possível concluir a gestão de usuários.');
  }
  return dados;
}

route('GET', '/api/admin/users', async ({ env, token }) => {
  const { usuarios } = await gestaoUsuarios(env, token, { acao: 'listar' });
  return json(200, { users: (usuarios || []).map(publicUser) });
}, { auth: 'admin' });

route('POST', '/api/admin/users', async ({ env, token, request }) => {
  const body = await readJson(request);
  const r = await gestaoUsuarios(env, token, {
    acao: 'criar',
    email: str(body.email ?? body.username, 200).toLowerCase(),
    nome: str(body.name, 120),
    papel: body.role === 'admin' ? 'admin' : 'consultor',
    senha: body.password ? String(body.password) : undefined,
  });
  // A senha provisória volta uma única vez, para o administrador repassar ao consultor.
  // Quem já usa outro app da FB (Auth compartilhado) entra com a senha que já tem.
  return json(201, {
    user: publicUser(r.usuario),
    temporaryPassword: r.senhaProvisoria || null,
    existingAccount: !!r.usuarioExistente,
  });
}, { auth: 'admin' });

route('PATCH', '/api/admin/users/:id', async ({ env, token, request, params }) => {
  const id = idUsuario(params.id);
  const body = await readJson(request);
  const r = await gestaoUsuarios(env, token, {
    acao: 'atualizar',
    id,
    nome: body.name,
    papel: body.role,
    ativo: body.active,
    redefinirSenha: !!body.resetPassword,
    senha: body.password ? String(body.password) : undefined,
  });
  return json(200, { user: publicUser(r.usuario), ...(r.senhaProvisoria ? { temporaryPassword: r.senhaProvisoria } : {}) });
}, { auth: 'admin' });

route('DELETE', '/api/admin/users/:id', async ({ env, token, params }) => {
  await gestaoUsuarios(env, token, { acao: 'excluir', id: idUsuario(params.id) });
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
  const { dados } = await rest(env, 'pl_documents', {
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
  const { dados } = await rest(env, `pl_documents?id=eq.${id}&deleted=is.false`, {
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
  const { dados } = await rest(env, `pl_documents?id=eq.${id}&deleted=is.false&select=id`, {
    method: 'PATCH',
    token,
    body: { deleted: true, updated_at: agora() },
    retornar: true,
  });
  if (!dados?.length) throw new HttpError(404, 'Documento não encontrado.');
  return json(200, { ok: true });
}, { auth: 'admin' });

route('GET', '/api/admin/feedback', async ({ env, token }) => {
  const { dados } = await rest(env, 'rpc/pl_avaliacoes_negativas', { method: 'POST', token, body: { limite: 50 } });
  return json(200, { feedback: dados || [] });
}, { auth: 'admin' });

route('GET', '/api/admin/stats', async ({ env, token }) => {
  const { dados } = await rest(env, 'rpc/pl_estatisticas', { method: 'POST', token, body: {} });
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
