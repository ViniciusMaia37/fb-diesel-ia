// Cliente mínimo do Supabase (Auth + REST) com fetch, sem dependências.
// - Chamadas do usuário: chave publicável + token do próprio usuário (o RLS do banco protege os dados).
// - Chamadas de administração: chave secreta (service role), que só existe no Worker.

import { ErroHttp } from './comum/erros.js';

function base(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw new ErroHttp(500, 'Supabase não configurado (SUPABASE_URL e SUPABASE_ANON_KEY).');
  }
  return env.SUPABASE_URL.replace(/\/+$/, '');
}

function headers(env, { token, admin } = {}) {
  if (admin) {
    if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new ErroHttp(500, 'Chave secreta do Supabase não configurada.');
    // Funciona com a chave nova (sb_secret_...) e com a service_role antiga.
    const h = { apikey: env.SUPABASE_SERVICE_ROLE_KEY };
    if (env.SUPABASE_SERVICE_ROLE_KEY.startsWith('eyJ')) h.Authorization = `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`;
    return h;
  }
  const h = { apikey: env.SUPABASE_ANON_KEY };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

/** Erro devolvido pelo Supabase, com o status e a mensagem originais (para o Worker traduzir). */
export class ErroSupabase extends Error {
  constructor(status, corpo) {
    super(corpo?.msg || corpo?.message || corpo?.error_description || corpo?.error || `Supabase ${status}`);
    this.status = status;
    this.corpo = corpo;
  }
}

async function chamar(url, init) {
  const res = await fetch(url, init);
  const texto = await res.text();
  let corpo = null;
  if (texto) {
    try {
      corpo = JSON.parse(texto);
    } catch {
      corpo = { message: texto.slice(0, 300) };
    }
  }
  if (!res.ok) throw new ErroSupabase(res.status, corpo);
  return { corpo, res };
}

/** Supabase Auth (GoTrue): /auth/v1/... */
export async function authApi(env, caminho, { method = 'GET', body, token, admin } = {}) {
  const { corpo } = await chamar(`${base(env)}/auth/v1${caminho}`, {
    method,
    headers: { ...headers(env, { token, admin }), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return corpo;
}

/**
 * PostgREST: /rest/v1/<tabela>?filtros
 * Devolve { dados, total } (total só quando contar = true).
 */
export async function rest(env, caminho, { method = 'GET', body, token, admin, retornar = false, contar = false, upsert = false } = {}) {
  const prefer = [];
  if (upsert) prefer.push('resolution=merge-duplicates'); // POST vira "insere ou atualiza"
  if (retornar) prefer.push('return=representation');
  if (contar) prefer.push('count=exact');
  const { corpo, res } = await chamar(`${base(env)}/rest/v1/${caminho}`, {
    method,
    headers: {
      ...headers(env, { token, admin }),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer.length ? { Prefer: prefer.join(',') } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let total = null;
  if (contar) {
    const faixa = res.headers.get('content-range') || '';
    const n = Number(faixa.split('/')[1]);
    total = Number.isFinite(n) ? n : null;
  }
  return { dados: corpo, total };
}

/** Lê o payload de um JWT sem validar a assinatura (quem valida é o próprio Supabase em cada consulta). */
export function lerJwt(token) {
  try {
    const parte = String(token).split('.')[1];
    const b64 = parte.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (parte.length % 4)) % 4);
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
}
