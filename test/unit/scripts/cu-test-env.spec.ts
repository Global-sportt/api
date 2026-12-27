import { spawnSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DB_CONTAINER } from './mocks/script-fixtures';


// Pruebas del entorno efímero con un `docker` falso: no tocan Docker real, ni
// contenedores, ni volúmenes, ni esquemas compartidos. Cada caso usa su propio
// directorio desechable y su propio stub.

// El script se ejecuta con bash, que en Windows puede ser MSYS/Git Bash (entiende
// `D:/…`) o WSL (sólo entiende `/mnt/d/…`). Se detecta una vez y las rutas se
// traducen con `wslpath` cuando hace falta; en Linux/macOS ya son POSIX.
type BashFlavor = 'posix' | 'msys' | 'wsl';

const BASH_FLAVOR: BashFlavor = (() => {
  if (process.platform !== 'win32') return 'posix';
  const probe = spawnSync('bash', ['-c', 'grep -qi microsoft /proc/version'], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  return probe.status === 0 ? 'wsl' : 'msys';
})();

// `wslpath` vive dentro de WSL: se invoca a través del propio bash con la ruta
// incrustada en el comando (`bash.exe` de Windows no reenvía argumentos extra).
function wslpath(value: string): string | undefined {
  const quoted = `'${value.replace(/'/g, "'\\''")}'`;
  const converted = spawnSync('bash', ['-c', `wslpath -u ${quoted}`], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  const output = converted.stdout?.trim() ?? '';
  return converted.status === 0 && output !== '' && output !== '.' ? output : undefined;
}

let tempPrefix: string | undefined;

function toBashPath(value: string): string {
  if (BASH_FLAVOR !== 'wsl') return value.replace(/\\/g, '/');
  // Todos los sandboxes cuelgan de `tmpdir()`: se traduce una vez y se reutiliza
  // el prefijo para no arrancar WSL por cada ruta.
  const base = tmpdir();
  if (tempPrefix === undefined) tempPrefix = wslpath(base) ?? base.replace(/\\/g, '/');
  if (value === base || value.startsWith(base)) {
    return `${tempPrefix}${value.slice(base.length).replace(/\\/g, '/')}`;
  }
  return wslpath(value) ?? value.replace(/\\/g, '/');
}

const SCRIPT = toBashPath(resolve(__dirname, '..', '..', '..', 'scripts', 'cu-test-env.sh'));
const CONTAINER = DB_CONTAINER;
const VOLUME = `${CONTAINER}-data`;

const STUB_DOCKER = `#!/usr/bin/env bash
set -u
printf '%s\\n' "$*" >> "$STUB_DOCKER_LOG"
cmd="$1"
shift
case "$cmd" in
  inspect)
    fmt=""
    name=""
    while [ $# -gt 0 ]; do
      case "$1" in
        -f|--format) fmt="$2"; shift 2 ;;
        *) name="$1"; shift ;;
      esac
    done
    [ -f "$STUB_DOCKER_STATE/container-$name" ] || exit 1
    owner="$(cat "$STUB_DOCKER_STATE/container-$name")"
    case "$fmt" in
      *State.Running*) printf 'true\\n' ;;
      *NetworkSettings.Ports*) printf '%s\\n' "$STUB_DOCKER_PORT" ;;
      *Labels*) printf '%s\\n' "$owner" ;;
      *) printf 'container %s\\n' "$name" ;;
    esac
    ;;
  volume)
    sub="$1"
    shift
    case "$sub" in
      inspect)
        fmt=""
        name=""
        while [ $# -gt 0 ]; do
          case "$1" in
            -f|--format) fmt="$2"; shift 2 ;;
            *) name="$1"; shift ;;
          esac
        done
        [ -f "$STUB_DOCKER_STATE/volume-$name" ] || exit 1
        if [ -n "$fmt" ]; then
          cat "$STUB_DOCKER_STATE/volume-$name"
        else
          printf '%s\\n' "$name"
        fi
        ;;
      create)
        owner=""
        name=""
        while [ $# -gt 0 ]; do
          case "$1" in
            --label)
              case "$2" in
                cu-test.owner=*) owner="\${2#cu-test.owner=}" ;;
              esac
              shift 2
              ;;
            *) name="$1"; shift ;;
          esac
        done
        if [ "$STUB_FAIL_VOLUME_CREATE" = 1 ]; then exit 1; fi
        printf '%s\\n' "$owner" > "$STUB_DOCKER_STATE/volume-$name"
        printf '%s\\n' "$name"
        ;;
      rm)
        if [ "$STUB_FAIL_VOLUME_RM" = 1 ]; then exit 1; fi
        rm -f "$STUB_DOCKER_STATE/volume-$1"
        ;;
      *) exit 1 ;;
    esac
    ;;
  run)
    owner=""
    name=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --name) name="$2"; shift 2 ;;
        --label)
          case "$2" in
            cu-test.owner=*) owner="\${2#cu-test.owner=}" ;;
          esac
          shift 2
          ;;
        *) shift ;;
      esac
    done
    if [ "$STUB_FAIL_RUN" = 1 ]; then exit 1; fi
    printf '%s\\n' "$owner" > "$STUB_DOCKER_STATE/container-$name"
    printf 'stub-container-id\\n'
    ;;
  rm)
    if [ "$STUB_FAIL_RM" = 1 ]; then exit 1; fi
    name=""
    while [ $# -gt 0 ]; do
      case "$1" in
        -f|-v) shift ;;
        *) name="$1"; shift ;;
      esac
    done
    [ -f "$STUB_DOCKER_STATE/container-$name" ] || exit 1
    rm -f "$STUB_DOCKER_STATE/container-$name"
    ;;
  start) printf 'started\\n' ;;
  exec)
    case "$*" in
      *pg_extension*)
        if [ -n "\${STUB_EXT_SCHEMA:-}" ]; then printf '%s\\n' "$STUB_EXT_SCHEMA"; fi
        ;;
    esac
    exit 0
    ;;
  logs) printf 'stub logs\\n' ;;
  *) exit 1 ;;
esac
`;

interface Sandbox {
  root: string;
  stateDir: string;
  log: string;
  dockerState: string;
  bin: string;
  /** Las mismas rutas tal como las ve el `bash` que ejecuta el script. */
  bash: {
    root: string;
    stateDir: string;
    log: string;
    dockerState: string;
    bin: string;
  };
}

function sandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'cu-test-env-'));
  const bin = join(root, 'bin');
  const dockerState = join(root, 'docker-state');
  mkdirSync(bin, { recursive: true });
  mkdirSync(dockerState, { recursive: true });
  const docker = join(bin, 'docker');
  writeFileSync(docker, STUB_DOCKER, 'utf8');
  chmodSync(docker, 0o755);
  const rootBash = toBashPath(root);
  return {
    root,
    stateDir: join(root, 'state'),
    log: join(root, 'docker.log'),
    dockerState,
    bin,
    bash: {
      root: rootBash,
      stateDir: `${rootBash}/state`,
      log: `${rootBash}/docker.log`,
      dockerState: `${rootBash}/docker-state`,
      bin: `${rootBash}/bin`,
    },
  };
}

function cleanup(box: Sandbox): void {
  rmSync(box.root, { recursive: true, force: true });
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

// WSL sólo traduce al arrancar las entradas de `PATH` con formato Windows
// (`C:\…`) y espera `;` como separador; MSYS y POSIX necesitan `:` y barras `/`.
// Las demás rutas que ve el script (estado, log y stub) se pasan en el formato
// que entiende el bash detectado.
const SHARED_ENV = [
  'CU_TEST_STATE_DIR',
  'CU_TEST_PORT',
  'CU_TEST_CONTAINER',
  'STUB_DOCKER_LOG',
  'STUB_DOCKER_STATE',
  'STUB_DOCKER_PORT',
  'STUB_FAIL_RM',
  'STUB_FAIL_RUN',
  'STUB_FAIL_VOLUME_CREATE',
  'STUB_FAIL_VOLUME_RM',
] as const;

function bashEnv(box: Sandbox, extraEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
  const bin = BASH_FLAVOR === 'wsl' ? box.bin : box.bash.bin;
  const separator = BASH_FLAVOR === 'wsl' ? ';' : ':';
  return {
    ...process.env,
    PATH: `${bin}${separator}${process.env.PATH ?? ''}`,
    // WSL sólo comparte con Linux las variables de Windows que enumera WSLENV.
    ...(BASH_FLAVOR === 'wsl'
      ? {
          WSLENV: [process.env.WSLENV, ...SHARED_ENV, ...Object.keys(extraEnv)]
            .filter(Boolean)
            .join(':'),
        }
      : {}),
    CU_TEST_STATE_DIR: box.bash.stateDir,
    CU_TEST_PORT: '54347',
    CU_TEST_CONTAINER: CONTAINER,
    STUB_DOCKER_LOG: box.bash.log,
    STUB_DOCKER_STATE: box.bash.dockerState,
    STUB_DOCKER_PORT: '54347',
    STUB_FAIL_RM: '0',
    STUB_FAIL_RUN: '0',
    STUB_FAIL_VOLUME_CREATE: '0',
    STUB_FAIL_VOLUME_RM: '0',
    ...extraEnv,
  };
}

function runScript(
  box: Sandbox,
  args: readonly string[],
  extraEnv: Record<string, string> = {},
): RunResult {
  const result = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: bashEnv(box, extraEnv),
  });

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function dockerLog(box: Sandbox): string {
  return existsSync(box.log) ? readFileSync(box.log, 'utf8') : '';
}

function seedContainer(box: Sandbox, owner: string): void {
  writeFileSync(join(box.dockerState, `container-${CONTAINER}`), `${owner}\n`);
}

function seedVolume(box: Sandbox, owner: string): void {
  writeFileSync(join(box.dockerState, `volume-${VOLUME}`), `${owner}\n`);
}

function suiteEnvPath(box: Sandbox, suite: string): string {
  return join(box.stateDir, `suite-${suite}.env`);
}

describe('scripts/cu-test-env.sh', () => {
  jest.setTimeout(60_000);

  let box: Sandbox;

  beforeEach(() => {
    box = sandbox();
  });

  afterEach(() => {
    cleanup(box);
  });

  it('up crea contenedor, volumen y estado propios', () => {
    const result = runScript(box, ['up']);

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(dockerLog(box)).toContain(`--label cu-test.owner=`);
    expect(dockerLog(box)).toContain(`--label cu-test=ephemeral`);
    expect(dockerLog(box)).toContain('volume create');
    expect(existsSync(join(box.stateDir, '.owner'))).toBe(true);
    expect(existsSync(join(box.stateDir, 'postgres.env'))).toBe(true);
  });

  it('up se niega a reutilizar un contenedor ajeno', () => {
    seedContainer(box, 'otro-checkout');

    const result = runScript(box, ['up']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no es de este checkout');
    expect(dockerLog(box)).not.toContain('start');
    expect(dockerLog(box)).not.toContain('run -d');
  });

  it('up se niega a reutilizar un volumen ajeno', () => {
    seedVolume(box, 'otro-checkout');

    const result = runScript(box, ['up']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no es de este checkout');
    expect(dockerLog(box)).not.toContain('run -d');
  });

  it('down conserva el estado si docker rm falla', () => {
    expect(runScript(box, ['up']).status).toBe(0);

    const result = runScript(box, ['down'], { STUB_FAIL_RM: '1' });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('se conserva');
    expect(existsSync(join(box.stateDir, 'postgres.env'))).toBe(true);
    expect(existsSync(join(box.stateDir, '.owner'))).toBe(true);
    expect(existsSync(join(box.dockerState, `volume-${VOLUME}`))).toBe(true);
  });

  it('down conserva el estado si docker volume rm falla', () => {
    expect(runScript(box, ['up']).status).toBe(0);

    const result = runScript(box, ['down'], { STUB_FAIL_VOLUME_RM: '1' });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('se conserva');
    expect(existsSync(join(box.stateDir, 'postgres.env'))).toBe(true);
  });

  it('suite fija btree_gist en public antes de migrar', () => {
    expect(runScript(box, ['up']).status).toBe(0);

    const result = runScript(box, ['suite', 'smoke']);

    expect(result.status).toBe(0);
    expect(dockerLog(box)).toContain(
      'CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public',
    );
  });

  it('reset devuelve la extensión compartida a public antes del DROP', () => {
    expect(runScript(box, ['up']).status).toBe(0);
    expect(runScript(box, ['suite', 'smoke']).status).toBe(0);

    const result = runScript(box, ['reset', 'smoke'], {
      STUB_EXT_SCHEMA: 'cu_otra',
    });

    expect(result.status).toBe(0);
    const log = dockerLog(box);
    const moved = log.indexOf('ALTER EXTENSION btree_gist SET SCHEMA public');
    const dropped = log.indexOf('DROP SCHEMA IF EXISTS "cu_smoke" CASCADE');
    expect(moved).toBeGreaterThanOrEqual(0);
    expect(dropped).toBeGreaterThan(moved);
  });

  it('down conserva archivos ajenos dentro de su propio estado', () => {
    expect(runScript(box, ['up']).status).toBe(0);
    expect(runScript(box, ['suite', 'smoke']).status).toBe(0);
    const extra = join(box.stateDir, 'nota-ajena.txt');
    writeFileSync(extra, 'no borrar\n');

    const result = runScript(box, ['down']);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('conserva archivos');
    expect(existsSync(extra)).toBe(true);
    expect(readFileSync(extra, 'utf8')).toBe('no borrar\n');
    expect(existsSync(join(box.stateDir, 'postgres.env'))).toBe(false);
    expect(existsSync(join(box.stateDir, '.owner'))).toBe(false);
    expect(existsSync(join(box.stateDir, 'suite-smoke.env'))).toBe(false);
    expect(existsSync(join(box.stateDir, 'lock'))).toBe(false);
    expect(existsSync(join(box.dockerState, `container-${CONTAINER}`))).toBe(
      false,
    );
    expect(existsSync(join(box.dockerState, `volume-${VOLUME}`))).toBe(false);
  });

  it('down elimina contenedor, volumen y estado cuando son propios', () => {
    expect(runScript(box, ['up']).status).toBe(0);

    const result = runScript(box, ['down']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`contenedor=${CONTAINER}`);
    expect(result.stdout).toContain(`volumen=${VOLUME}`);
    expect(existsSync(join(box.stateDir))).toBe(false);
    expect(existsSync(join(box.dockerState, `container-${CONTAINER}`))).toBe(
      false,
    );
    expect(existsSync(join(box.dockerState, `volume-${VOLUME}`))).toBe(false);
  });

  it('down se niega a borrar un contenedor ajeno y conserva el estado', () => {
    expect(runScript(box, ['up']).status).toBe(0);
    seedContainer(box, 'otro-checkout');

    const result = runScript(box, ['down']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no es de este checkout');
    expect(existsSync(join(box.stateDir, 'postgres.env'))).toBe(true);
    expect(existsSync(join(box.dockerState, `container-${CONTAINER}`))).toBe(
      true,
    );
  });

  it('up reutiliza su propio contenedor sin recrearlo', () => {
    expect(runScript(box, ['up']).status).toBe(0);
    const before = dockerLog(box);

    const result = runScript(box, ['up']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ya estaba creado');
    const secondRun = dockerLog(box).slice(before.length);
    expect(secondRun).not.toContain('volume create');
    expect(secondRun).not.toContain('run -d');
  });

  it('up se niega a reutilizar un contenedor con otro puerto publicado', () => {
    expect(runScript(box, ['up']).status).toBe(0);

    const result = runScript(box, ['up'], { CU_TEST_PORT: '54399' });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('publica el puerto');
  });

  it('suite escribe una URL de suite válida y la muestra redactada', () => {
    expect(runScript(box, ['up']).status).toBe(0);

    const result = runScript(box, ['suite', 'smoke']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('reservas:***@127.0.0.1:54347/reservas_test');
    expect(result.stdout).not.toMatch(/reservas:[0-9a-f]{16}/);

    const password = readFileSync(join(box.stateDir, 'postgres.env'), 'utf8')
      .split('\n')
      .find((line) => line.startsWith('POSTGRES_PASSWORD='))
      ?.slice('POSTGRES_PASSWORD='.length);
    expect(password).toBeTruthy();

    const suiteEnv = readFileSync(suiteEnvPath(box, 'smoke'), 'utf8');
    expect(suiteEnv).toContain(
      `TEST_DATABASE_URL=postgresql://reservas:${password}@127.0.0.1:54347/reservas_test?schema=cu_smoke`,
    );
    expect(suiteEnv).toContain('CU_SUITE_SCHEMA=cu_smoke');
  });

  it('run aísla DATABASE_URL de la suite y no hereda la externa', () => {
    expect(runScript(box, ['up']).status).toBe(0);
    expect(runScript(box, ['suite', 'smoke']).status).toBe(0);

    const out = join(box.root, 'database-url.txt');
    const result = runScript(
      box,
      // `printenv` en vez de `"$DATABASE_URL"`: el bash de WSL expande los `$VAR`
      // del propio comando antes de ejecutarlo.
      [
        'run',
        'smoke',
        '--',
        'bash',
        '-c',
        `printenv DATABASE_URL > ${box.bash.root}/database-url.txt`,
      ],
      { DATABASE_URL: 'postgresql://ajena:pw@127.0.0.1:5432/otra' },
    );

    expect(result.status).toBe(0);
    const url = readFileSync(out, 'utf8');
    expect(url).toContain('/reservas_test?schema=cu_smoke');
    expect(url).not.toContain('otra');
  });

  it('reset exige una suite registrada por este checkout', () => {
    expect(runScript(box, ['up']).status).toBe(0);

    const result = runScript(box, ['reset', 'smoke']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no está registrada');
    expect(dockerLog(box)).not.toContain('DROP SCHEMA');
  });

  it('reset reinicia solo el esquema registrado de la suite', () => {
    expect(runScript(box, ['up']).status).toBe(0);
    expect(runScript(box, ['suite', 'smoke']).status).toBe(0);

    const result = runScript(box, ['reset', 'smoke']);

    expect(result.status).toBe(0);
    const log = dockerLog(box);
    expect(log).toContain('DROP SCHEMA IF EXISTS "cu_smoke" CASCADE');
    expect(log).toContain('CREATE SCHEMA "cu_smoke"');
    expect(log).not.toContain('DROP SCHEMA IF EXISTS "public"');
    expect(log).not.toContain('CREATE SCHEMA "public"');
    expect(log).not.toContain('cu_bench');
  });

  it('reset se niega si el esquema registrado no coincide con la suite', () => {
    expect(runScript(box, ['up']).status).toBe(0);
    expect(runScript(box, ['suite', 'smoke']).status).toBe(0);
    const envFile = suiteEnvPath(box, 'smoke');
    writeFileSync(
      envFile,
      readFileSync(envFile, 'utf8').replace(
        'CU_SUITE_SCHEMA=cu_smoke',
        'CU_SUITE_SCHEMA=public',
      ),
    );

    const result = runScript(box, ['reset', 'smoke']);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no es \'cu_smoke\'');
    expect(dockerLog(box)).not.toContain('DROP SCHEMA');
  });

  it('reset no corre mientras una suite mantiene el lock', async () => {
    expect(runScript(box, ['up']).status).toBe(0);
    expect(runScript(box, ['suite', 'smoke']).status).toBe(0);

    const marker = join(box.root, 'suite-started');
    const child = spawn(
      'bash',
      [
        SCRIPT,
        'run',
        'smoke',
        '--',
        'bash',
        '-c',
        // Margen amplio: con la suite completa cargando la máquina, el `reset`
        // puede tardar varios segundos en arrancar y el lock debe seguir tomado.
        `touch ${box.bash.root}/suite-started; sleep 30`,
      ],
      {
        env: bashEnv(box),
        stdio: 'ignore',
      },
    );

    try {
      const deadline = Date.now() + 30_000;
      while (!existsSync(marker) && Date.now() < deadline) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
      }
      expect(existsSync(marker)).toBe(true);

      const result = runScript(box, ['reset', 'smoke'], {
        CU_TEST_LOCK_TIMEOUT: '0',
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('lock');
      expect(dockerLog(box)).not.toContain('DROP SCHEMA');
    } finally {
      child.kill('SIGKILL');
      await new Promise((resolveExit) => child.on('exit', resolveExit));
    }
  });
});
