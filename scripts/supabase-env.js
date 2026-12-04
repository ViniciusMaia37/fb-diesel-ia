// Lê as variáveis do Supabase do arquivo .dev.vars (fora do Git) ou do ambiente.
// Nunca imprime a chave secreta.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** Variáveis do Supabase (ambiente tem prioridade sobre o .dev.vars). */
export function envSupabase({ exigirSecreta = true } = {}) {
  const dev = lerDevVars();
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL || dev.SUPABASE_URL || 'https://qqxdmgdttsymxuobwqgf.supabase.co',
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY || dev.SUPABASE_ANON_KEY || 'sb_publishable_87ZwxHJyJKmGMZVhUJfZAg_AfTdifXe',
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || dev.SUPABASE_SERVICE_ROLE_KEY || '',
  };
  if (exigirSecreta && !env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error('Falta a chave secreta do Supabase. Cole-a em .dev.vars (SUPABASE_SERVICE_ROLE_KEY=...).');
    console.error('Painel do Supabase -> Project Settings -> API Keys -> Secret keys.');
    process.exit(1);
  }
  return env;
}
