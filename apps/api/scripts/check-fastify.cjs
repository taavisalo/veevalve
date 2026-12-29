// Run without require(esm) to catch startup failures in Vercel's CommonJS loader.
const { FastifyAdapter } = require('@nestjs/platform-fastify');

async function checkFastify() {
  const adapter = new FastifyAdapter();
  try {
    await adapter.init();
    await adapter.getInstance().ready();
  } finally {
    await adapter.close();
  }
}

checkFastify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
