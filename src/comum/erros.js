// Erro HTTP esperado: status + mensagem em português, pronta para mostrar ao usuário.
export class ErroHttp extends Error {
  /**
   * @param {number} status código HTTP (400, 401, 403, 404, 409…)
   * @param {string} mensagem texto para o usuário
   */
  constructor(status, mensagem) {
    super(mensagem);
    this.name = 'ErroHttp';
    this.status = status;
  }
}
