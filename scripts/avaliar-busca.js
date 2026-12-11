// Conjunto de avaliação da busca (etapa 4c): 15 perguntas reais com o documento esperado.
// Meta: o documento esperado entre os 3 primeiros em pelo menos 13 das 15.
//
//   node scripts/avaliar-busca.js           busca em memória (BM25), sem rede
//   node scripts/avaliar-busca.js --banco   busca híbrida no Supabase de desenvolvimento
//                                           (usa .dev.vars e a Workers AI da sua conta; rode
//                                           antes a reindexação da base no mesmo banco). Entra com
//                                           o usuário de teste E2E_ADMIN_EMAIL / E2E_ADMIN_SENHA;
//                                           não usa a chave secreta.
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMarkdown } from '../src/knowledge.js';
import { indexarDocumento, buscarTrechos } from '../src/ia/index.js';
import { bancoConfigurado, listarIdsDosDocumentos } from '../src/ia/armazenamento.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const META = 13;

/** Documentos de knowledge/legislacao no formato do contrato, com slug "legislacao/arquivo". */
export function documentosDaBase() {
  const dir = path.join(RAIZ, 'knowledge', 'legislacao');
  return readdirSync(dir)
    .filter((a) => a.endsWith('.md'))
    .sort()
    .map((arquivo, i) => {
      const { meta, body } = parseMarkdown(readFileSync(path.join(dir, arquivo), 'utf8'));
      return {
        id: i + 1,
        slug: `legislacao/${arquivo.replace(/\.md$/, '')}`,
        titulo: meta.titulo,
        categoria: meta.categoria,
        fonte: meta.fonte,
        url: meta.url,
        verificadoEm: meta.verificado_em,
        conteudo: body,
      };
    });
}

export function perguntasDeAvaliacao() {
  return JSON.parse(readFileSync(path.join(RAIZ, 'test', 'avaliacao', 'perguntas.json'), 'utf8'));
}

/**
 * Roda as perguntas e confere se o documento esperado está entre os 3 primeiros trechos.
 * @param {(documentoId) => string} slugDoDocumento converte o id devolvido pela busca no slug
 */
export async function avaliar(env, perguntas, slugDoDocumento, { token } = {}) {
  const resultados = [];
  for (const p of perguntas) {
    const trechos = await buscarTrechos(env, p.pergunta, { limite: 3, token });
    const encontrados = trechos.map((t) => slugDoDocumento(t.documentoId));
    resultados.push({ ...p, encontrados, acertou: encontrados.includes(p.esperado) });
  }
  return { acertos: resultados.filter((r) => r.acertou).length, total: perguntas.length, resultados };
}

export async function avaliarEmMemoria(perguntas) {
  const docs = documentosDaBase();
  const porId = new Map(docs.map((d) => [String(d.id), d.slug]));
  const env = {};
  for (const doc of docs) await indexarDocumento(env, doc);
  return avaliar(env, perguntas, (id) => porId.get(String(id)) ?? String(id));
}

/** Entra no Supabase Auth com e-mail e senha e devolve o token de acesso. */
export async function entrar(env, email, senha) {
  const res = await fetch(`${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: env.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: senha }),
  });
  const corpo = await res.json().catch(() => ({}));
  if (!res.ok || !corpo.access_token) {
    throw new Error(`Falha ao entrar com ${email}: ${corpo.msg || corpo.error_description || res.status}`);
  }
  return corpo.access_token;
}

export async function avaliarNoBanco(env, perguntas, { token } = {}) {
  if (!bancoConfigurado(env) || typeof env.AI?.run !== 'function' || !token) {
    throw new Error('Para usar --banco, configure SUPABASE_URL, SUPABASE_ANON_KEY, o binding AI e um usuário de teste.');
  }
  const slugs = [...new Set(perguntas.map((p) => p.esperado))];
  const porId = await listarIdsDosDocumentos(env, token, slugs);
  return avaliar(env, perguntas, (id) => porId.get(String(id)) ?? String(id), { token });
}

async function principal() {
  const perguntas = perguntasDeAvaliacao();
  let r;

  if (process.argv.includes('--banco')) {
    // .dev.vars (SUPABASE_URL, SUPABASE_ANON_KEY, E2E_ADMIN_EMAIL, E2E_ADMIN_SENHA) e a Workers AI remota
    const { getPlatformProxy } = await import('wrangler');
    const proxy = await getPlatformProxy();
    try {
      console.log('Modo banco: busca no Supabase configurado em .dev.vars.\n');
      const { E2E_ADMIN_EMAIL: email, E2E_ADMIN_SENHA: senha } = proxy.env;
      if (!email || !senha) throw new Error('Preencha E2E_ADMIN_EMAIL e E2E_ADMIN_SENHA em .dev.vars.');
      const token = await entrar(proxy.env, email, senha);
      r = await avaliarNoBanco(proxy.env, perguntas, { token });
    } finally {
      await proxy.dispose();
    }
  } else {
    console.log('Modo memória: busca BM25 (sem rede).\n');
    r = await avaliarEmMemoria(perguntas);
  }

  for (const x of r.resultados) {
    console.log(`${x.acertou ? 'OK  ' : 'ERRO'} ${x.pergunta}`);
    if (!x.acertou) console.log(`     esperado: ${x.esperado}\n     veio:     ${x.encontrados.join(', ') || '(nada)'}`);
  }
  console.log(`\nAcertos: ${r.acertos}/${r.total} (meta: ${META}/${r.total}) ${r.acertos >= META ? '✔' : '✘'}`);
  process.exitCode = r.acertos >= META ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  principal().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
