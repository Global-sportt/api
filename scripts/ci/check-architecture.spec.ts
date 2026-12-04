import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanSources } from './check-architecture';

describe('scanSources', () => {
  it('distingue clases con el mismo nombre en bloques distintos', () => {
    const root = mkdtempSync(join(tmpdir(), 'architecture-scan-'));
    try {
      mkdirSync(join(root, 'src'));
      const fields = Array.from(
        { length: 420 },
        (_, index) => `      f${index} = ${index};`,
      ).join('\n');
      writeFileSync(
        join(root, 'src', 'a.ts'),
        `function host() {
  { const a = { b: () => { class C {
${fields}
  } } }; }
  { const a = () => { const b = () => { class C {
${fields}
  } }; }; }
}
`,
      );

      const keys = [...scanSources(root).classes.keys()];

      expect(keys).toEqual(
        expect.arrayContaining([
          'src/a.ts#host.block1.a.b.C',
          'src/a.ts#host.block2.a.b.C',
        ]),
      );
      expect(new Set(keys).size).toBe(keys.length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('no desplaza los ordinales por bloques de otras funciones', () => {
    const root = mkdtempSync(join(tmpdir(), 'architecture-scan-'));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(
        join(root, 'src', 'a.ts'),
        `function other(ready: boolean) {
  if (ready) { class X {} }
}

function host() {
  { const a = { b: () => { class C {} } }; }
  { const a = () => { const b = () => { class C {} }; }; }
}
`,
      );

      const keys = [...scanSources(root).classes.keys()];

      expect(keys).toEqual(
        expect.arrayContaining([
          'src/a.ts#host.block1.a.b.C',
          'src/a.ts#host.block2.a.b.C',
        ]),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
