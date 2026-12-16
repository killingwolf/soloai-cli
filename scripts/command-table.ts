/** The real CLI command table, loaded without executing command actions. */
export async function loadCommandTable() {
  const previous = process.env.SOLOAI_COMMAND_TABLE_ONLY;
  process.env.SOLOAI_COMMAND_TABLE_ONLY = '1';

  try {
    const { program } = await import('../src/index.js');

    return program;
  } finally {
    if (previous === undefined) delete process.env.SOLOAI_COMMAND_TABLE_ONLY;
    else process.env.SOLOAI_COMMAND_TABLE_ONLY = previous;
  }
}
