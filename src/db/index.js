// Módulo de dados (dono: Vinicius) — contrato em docs/contratos.md
//
// VERSÃO PROVISÓRIA (stub), em memória. Será substituída pelo Supabase nas etapas 2a e 2b.
// Imita as regras da RLS: cada usuário só enxerga as próprias conversas,
// e só o admin altera documentos. Os dados ficam presos ao objeto `env` (somem ao reiniciar).
import { ErroHttp } from '../comum/erros.js';

const bancos = new WeakMap();

function banco(env) {
  let b = bancos.get(env);
  if (!b) {
    b = { seq: 1, conversas: new Map(), mensagens: [], documentos: new Map() };
    bancos.set(env, b);
  }
  return b;
}

const agora = () => new Date().toISOString();
const copia = (o) => (o ? structuredClone(o) : o);

function resumo(doc) {
  const { conteudo, ...r } = doc;
  return r;
}

/**
 * Cria os repositórios para o usuário (todas as consultas respeitam o dono dos dados).
 * @param {object} env
 * @param {{ id: string, papel: 'admin'|'consultor' }} usuario
 */
export function criarRepositorios(env, usuario) {
  if (!usuario?.id) throw new ErroHttp(401, 'Sessão expirada. Entre novamente.');
  const b = banco(env);

  const daConversa = (id) => {
    const c = b.conversas.get(Number(id));
    return c && c.donoId === usuario.id ? c : null;
  };
  const exigirConversa = (id) => {
    const c = daConversa(id);
    if (!c) throw new ErroHttp(404, 'Conversa não encontrada.');
    return c;
  };
  const exigirAdmin = () => {
    if (usuario.papel !== 'admin') throw new ErroHttp(403, 'Acesso restrito ao administrador.');
  };
  const publica = ({ donoId, ...c }) => copia(c);

  const conversas = {
    async listar() {
      return [...b.conversas.values()]
        .filter((c) => c.donoId === usuario.id)
        .sort((x, y) => (x.atualizadaEm < y.atualizadaEm ? 1 : x.atualizadaEm > y.atualizadaEm ? -1 : y.id - x.id))
        .map(publica);
    },
    async criar({ titulo } = {}) {
      const t = agora();
      const c = { id: b.seq++, donoId: usuario.id, titulo: (titulo || '').trim() || 'Nova conversa', criadaEm: t, atualizadaEm: t };
      b.conversas.set(c.id, c);
      return publica(c);
    },
    async obter(id) {
      const c = daConversa(id);
      return c ? publica(c) : null;
    },
    async renomear(id, titulo) {
      const c = exigirConversa(id);
      if (!String(titulo || '').trim()) throw new ErroHttp(400, 'Informe um título.');
      c.titulo = String(titulo).trim();
      return publica(c);
    },
    async tocar(id) {
      exigirConversa(id).atualizadaEm = agora();
    },
    async excluir(id) {
      const c = exigirConversa(id);
      b.conversas.delete(c.id);
      b.mensagens = b.mensagens.filter((m) => m.conversaId !== c.id);
    },
  };

  const mensagens = {
    async listar(conversaId) {
      const c = exigirConversa(conversaId);
      return b.mensagens.filter((m) => m.conversaId === c.id).map(copia);
    },
    async inserir({ conversaId, papel, conteudo, fontes = [] }) {
      const c = exigirConversa(conversaId);
      if (papel !== 'user' && papel !== 'assistant') throw new ErroHttp(400, 'Papel de mensagem inválido.');
      if (!String(conteudo || '').trim()) throw new ErroHttp(400, 'Mensagem vazia.');
      const m = { id: b.seq++, conversaId: c.id, papel, conteudo: String(conteudo), fontes: copia(fontes), criadaEm: agora() };
      b.mensagens.push(m);
      return copia(m);
    },
  };

  const documentos = {
    async listar() {
      return [...b.documentos.values()]
        .sort((x, y) => x.categoria.localeCompare(y.categoria) || x.titulo.localeCompare(y.titulo))
        .map((d) => copia(resumo(d)));
    },
    async obter(id) {
      return copia(b.documentos.get(Number(id)) || null);
    },
    async salvar(doc) {
      exigirAdmin();
      if (!String(doc?.titulo || '').trim()) throw new ErroHttp(400, 'Informe o título.');
      if (!String(doc?.conteudo || '').trim()) throw new ErroHttp(400, 'Informe o conteúdo.');
      const atual = doc.id ? b.documentos.get(Number(doc.id)) : null;
      if (doc.id && !atual) throw new ErroHttp(404, 'Documento não encontrado.');
      const salvo = {
        id: atual?.id ?? b.seq++,
        slug: doc.slug || atual?.slug || `admin/${Date.now()}`,
        titulo: String(doc.titulo).trim(),
        categoria: doc.categoria || 'Geral',
        fonte: doc.fonte ?? null,
        url: doc.url ?? null,
        verificadoEm: doc.verificadoEm ?? null,
        origem: doc.origem === 'arquivo' && !atual ? 'arquivo' : 'admin',
        atualizadoEm: agora(),
        conteudo: String(doc.conteudo),
      };
      b.documentos.set(salvo.id, salvo);
      return copia(salvo);
    },
    async excluir(id) {
      exigirAdmin();
      if (!b.documentos.delete(Number(id))) throw new ErroHttp(404, 'Documento não encontrado.');
    },
  };

  return { conversas, mensagens, documentos };
}
