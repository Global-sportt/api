// Ejecutar por stdin con node - desde /app dentro de la imagen candidata.
const argon2 = require('argon2');
const { randomUUID } = require('node:crypto');
const { PasswordService } = require('./dist/modules/auth/services/password.service.js');

async function checkReader() {
  const service = new PasswordService();
  const exact = randomUUID() + '-ﬁ';
  const legacy = exact.normalize('NFKC');
  const options = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
  const modern = 'exact$' + await argon2.hash(exact, options);
  const old = await argon2.hash(legacy, options);
  const seed = await argon2.hash(exact, options);
  const fresh = await service.hash(exact);
  if (!(await service.verify(modern, exact)) ||
      await service.verify(modern, legacy) ||
      !(await service.verify(old, exact)) ||
      !(await service.verify(seed, exact)) ||
      !fresh.startsWith('exact$') ||
      !(await service.verify(fresh, exact)) ||
      await service.verify(fresh, legacy)) {
    throw new Error('Lector incompatible');
  }
}

checkReader().catch(() => {
  console.error('No se pudo comprobar la compatibilidad de las credenciales.');
  process.exitCode = 1;
});
