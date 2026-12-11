// Edge Function do Perito Legislação FB: grava e apaga os trechos indexados da base (dono: Felipe).
//
// A tabela pl_document_chunks só aceita gravação da service role, e a chave secreta do Supabase
// (SUPABASE_SERVICE_ROLE_KEY, injetada pelo próprio Supabase) só existe nas Edge Functions.
// O Worker gera os embeddings com a Workers AI e manda os trechos prontos para cá.
//
// Chamada: POST /functions/v1/pl-ia-trechos com o token do usuário logado
// (Authorization: Bearer <token>) e corpo:
//   { acao: 'substituir', documentoId, trechos: [{ ordem, documento_titulo, secao, categoria,
//     fonte, url, verificado_em, texto, embedding }] }   -> { trechos: <quantidade gravada> }
//   { acao: 'remover', documentoId }                      -> { ok: true }
// A função confere se quem chama é admin ativo deste app (pl_profiles).
// Publicar: supabase functions deploy pl-ia-trechos --no-verify-jwt
// (a verificação do token é feita aqui, consultando o próprio Auth).

const URL_BASE = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
const SECRETA = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRECHOS = 2000; // um documento da base gera dezenas; o limite só barra pedido malformado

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

async function chamar(caminho, { method = 'GET', body, headers = cabecalhosSecretos() } = {}) {
  const res = await fetch(`${URL_BASE}${caminho}`, {
    method,
    headers,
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
    err.codigo = corpo?.code;
    throw err;
  }
  return corpo;
}

function documentoValido(v) {
  const id = Number(v);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Erro(400, 'Documento inválido.');
  return id;
}

// ---------- Ações ----------

async function substituir(corpo) {
  const documentoId = documentoValido(corpo.documentoId);
  const trechos = corpo.trechos;
  if (!Array.isArray(trechos) || !trechos.length) throw new Erro(400, 'Envie os trechos do documento.');
  if (trechos.length > MAX_TRECHOS) throw new Erro(400, `No máximo ${MAX_TRECHOS} trechos por documento.`);
  try {
    // pl_substituir_trechos apaga os trechos antigos e grava os novos numa única transação
    const total = await chamar('/rest/v1/rpc/pl_substituir_trechos', {
      method: 'POST',
      body: { p_documento_id: documentoId, p_trechos: trechos },
    });
    return { trechos: total };
  } catch (err) {
    if (err.codigo === '23503') throw new Erro(404, 'Documento não encontrado.'); // chave estrangeira
    if (err.codigo === '22000' || err.codigo === '22P02') throw new Erro(400, 'Trechos em formato inválido.');
    throw err;
  }
}

async function remover(corpo) {
  const documentoId = documentoValido(corpo.documentoId);
  await chamar(`/rest/v1/pl_document_chunks?documento_id=eq.${documentoId}`, { method: 'DELETE' });
  return { ok: true };
}

const ACOES = { substituir, remover };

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
    if (!UUID_RE.test(String(quem?.id))) throw new Erro(401, 'Sessão inválida. Faça login de novo.');
    const eu = (await chamar(`/rest/v1/pl_profiles?id=eq.${quem.id}&select=papel,ativo`))?.[0];
    if (!eu || !eu.ativo || eu.papel !== 'admin') throw new Erro(403, 'Acesso restrito ao administrador.');

    const corpo = await req.json().catch(() => ({}));
    const acao = Object.hasOwn(ACOES, String(corpo?.acao)) ? ACOES[corpo.acao] : null;
    if (!acao) throw new Erro(400, 'Ação desconhecida.');
    return resposta(200, await acao(corpo));
  } catch (err) {
    if (err instanceof Erro && !err.supabase) return resposta(err.status, { erro: err.message });
    console.error(err);
    return resposta(500, { erro: 'Erro interno ao gravar os trechos.' });
  }
});
