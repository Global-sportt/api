// Solo repetir la escritura condicional de la sesión. La llamada al proveedor
// siempre queda fuera. Si hubo commit y se perdió la respuesta, la condición
// del segundo UPDATE no se cumple y se relee la sesión persistida.
export async function persistReservedSession<T>(writeOnce: () => Promise<T>): Promise<T> {
  try {
    return await writeOnce();
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    if (typeof code !== 'string' || !['P1001','P1002','P1017','P2024','P2034','ECONNRESET','ETIMEDOUT'].includes(code)) {
      throw error;
    }
    return writeOnce();
  }
}
