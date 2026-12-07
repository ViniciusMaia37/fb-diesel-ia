// Tratamento do texto das respostas da IA na tela (sem dependência do navegador, testável no Node)

const LINHA_CERTEZA = /(^|\n)[ \t>*_]*grau de certeza[^:\n]*:[ \t*_]*(muito alto|alto|m[ée]dio|baixo)\b[^\n]*/i;

const NIVEIS = {
  'muito alto': { rotulo: 'Certeza muito alta', classe: 'certeza--alta' },
  alto: { rotulo: 'Certeza alta', classe: 'certeza--alta' },
  médio: { rotulo: 'Certeza média', classe: 'certeza--media' },
  medio: { rotulo: 'Certeza média', classe: 'certeza--media' },
  baixo: { rotulo: 'Certeza baixa', classe: 'certeza--baixa' },
};

/**
 * Separa a linha "Grau de certeza: X" do texto, para mostrar como etiqueta.
 * Devolve { texto, certeza } (certeza = { nivel, rotulo, classe } ou null).
 */
export function extrairCerteza(texto) {
  const original = String(texto ?? '');
  const m = LINHA_CERTEZA.exec(original);
  if (!m) return { texto: original, certeza: null };
  const nivel = m[2].toLowerCase();
  const limpo = (original.slice(0, m.index) + original.slice(m.index + m[0].length)).replace(/\n{3,}/g, '\n\n').trimEnd();
  return { texto: limpo, certeza: { nivel, ...NIVEIS[nivel] } };
}

/**
 * Texto pronto para colar num e-mail ou WhatsApp: sem números de citação, sem Markdown,
 * com o grau de certeza e a lista de fontes no fim.
 */
export function textoParaCopiar(texto, fontes = []) {
  const { texto: corpo, certeza } = extrairCerteza(texto);
  const limpo = corpo
    .replace(/\s?\[\d{1,2}\](?!\()/g, '') // citações [1], [2][3]
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)') // links Markdown
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_([^_\s][^_]*?)_(?!\w)/g, '$1$2')
    .replace(/^#{1,4}\s+/gm, '')
    .replace(/[ \t]+$/gm, '')
    .trim();
  const partes = [limpo];
  if (certeza) partes.push(`Grau de certeza: ${certeza.nivel}`);
  if (fontes.length) {
    partes.push(
      'Fontes:\n' +
        fontes
          .map((f) => `- ${f.title}${f.heading ? ` (${f.heading})` : ''}${f.url && !/m[ée]todo fb|interno/i.test(f.category || '') ? `: ${f.url}` : ''}`)
          .join('\n')
    );
  }
  return partes.join('\n\n');
}
