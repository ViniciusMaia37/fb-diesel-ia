/** Lê os eventos JSON enviados pelos provedores em um stream SSE. */
export async function lerSSE(stream, aoReceberEvento) {
  const leitor = stream.getReader();
  const decodificador = new TextDecoder();
  let buffer = '';

  const processarLinha = async (linha) => {
    linha = linha.trim();
    if (!linha.startsWith('data:')) return;
    const dado = linha.slice(5).trim();
    if (!dado || dado === '[DONE]') return;

    let evento;
    try {
      evento = JSON.parse(dado);
    } catch {
      return; // Ignora linhas inválidas sem ocultar erros de quem consome o evento.
    }
    if (evento?.error) {
      const erro = new Error('O provedor retornou um erro durante o streaming.');
      erro.status = evento.error.code ?? evento.error.status;
      throw erro;
    }
    await aoReceberEvento(evento);
  };

  try {
    for (;;) {
      const { value, done } = await leitor.read();
      if (done) break;
      buffer += decodificador.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        await processarLinha(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
    await processarLinha(buffer + decodificador.decode());
  } catch (erro) {
    void leitor.cancel().catch(() => {});
    throw erro;
  } finally {
    leitor.releaseLock();
  }
}
