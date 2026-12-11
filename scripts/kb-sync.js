// Envia os arquivos de knowledge/ para a tabela "pl_documents" do Supabase.
// Entra com a conta de um administrador do app (o RLS só deixa admin gravar documentos).
// Uso: npm run kb:sync             -> adiciona documentos novos e atualiza os que mudaram no arquivo
// Documentos editados ou excluídos pelo painel admin nunca são sobrescritos.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parseMarkdown } from '../src/knowledge.js';
import { rest } from '../src/supabase.js';
import { ROOT, envSupabase, tokenDeAdmin } from './supabase-env.js';

const KNOWLEDGE_DIR = path.join(ROOT, 'knowledge');
const env = envSupabase();
const token = await tokenDeAdmin(env);

function listMarkdown(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listMarkdown(full);
    return name.toLowerCase().endsWith('.md') ? [full] : [];
  });
}

const existentes = new Map(
  ((await rest(env, 'pl_documents?select=slug,origin,deleted,title,category,source,url,verified_at,content', { token })).dados || []).map(
    (d) => [d.slug, d]
  )
);

let novos = 0, atualizados = 0, iguais = 0, protegidos = 0;
for (const file of listMarkdown(KNOWLEDGE_DIR).sort()) {
  const slug = path.relative(KNOWLEDGE_DIR, file).split(path.sep).join('/').replace(/\.md$/i, '');
  const { meta, body } = parseMarkdown(readFileSync(file, 'utf8'));
  const doc = {
    title: meta.titulo || slug,
    category: meta.categoria || 'Geral',
    source: meta.fonte || null,
    url: meta.url || null,
    verified_at: meta.verificado_em || null,
    content: body,
  };
  const atual = existentes.get(slug);
  if (!atual) {
    await rest(env, 'pl_documents', { method: 'POST', token, body: { ...doc, slug, origin: 'arquivo' } });
    novos++;
  } else if (atual.origin !== 'arquivo' || atual.deleted) {
    protegidos++;
  } else if (Object.keys(doc).some((k) => (atual[k] ?? null) !== (doc[k] ?? null))) {
    await rest(env, `pl_documents?slug=eq.${encodeURIComponent(slug)}&origin=eq.arquivo`, {
      method: 'PATCH',
      token,
      body: { ...doc, updated_at: new Date().toISOString() },
    });
    atualizados++;
  } else {
    iguais++;
  }
}
console.log(`Base sincronizada: ${novos} novo(s), ${atualizados} atualizado(s), ${iguais} sem mudança, ${protegidos} protegido(s) pelo painel.`);
