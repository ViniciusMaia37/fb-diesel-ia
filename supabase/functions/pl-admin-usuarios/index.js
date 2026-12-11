// Edge Function do Perito Legislação FB: gestão de usuários pelo administrador.
//
// É o ÚNICO lugar que usa a chave secreta do Supabase (SUPABASE_SERVICE_ROLE_KEY, injetada
// pelo próprio Supabase). O Worker e as máquinas da equipe não têm essa chave.
//
// O Auth é compartilhado com outros apps da FB, então:
//   * desativar = ativo false em pl_profiles (nunca ban, que bloquearia a pessoa em todos os apps);
//   * excluir = apaga o perfil e o histórico deste app; o login da pessoa continua existindo;
//   * e-mail que já existe no Auth (pessoa de outro app) só ganha o perfil daqui, sem mexer na senha.
//
// Chamada: POST /functions/v1/pl-admin-usuarios com o token do usuário logado
// (Authorization: Bearer <token>) e corpo { acao, ... }. A função confere se quem chama é admin ativo.
// Publicar: supabase functions deploy pl-admin-usuarios --no-verify-jwt
// (a verificação do token é feita aqui, consultando o próprio Auth).

const URL_BASE = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
const SECRETA = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class Erro extends Error {
  constructor(status, mensagem) {
    super(mensagem);
    this.status = status;
  }
}

const resposta = (status, corpo) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

function cabecalhosSecretos() {
  const h = { apikey: SECRETA, 'Content-Type': 'application/json' };
  if (SECRETA.startsWith('eyJ')) h.Authorization = `Bearer ${SECRETA}`; // service_role antiga (JWT)
  return h;
}

async function chamar(caminho, { method = 'GET', body, headers = cabecalhosSecretos(), prefer } = {}) {
  const res = await fetch(`${URL_BASE}${caminho}`, {
    method,
    headers: { ...headers, ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const texto = await res.text();
  let corpo = null;
  try {
    corpo = texto ? JSON.parse(texto) : null;
  } catch {
    corpo = { message: texto.slice(0, 300) };
  }
  if (!res.ok) {
    const err = new Erro(res.status, corpo?.msg || corpo?.message || corpo?.error_description || `Supabase ${res.status}`);
    err.supabase = true;
    throw err;
  }
  return corpo;
}

const perfis = (filtro, opcoes = {}) => chamar(`/rest/v1/pl_profiles?${filtro}`, opcoes);

async function perfil(id) {
  return (await perfis(`id=eq.${id}&select=*`))?.[0] || null;
}

async function adminsAtivosAlemDe(id) {
  return (await perfis(`papel=eq.admin&ativo=is.true&id=neq.${id}&select=id`)).length;
}

// ---------- Senhas (mesmas regras de src/auth.js) ----------

function validarSenha(senha) {
  if (typeof senha !== 'string' || senha.length < 8) return 'A senha deve ter pelo menos 8 caracteres.';
  if (!/[A-Za-z]/.test(senha) || !/\d/.test(senha)) return 'A senha deve ter letras e números.';
  return null;
}

function aleatorio(max) {
  const limite = Math.floor(0x100000000 / max) * max; // amostragem sem viés
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0] >= limite);
  return buf[0] % max;
}

function senhaProvisoria() {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const digitos = '23456789';
  const todos = letras + digitos;
  const s = [letras[aleatorio(letras.length)], digitos[aleatorio(digitos.length)]];
  while (s.length < 12) s.push(todos[aleatorio(todos.length)]);
  for (let i = s.length - 1; i > 0; i--) {
    const j = aleatorio(i + 1);
    [s[i], s[j]] = [s[j], s[i]];
  }
  return s.join('');
}

const texto = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function idValido(v) {
  if (!UUID_RE.test(String(v))) throw new Erro(404, 'Usuário não encontrado.');
  return String(v);
}

// ---------- Ações ----------

async function listar() {
  return { usuarios: await perfis('select=*&order=nome.asc') };
}

async function idPorEmail(email) {
  // Sem filtro por e-mail na API de administração: a função SQL (só service_role) procura em auth.users
  const r = await chamar('/rest/v1/rpc/pl_id_por_email', { method: 'POST', body: { p_email: email } });
  return r || null;
}

async function criar(corpo) {
  const email = texto(corpo.email, 200).toLowerCase();
  const nome = texto(corpo.nome, 120);
  const papel = corpo.papel === 'admin' ? 'admin' : 'consultor';
  if (!EMAIL_RE.test(email)) throw new Erro(400, 'Informe um e-mail válido.');
  if (!nome) throw new Erro(400, 'Informe o nome.');

  const existente = await idPorEmail(email);
  if (existente) {
    // Pessoa que já usa outro app da FB: só ganha o perfil daqui, com a senha que já tem
    if (await perfil(existente)) throw new Erro(409, 'Já existe um usuário com esse e-mail.');
    const [criado] = await perfis('select=*', {
      method: 'POST',
      prefer: 'return=representation',
      body: { id: existente, email, nome, papel, ativo: true, deve_trocar_senha: false },
    });
    return { usuario: criado, usuarioExistente: true };
  }

  const senha = corpo.senha ? String(corpo.senha) : senhaProvisoria();
  const problema = validarSenha(senha);
  if (problema) throw new Erro(400, problema);
  let novo;
  try {
    novo = await chamar('/auth/v1/admin/users', {
      method: 'POST',
      body: { email, password: senha, email_confirm: true, user_metadata: { nome }, app_metadata: { pl_app: 'perito' } },
    });
  } catch (err) {
    if (err.status === 422 || /already/i.test(err.message)) throw new Erro(409, 'Já existe um usuário com esse e-mail.');
    throw err;
  }
  const id = novo.id || novo.user?.id;
  // O gatilho pode já ter criado o perfil; o upsert garante nome, papel e a troca obrigatória
  const [criado] = await perfis('on_conflict=id&select=*', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=representation',
    body: { id, email, nome, papel, ativo: true, deve_trocar_senha: true },
  });
  return { usuario: criado, senhaProvisoria: senha };
}

async function atualizar(corpo, eu) {
  const id = idValido(corpo.id);
  const alvo = await perfil(id);
  if (!alvo) throw new Erro(404, 'Usuário não encontrado.');
  const campos = {};
  const extra = {};

  if (corpo.nome !== undefined) {
    const nome = texto(corpo.nome, 120);
    if (!nome) throw new Erro(400, 'Informe o nome.');
    campos.nome = nome;
  }
  if (corpo.papel !== undefined || corpo.ativo !== undefined) {
    const papel = corpo.papel === undefined ? alvo.papel : corpo.papel === 'admin' ? 'admin' : 'consultor';
    const ativo = corpo.ativo === undefined ? !!alvo.ativo : !!corpo.ativo;
    if (id === eu && (papel !== 'admin' || !ativo)) {
      throw new Erro(400, 'Você não pode remover o seu próprio acesso de administrador.');
    }
    if (alvo.papel === 'admin' && alvo.ativo && (papel !== 'admin' || !ativo) && (await adminsAtivosAlemDe(id)) === 0) {
      throw new Erro(400, 'É preciso manter pelo menos um administrador ativo.');
    }
    // Desativar só mexe no perfil deste app: o Worker e o RLS cortam o acesso na hora,
    // e a pessoa continua entrando nos outros apps da FB.
    campos.papel = papel;
    campos.ativo = ativo;
  }
  if (corpo.redefinirSenha) {
    const senha = corpo.senha ? String(corpo.senha) : senhaProvisoria();
    const problema = validarSenha(senha);
    if (problema) throw new Erro(400, problema);
    await chamar(`/auth/v1/admin/users/${id}`, { method: 'PUT', body: { password: senha } });
    campos.deve_trocar_senha = true;
    extra.senhaProvisoria = senha;
  }

  let atualizado = alvo;
  if (Object.keys(campos).length) {
    [atualizado] = await perfis(`id=eq.${id}&select=*`, { method: 'PATCH', prefer: 'return=representation', body: campos });
  }
  return { usuario: atualizado, ...extra };
}

async function excluir(corpo, eu) {
  const id = idValido(corpo.id);
  if (id === eu) throw new Erro(400, 'Você não pode excluir o seu próprio usuário.');
  const alvo = await perfil(id);
  if (!alvo) throw new Erro(404, 'Usuário não encontrado.');
  if (alvo.papel === 'admin' && alvo.ativo && (await adminsAtivosAlemDe(id)) === 0) {
    throw new Erro(400, 'É preciso manter pelo menos um administrador ativo.');
  }
  // Conversas, mensagens e avaliações saem em cascata. O login (auth.users) é compartilhado e fica.
  await perfis(`id=eq.${id}`, { method: 'DELETE' });
  return { ok: true };
}

const ACOES = { listar, criar, atualizar, excluir };

Deno.serve(async (req) => {
  try {
    if (req.method !== 'POST') throw new Erro(405, 'Use POST.');
    if (!URL_BASE || !SECRETA) throw new Erro(500, 'Função sem configuração do Supabase.');

    // Quem chama: o Auth valida o token; o perfil deste app diz se é admin ativo
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) throw new Erro(401, 'Faça login para continuar.');
    let quem;
    try {
      quem = await chamar('/auth/v1/user', { headers: { apikey: SECRETA, Authorization: `Bearer ${token}` } });
    } catch {
      throw new Erro(401, 'Sessão inválida. Faça login de novo.');
    }
    const eu = await perfil(idValido(quem?.id));
    if (!eu || !eu.ativo || eu.papel !== 'admin') throw new Erro(403, 'Acesso restrito ao administrador.');

    const corpo = await req.json().catch(() => ({}));
    const acao = Object.hasOwn(ACOES, String(corpo?.acao)) ? ACOES[corpo.acao] : null;
    if (!acao) throw new Erro(400, 'Ação desconhecida.');
    return resposta(200, await acao(corpo, eu.id));
  } catch (err) {
    if (err instanceof Erro && !err.supabase) return resposta(err.status, { erro: err.message });
    console.error(err);
    return resposta(500, { erro: 'Erro interno na gestão de usuários.' });
  }
});
