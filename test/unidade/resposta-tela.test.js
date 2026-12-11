// Etiqueta de certeza e texto copiado das respostas (public/js/resposta.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extrairCerteza, textoParaCopiar } from '../../public/js/resposta.js';

test('separa a linha "Grau de certeza" do texto e devolve a etiqueta', () => {
  const r = extrairCerteza('A alíquota é **R$ 1,12/L** [1].\n\nNo cliente: confira a nota.\n\nGrau de certeza: alto');
  assert.equal(r.texto, 'A alíquota é **R$ 1,12/L** [1].\n\nNo cliente: confira a nota.');
  assert.deepEqual(r.certeza, { nivel: 'alto', rotulo: 'Certeza alta', classe: 'certeza--alta' });
});

test('aceita variações de escrita da IA (negrito, "muito alto", "médio" sem acento)', () => {
  assert.equal(extrairCerteza('Texto.\n**Grau de certeza:** muito alto').certeza.rotulo, 'Certeza muito alta');
  assert.equal(extrairCerteza('Texto.\n*Grau de certeza*: medio — falta o estado').certeza.classe, 'certeza--media');
  assert.equal(extrairCerteza('Texto.\nGrau de certeza: Baixo.').certeza.classe, 'certeza--baixa');
});

test('sem a linha de certeza, o texto fica igual e a etiqueta é nula', () => {
  const r = extrairCerteza('Bom dia! Em que posso ajudar?');
  assert.equal(r.texto, 'Bom dia! Em que posso ajudar?');
  assert.equal(r.certeza, null);
  assert.equal(extrairCerteza(null).texto, '');
});

test('texto copiado: sem citações e Markdown, com certeza e fontes no fim', () => {
  const texto = 'A jornada é de **8 horas** [1][2], ver [Lei 13.103](https://planalto.gov.br/x).\n\nGrau de certeza: alto';
  const fontes = [
    { title: 'Lei 13.103', heading: 'Jornada', url: 'https://planalto.gov.br/x', category: 'Jornada' },
    { title: 'Método FB', heading: 'Rotina', url: 'https://interno', category: 'Método FB' },
  ];
  assert.equal(
    textoParaCopiar(texto, fontes),
    'A jornada é de 8 horas, ver Lei 13.103 (https://planalto.gov.br/x).\n\n' +
      'Grau de certeza: alto\n\n' +
      'Fontes:\n- Lei 13.103 (Jornada): https://planalto.gov.br/x\n- Método FB (Rotina)'
  );
});

test('texto copiado sem fontes nem certeza é só o corpo limpo', () => {
  assert.equal(textoParaCopiar('## Resumo\nValor *atual*: 10'), 'Resumo\nValor atual: 10');
});
