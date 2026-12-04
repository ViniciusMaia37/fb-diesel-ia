// Módulo de autenticação (dono: Vinicius) — contrato em docs/contratos.md
//
// VERSÃO PROVISÓRIA (stub). Será substituída pelo Supabase Auth nas etapas 3a e 3b.
// Enquanto isso, reconhece usuários de teste cadastrados em env.USUARIOS_STUB:
//   env.USUARIOS_STUB = { '<token>': { id, email, nome, papel, deveTrocarSenha } }
// e lê o token do cabeçalho "Authorization: Bearer <token>".
// Não está ligado às rotas do worker.js; serve para testes e para o Felipe trabalhar sem depender do login.
import { ErroHttp } from '../comum/erros.js';

function lerToken(request) {
  const auth = request.headers.get('authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/**
 * Exige um usuário autenticado.
 * @param {Request} request
 * @param {object} env
 * @param {{ permitirSenhaProvisoria?: boolean }} [opcoes]
 * @returns {Promise<{ id, email, nome, papel, deveTrocarSenha, accessToken }>} Usuario (docs/contratos.md)
 */
export async function exigirUsuario(request, env, { permitirSenhaProvisoria = false } = {}) {
  const token = lerToken(request);
  const cadastro = token ? env?.USUARIOS_STUB?.[token] : null;
  if (!cadastro) throw new ErroHttp(401, 'Sessão expirada. Entre novamente.');
  const usuario = {
    id: cadastro.id,
    email: cadastro.email,
    nome: cadastro.nome,
    papel: cadastro.papel === 'admin' ? 'admin' : 'consultor',
    deveTrocarSenha: !!cadastro.deveTrocarSenha,
    accessToken: token,
  };
  if (usuario.deveTrocarSenha && !permitirSenhaProvisoria) {
    throw new ErroHttp(403, 'Troque a sua senha provisória para continuar.');
  }
  return usuario;
}

/** Exige um usuário autenticado com papel de administrador. */
export async function exigirAdmin(request, env) {
  const usuario = await exigirUsuario(request, env);
  if (usuario.papel !== 'admin') throw new ErroHttp(403, 'Acesso restrito ao administrador.');
  return usuario;
}
