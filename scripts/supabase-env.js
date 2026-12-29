// Lê as variáveis do Supabase do arquivo .dev.vars (fora do Git) ou do ambiente
// e faz login como administrador do app, para os scripts usarem o token dele (RLS).
// Nenhum script usa a chave secreta: ela só existe na Edge Function pl-admin-usuarios, no Supabase.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { authApi } from '../src/supabase.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function lerDevVars() {
  const arquivo = path.join(ROOT, '.dev.vars');
  const vars = {};
  if (existsSync(arquivo)) {
    for (const linha of readFileSync(arquivo, 'utf8').split(/\r?\n/)) {
      const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return vars;
}

/** Variáveis do Supabase (ambiente tem prioridade sobre o .dev.vars). Só valores públicos. */
export function envSupabase() {
  const dev = lerDevVars();
  return {
    SUPABASE_URL: process.env.SUPABASE_URL || dev.SUPABASE_URL || 'https://qqxdmgdttsymxuobwqgf.supabase.co',
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY || dev.SUPABASE_ANON_KEY || 'sb_publishable_87ZwxHJyJKmGMZVhUJfZAg_AfTdifXe',
  };
}

/**
 * Faz login como administrador do app e devolve o token.
 * E-mail e senha vêm de ADMIN_EMAIL / ADMIN_SENHA (ambiente) ou são perguntados no terminal.
 */
export async function tokenDeAdmin(env) {
  let email = process.env.ADMIN_EMAIL || '';
  let senha = process.env.ADMIN_SENHA || '';
  if (!email || !senha) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    if (!email) email = (await rl.question('E-mail do administrador: ')).trim();
    if (!senha) senha = await rl.question('Senha: ');
    rl.close();
  }
  const t = await authApi(env, '/token?grant_type=password', { method: 'POST', body: { email, password: senha } });
  return t.access_token;
}
