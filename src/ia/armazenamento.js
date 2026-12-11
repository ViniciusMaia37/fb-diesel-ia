// Acesso ao banco da IA no Supabase (dono: Felipe)
// O Worker NÃO tem a chave secreta (o projeto Supabase é compartilhado com outros apps da FB):
// - leitura (busca e ids dos documentos): chave publicável + token do usuário logado; o RLS protege;
// - gravação e remoção dos trechos: Edge Function pl-ia-trechos, que confere se quem chama é admin
//   e é a única com a chave secreta.
// Tabela e funções em supabase/migrations/20261204120000_ia_trechos_e_busca.sql (etapa 4a).
import { ErroHttp } from '../comum/erros.js';

/** O banco da IA está configurado neste ambiente? */
export function bancoConfigurado(env) {
  return Boolean(env?.SUPABASE_URL && env?.SUPABASE_ANON_KEY);
}

function base(env) {
  return env.SUPABASE_URL.replace(/\/+$/, '');
}

function cabecalhos(env, token) {
  if (!token) throw new ErroHttp(401, 'Faça login para continuar.');
  return { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

function falhou(acao, mensagem, status) {
  const err = new Error(`Falha ao ${acao}: ${mensagem}`);
  if (status) err.status = status;
  return err;
}

async function chamar(acao, url, init) {
  const res = await fetch(url, init);
  const texto = await res.text();
  let corpo = null;
  try {
    corpo = texto ? JSON.parse(texto) : null;
  } catch {
    corpo = { message: texto.slice(0, 300) };
  }
  if (!res.ok) {
    const mensagem = corpo?.erro || corpo?.message || corpo?.msg || `Supabase ${res.status}`;
    // Sessão e permissão viram o mesmo status para o Worker repassar ao usuário
    if ([401, 403].includes(res.status)) throw new ErroHttp(res.status, mensagem);
    throw falhou(acao, mensagem, res.status);
  }
  return corpo;
}

/** Chama a Edge Function pl-ia-trechos com o token do admin logado. */
function trechosNaFuncao(env, token, acao, corpo) {
  return chamar(acao === 'substituir' ? 'gravar os trechos' : 'apagar os trechos', `${base(env)}/functions/v1/pl-ia-trechos`, {
    method: 'POST',
    headers: cabecalhos(env, token),
    body: JSON.stringify({ acao, ...corpo }),
  });
}

/**
 * Troca todos os trechos do documento numa única transação (pela Edge Function).
 * @param {Array<{ordem, documento_titulo, secao, categoria, fonte, url, verificado_em, texto, embedding}>} linhas
 * @returns {Promise<number>} quantidade gravada
 */
export async function substituirTrechos(env, token, documentoId, linhas) {
  const r = await trechosNaFuncao(env, token, 'substituir', { documentoId, trechos: linhas });
  return r?.trechos;
}

/** Apaga os trechos do documento (pela Edge Function). Não falha se ele não tiver trechos. */
export async function removerTrechos(env, token, documentoId) {
  await trechosNaFuncao(env, token, 'remover', { documentoId });
}

/** Busca híbrida (função SQL pl_buscar_trechos) com o token do usuário. Devolve as linhas ordenadas por relevância. */
export async function buscarNoBanco(env, token, embedding, texto, limite) {
  const dados = await chamar('buscar os trechos', `${base(env)}/rest/v1/rpc/pl_buscar_trechos`, {
    method: 'POST',
    headers: cabecalhos(env, token),
    body: JSON.stringify({ p_embedding: embedding, p_texto: texto, p_limite: limite }),
  });
  return dados || [];
}

/** Devolve os ids reais dos documentos esperados na avaliação. */
export async function listarIdsDosDocumentos(env, token, slugs) {
  const lista = slugs.map((s) => `"${String(s).replace(/["\\]/g, '\\$&')}"`).join(',');
  const filtro = `select=id,slug&slug=in.(${encodeURIComponent(lista)})`;
  const dados = await chamar('ler os ids dos documentos', `${base(env)}/rest/v1/pl_documents?${filtro}`, {
    headers: cabecalhos(env, token),
  });
  return new Map((dados || []).map(({ id, slug }) => [String(id), slug]));
}
