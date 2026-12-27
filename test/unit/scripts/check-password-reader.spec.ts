import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { REPO_ROOT } from '../repo-root';

const repoRoot = REPO_ROOT;
const reader = readFileSync(
  join(repoRoot, 'scripts/ci/check-password-reader.cjs'),
  'utf8',
);

function runReader(serviceSource: string) {
  const root = mkdtempSync(join(tmpdir(), 'password-reader-'));
  try {
    const serviceDir = join(root, 'dist/modules/auth/services');
    mkdirSync(serviceDir, { recursive: true });
    writeFileSync(join(serviceDir, 'password.service.js'), serviceSource);
    return spawnSync(process.execPath, ['-'], {
      cwd: root,
      input: reader,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_PATH: join(repoRoot, 'node_modules'),
      },
      timeout: 30_000,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const compatibleService = `
const argon2 = require('argon2');
class PasswordService {
  async hash(password) {
    return 'exact$' + await argon2.hash(password);
  }

  async verify(hash, password) {
    const exactFormat = hash.startsWith('exact$');
    const encoded = exactFormat ? hash.slice('exact$'.length) : hash;
    const verify = async (value) => {
      try { return await argon2.verify(encoded, value); } catch { return false; }
    };
    const exact = await verify(password);
    const legacy = password.normalize('NFKC');
    if (legacy === password) return exact;
    const normalized = await verify(legacy);
    return exactFormat ? exact : exact || normalized;
  }
}
module.exports = { PasswordService };
`;

const legacyReaderService = `
const argon2 = require('argon2');
class PasswordService {
  async hash(password) {
    return 'exact$' + await argon2.hash(password);
  }

  async verify(hash, password) {
    const exactFormat = hash.startsWith('exact$');
    const encoded = exactFormat ? hash.slice('exact$'.length) : hash;
    const candidate = exactFormat ? password : password.normalize('NFKC');
    try { return await argon2.verify(encoded, candidate); } catch { return false; }
  }
}
module.exports = { PasswordService };
`;

const legacyWriterService = `
const argon2 = require('argon2');
class PasswordService {
  async hash(password) {
    return await argon2.hash(password.normalize('NFKC'));
  }

  async verify(hash, password) {
    const exactFormat = hash.startsWith('exact$');
    const encoded = exactFormat ? hash.slice('exact$'.length) : hash;
    const verify = async (value) => {
      try { return await argon2.verify(encoded, value); } catch { return false; }
    };
    const exact = await verify(password);
    const legacy = password.normalize('NFKC');
    if (legacy === password) return exact;
    const normalized = await verify(legacy);
    return exactFormat ? exact : exact || normalized;
  }
}
module.exports = { PasswordService };
`;

describe('check-password-reader', () => {
  it('acepta un lector y escritor compatibles con hashes exactos e históricos', () => {
    const result = runReader(compatibleService);

    expect(result).toMatchObject({ status: 0, stderr: '' });
  });

  it('rechaza un lector sin prefijo que solo compara la forma NFKC', () => {
    const result = runReader(legacyReaderService);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'No se pudo comprobar la compatibilidad de las credenciales.',
    );
  });

  it('rechaza un lector compatible que conserva el escritor con normalización', () => {
    const result = runReader(legacyWriterService);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'No se pudo comprobar la compatibilidad de las credenciales.',
    );
  });
});
