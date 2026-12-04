// Conjunto de avaliação da busca (etapa 4c): 15 perguntas reais com o documento esperado.
// Meta: o documento esperado entre os 3 primeiros em pelo menos 13 das 15.
//
//   node scripts/avaliar-busca.js           busca em memória (BM25), sem rede
//   node scripts/avaliar-busca.js --banco   busca híbrida no Supabase de desenvolvimento
//                                           (usa .dev.vars e a Workers AI da sua conta; rode
//                                           antes a reindexação da base no mesmo banco)
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMarkdown } from '../src/knowledge.js';
import { indexarDocumento, buscarTrechos } from '../src/ia/index.js';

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
export async function avaliar(env, perguntas, slugDoDocumento) {
  const resultados = [];
  for (const p of perguntas) {
    const trechos = await buscarTrechos(env, p.pergunta, { limite: 3 });
    const encontrados = trechos.map((t) => slugDoDocumento(t.documentoId));
    resultados.push({ ...p, encontrados, acertou: encontrados.includes(p.esperado) });
  }
  return { acertos: resultados.filter((r) => r.acertou).length, total: perguntas.length, resultados };
}

async function principal() {
  const docs = documentosDaBase();
  const porId = new Map(docs.map((d) => [d.id, d.slug]));
  let env = {};
  let encerrar = async () => {};

  if (process.argv.includes('--banco')) {
    // .dev.vars (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) e a Workers AI remota da sua conta
    const { getPlatformProxy } = await import('wrangler');
    const proxy = await getPlatformProxy();
    env = proxy.env;
    encerrar = () => proxy.dispose();
    console.log('Modo banco: busca híbrida no Supabase configurado em .dev.vars.');
    console.log('Os ids do banco precisam corresponder à ordem alfabética dos arquivos (ou ajuste porId).\n');
  } else {
    for (const d of docs) await indexarDocumento(env, d);
    console.log('Modo memória: busca BM25 (sem rede).\n');
  }

  const r = await avaliar(env, perguntasDeAvaliacao(), (id) => porId.get(Number(id)) ?? String(id));
  for (const x of r.resultados) {
    console.log(`${x.acertou ? 'OK  ' : 'ERRO'} ${x.pergunta}`);
    if (!x.acertou) console.log(`     esperado: ${x.esperado}\n     veio:     ${x.encontrados.join(', ') || '(nada)'}`);
  }
  console.log(`\nAcertos: ${r.acertos}/${r.total} (meta: ${META}/${r.total}) ${r.acertos >= META ? '✔' : '✘'}`);
  await encerrar();
  process.exitCode = r.acertos >= META ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
