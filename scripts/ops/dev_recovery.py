#!/usr/bin/env python3
"""Preparación y ensayo aislado de la recuperación automática de DEV.

Solo se reutiliza la API estable activa como reserva cuando el cambio de
esquema está autorizado por una expansión revisada en Git y supera un ensayo
funcional real con PostgreSQL y Cerbos. Nunca restaura la base de datos.
"""
from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

SHA256_RE = re.compile(r'^sha256:[0-9a-f]{64}$')
HEX_RE = re.compile(r'^[0-9a-f]{64}$')
PAIR = '.shift-recovery-pair'
API_ONLY = '.shift-recovery-api'
EVIDENCE_DIR = '.shift-recovery-evidence'
BACKUP_DIR = '.shift-recovery-backups'
PLAN_FILE = '.shift-recovery-plan'
EXPANSIONS_FILE = 'scripts/ops/dev-recovery-expansions.txt'

SEED_ADMIN_EMAIL = 'rehearsal-admin@example.test'
SEED_ADMIN_PASSWORD = 'rehearsal-admin-pass-2026'
OWNER_PASSWORD = 'rehearsal-owner-pass-2026'
ORIGIN = 'http://localhost:5173'


class RecoveryError(RuntimeError):
    pass


def log(message: str) -> None:
    print(f'[dev-recovery] {message}', flush=True)


def run(
    args: list[str],
    *,
    cwd: Path | None = None,
    env: dict[str, str] | None = None,
    input_text: str | None = None,
    check: bool = True,
) -> subprocess.CompletedProcess[str]:
    if input_text is None:
        proc = subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            env=env,
            stdin=subprocess.DEVNULL,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    else:
        proc = subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            env=env,
            input=input_text,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    if check and proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or '').strip()
        if len(detail) > 1200:
            detail = detail[-1200:]
        raise RecoveryError(f"Falló {' '.join(args)} (exit {proc.returncode})\n{detail}")
    return proc


def image_id(ref: str) -> str:
    proc = run(['docker', 'image', 'inspect', '--format', '{{.Id}}', ref], check=False)
    value = proc.stdout.strip()
    if proc.returncode != 0 or not SHA256_RE.match(value):
        raise RecoveryError(f'Imagen Docker no disponible o ID inválido: {ref}')
    return value


def image_exists(ref: str) -> bool:
    return run(['docker', 'image', 'inspect', ref], check=False).returncode == 0


def pair_script(repo: Path) -> Path:
    return repo / 'scripts' / 'ops' / 'shift-recovery-pair.sh'


def pair_schema(repo: Path, root: Path, image: str) -> str:
    proc = run(['bash', str(pair_script(repo)), 'schema-id', image], cwd=root)
    value = proc.stdout.strip()
    if not HEX_RE.match(value):
        raise RecoveryError(f'schema-id devolvió un hash inválido para {image}')
    return value


def check_reader(repo: Path, root: Path, image: str) -> None:
    run(['bash', str(pair_script(repo)), 'check-reader', image], cwd=root)


def manifest_name(mode: str) -> str:
    return API_ONLY if mode == 'api' else PAIR


def read_manifest(root: Path, mode: str) -> tuple[str, str, str] | None:
    path = root / manifest_name(mode)
    if not path.exists():
        return None
    parts = path.read_text(encoding='utf-8').split()
    if len(parts) != 3:
        raise RecoveryError(f'{path.name} no tiene el formato esperado.')
    api, site, schema = parts
    if not SHA256_RE.match(api) or not HEX_RE.match(schema):
        raise RecoveryError(f'{path.name} contiene IDs o hash inválidos.')
    if mode == 'api':
        if site != '-':
            raise RecoveryError(f'{path.name} de api_only no debe fijar portal.')
    elif not SHA256_RE.match(site):
        raise RecoveryError(f'{path.name} no fija un portal válido.')
    return api, site, schema


def evidence_path(root: Path, mode: str, reserve_api: str, target_schema: str) -> Path:
    return root / EVIDENCE_DIR / f'{mode}-{reserve_api.split(":", 1)[1]}-{target_schema}.json'


def atomic_write(path: Path, content: str | bytes, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    data = content.encode('utf-8') if isinstance(content, str) else content
    fd, tmp = tempfile.mkstemp(prefix=f'.{path.name}.', dir=str(path.parent))
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, 'wb') as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def snapshot_path(path: Path) -> tuple[bytes, int] | None:
    if not path.exists():
        return None
    return path.read_bytes(), path.stat().st_mode & 0o777


def restore_path(path: Path, snapshot: tuple[bytes, int] | None) -> None:
    if snapshot is None:
        try:
            path.unlink()
        except FileNotFoundError:
            pass
        return
    data, mode = snapshot
    atomic_write(path, data, mode)


def write_plan(root: Path, values: dict[str, str]) -> None:
    lines = [f'{key}={value}' for key, value in values.items()]
    atomic_write(root / PLAN_FILE, '\n'.join(lines) + '\n')


def load_expansions(repo: Path) -> set[tuple[str, str]]:
    path = repo / EXPANSIONS_FILE
    if not path.exists():
        return set()
    pairs: set[tuple[str, str]] = set()
    for number, raw in enumerate(path.read_text(encoding='utf-8').splitlines(), 1):
        line = raw.split('#', 1)[0].strip()
        if not line:
            continue
        tokens = line.split()
        if len(tokens) != 2 or not HEX_RE.match(tokens[0]) or not HEX_RE.match(tokens[1]):
            raise RecoveryError(f'{EXPANSIONS_FILE}:{number} no contiene dos hashes SHA-256 válidos.')
        pairs.add((tokens[0], tokens[1]))
    return pairs


def verify_reviewed_expansion(repo: Path, source: str, target: str) -> None:
    if (source, target) not in load_expansions(repo):
        raise RecoveryError(
            'Cambio de esquema no autorizado para reutilizar la API estable sin reconstruir.\n'
            f'  origen: {source}\n  destino: {target}\n'
            f'Debe existir una línea exacta "<origen> <destino>" revisada y versionada en {EXPANSIONS_FILE}.\n'
            'Si no está, sigue la ruta manual estricta de docs/despliegue-caja-turnos.md.'
        )


def resolve_image(env_name: str, candidates: list[str]) -> str:
    configured = os.environ.get(env_name, '').strip()
    if configured:
        return configured
    for candidate in candidates:
        if image_exists(candidate):
            return candidate
    return candidates[0]


def http_json(
    base: str,
    method: str,
    path: str,
    *,
    token: str | None = None,
    body: dict | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
) -> tuple[int, object]:
    url = f'{base}{path}'
    data = None if body is None else json.dumps(body).encode('utf-8')
    all_headers = {
        'Origin': ORIGIN,
        'X-Forwarded-For': f'10.123.{random.randint(1, 250)}.{random.randint(1, 250)}',
        **({'Content-Type': 'application/json'} if body is not None else {}),
        **({'Authorization': f'Bearer {token}'} if token else {}),
        **(headers or {}),
    }
    request = urllib.request.Request(url, data=data, headers=all_headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode('utf-8')
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raw = error.read().decode('utf-8')
        try:
            payload = json.loads(raw) if raw else None
        except ValueError:
            payload = raw
        return error.code, payload


def wait_http_json(url: str, timeout: float, predicate) -> object:
    deadline = time.monotonic() + timeout
    last_error = ''
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                payload = json.loads(response.read().decode('utf-8'))
                if predicate(payload):
                    return payload
                last_error = f'respuesta inesperada: {payload}'
        except Exception as error:  # noqa: BLE001 - sonda de arranque
            last_error = str(error)
        time.sleep(1)
    raise RecoveryError(f'No respondió {url} a tiempo: {last_error}')


def assert_http(condition: bool, message: str, detail: object = None) -> None:
    if not condition:
        suffix = f' :: {json.dumps(detail, ensure_ascii=False)[:1000]}' if detail is not None else ''
        raise RecoveryError(f'{message}{suffix}')


class Rehearsal:
    """Ensayo aislado con PostgreSQL 16, Cerbos 0.58 y las dos imágenes API."""

    def __init__(self, repo: Path, root: Path, reserve_image: str, candidate_image: str):
        self.repo = repo
        self.root = root
        self.reserve_image = reserve_image
        self.candidate_image = candidate_image
        self.id = uuid.uuid4().hex[:10]
        self.network = f'dev-recovery-{self.id}'
        self.pg_image = resolve_image(
            'DEV_RECOVERY_POSTGRES_IMAGE', ['postgres:16-alpine', 'postgres:16']
        )
        self.cerbos_image = resolve_image(
            'DEV_RECOVERY_CERBOS_IMAGE',
            ['ghcr.io/cerbos/cerbos:0.58.0', 'cerbos/cerbos:0.58.0'],
        )
        self.containers: list[str] = []
        self.network_created = False
        self.tmp: tempfile.TemporaryDirectory[str] | None = None
        self.env_file = ''
        self.db_name = f'dev-recovery-{self.id}-db'
        self.pdp_name = f'dev-recovery-{self.id}-pdp'
        self.env: dict[str, str] = {}
        self.summary: dict[str, object] = {}

    def add_container(self, name: str) -> str:
        self.containers.append(name)
        return name

    def owns_container(self, name: str) -> bool:
        proc = run(
            [
                'docker', 'inspect', '--format',
                '{{index .Config.Labels "dev-recovery.rehearsal"}}', name,
            ],
            check=False,
        )
        return proc.returncode == 0 and proc.stdout.strip() == self.id

    def owns_network(self) -> bool:
        proc = run(
            [
                'docker', 'network', 'inspect', '--format',
                '{{index .Labels "dev-recovery.rehearsal"}}', self.network,
            ],
            check=False,
        )
        return proc.returncode == 0 and proc.stdout.strip() == self.id

    def cleanup(self) -> None:
        for name in reversed(self.containers):
            if self.owns_container(name):
                run(['docker', 'rm', '-f', '-v', name], check=False)
        self.containers.clear()
        if self.network_created and self.owns_network():
            run(['docker', 'network', 'rm', self.network], check=False)
        self.network_created = False
        if self.tmp is not None:
            self.tmp.cleanup()
            self.tmp = None

    def write_env_file(self, extra: dict[str, str] | None = None) -> Path:
        values = {
            'NODE_ENV': 'test',
            'PORT': '3000',
            'API_PREFIX': 'api/v1',
            'API_PUBLIC_URL': ORIGIN,
            'WEB_APP_URL': ORIGIN,
            'CORS_ORIGINS': ORIGIN,
            'TRUST_PROXY': 'false',
            'ENABLE_DOCS': 'false',
            'LOG_LEVEL': 'error',
            'DATABASE_URL': (
                f'postgresql://rehearsal:rehearsal@{self.db_name}:5432/rehearsal?schema=public'
            ),
            'CERBOS_URL': f'http://{self.pdp_name}:3592',
            'JWT_ACCESS_SECRET': 'synthetic-rehearsal-access-secret-0123456789-abcdef',
            'JWT_ISSUER': 'reservas-api-rehearsal',
            'JWT_AUDIENCE': 'reservas-web-rehearsal',
            'ACCESS_TOKEN_TTL_SECONDS': '900',
            'REFRESH_TOKEN_TTL_DAYS': '30',
            'SESSION_ABSOLUTE_TTL_DAYS': '90',
            'PII_HASH_SECRET': 'synthetic-rehearsal-pii-secret-0123456789',
            'COOKIE_SECURE': 'false',
            'COOKIE_SAME_SITE': 'lax',
            'AUTH_DEV_EXPOSE_TOKENS': 'true',
            'DAVIPAY_ENABLED': 'false',
            'DAVIPAY_TEST_MODE': 'true',
            'DAVIPAY_USE_MOCK': 'false',
            'SUBSCRIPTIONS_SCHEDULER_ENABLED': 'false',
            'SEED_ADMIN_EMAIL': SEED_ADMIN_EMAIL,
            'SEED_ADMIN_PASSWORD': SEED_ADMIN_PASSWORD,
            'SEED_ADMIN_NAME': 'RehearsalAdmin',
            **(extra or {}),
        }
        self.env = values
        assert self.tmp is not None
        path = Path(self.tmp.name) / 'api.env'
        path.write_text(''.join(f'{k}={v}\n' for k, v in values.items()), encoding='utf-8')
        os.chmod(path, 0o600)
        self.env_file = str(path)
        return path

    def container_ip(self, name: str) -> str:
        proc = run(['docker', 'inspect', '--format', '{{json .NetworkSettings.Networks}}', name])
        try:
            networks = json.loads(proc.stdout)
            address = networks[self.network]['IPAddress']
            ipaddress.IPv4Address(address)
        except (ValueError, KeyError, TypeError, ipaddress.AddressValueError) as error:
            raise RecoveryError(f'No se pudo obtener la IP aislada de {name}.') from error
        return str(address)

    def run_image(self, image: str, entrypoint: str, args: list[str], label: str) -> str:
        proc = run(
            [
                'docker', 'run', '--rm', '--pull', 'never',
                '--network', self.network,
                '--label', f'dev-recovery.rehearsal={self.id}',
                '--env-file', self.env_file,
                '--entrypoint', entrypoint,
                image,
                *args,
            ]
        )
        log(f'ensayo {label}: ok')
        return proc.stdout

    def start_api(self, role: str, image: str) -> str:
        name = f'api-{role}-{self.id}'
        run(
            [
                'docker', 'run', '-d', '--name', name, '--pull', 'never',
                '--network', self.network,
                '--label', f'dev-recovery.rehearsal={self.id}',
                '--env-file', self.env_file,
                '--entrypoint', 'node',
                image, 'dist/main.js',
            ]
        )
        self.add_container(name)
        base = f'http://{self.container_ip(name)}:3000'
        try:
            wait_http_json(
                f'{base}/health/ready',
                90,
                lambda payload: isinstance(payload, dict)
                and payload.get('status') == 'ok'
                and payload.get('database') == 'ok'
                and payload.get('cerbos') == 'ok',
            )
        except RecoveryError:
            logs = run(['docker', 'logs', '--tail', '80', name], check=False)
            detail = (logs.stdout + logs.stderr)[-2500:]
            raise RecoveryError(f'La API {name} no quedó lista.\n{detail}')
        log(f'ensayo {name}: health/ready ok')
        return base

    def login(self, base: str, email: str, password: str) -> tuple[str, str]:
        status, payload = http_json(
            base,
            'POST',
            '/api/v1/auth/login',
            body={'email': email, 'password': password, 'client': 'mobile'},
        )
        assert_http(status == 200 and isinstance(payload, dict), f'login falló en {base}', payload)
        token = payload.get('accessToken')
        user = payload.get('user') or {}
        user_id = user.get('id') if isinstance(user, dict) else None
        assert_http(isinstance(token, str) and token, 'login sin accessToken', payload)
        return token, str(user_id or '')

    def probe_api(self, base: str, label: str, *, cash_ops: bool) -> list[str]:
        checks: list[str] = []
        admin_token, admin_id = self.login(base, SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD)
        assert_http(bool(admin_id), f'admin sin ID en {label}')
        status, payload = http_json(base, 'GET', '/api/v1/auth/me', token=admin_token)
        assert_http(status == 200, f'/auth/me falló en {label}', payload)
        status, payload = http_json(base, 'GET', '/api/v1/auth/me/permissions', token=admin_token)
        assert_http(status == 200, f'/permissions falló en {label}', payload)
        status, payload = http_json(base, 'GET', '/api/v1/admin/plans', token=admin_token)
        assert_http(status == 200, f'permisos Cerbos fallaron en {label}', payload)
        checks.extend([f'{label}:login', f'{label}:permisos', f'{label}:cerbos'])

        if cash_ops:
            suffix = f'{self.id}-{random.randint(1000, 9999)}'
            owner_email = f'rehearsal-owner-{suffix}@example.test'
            status, payload = http_json(
                base,
                'POST',
                '/api/v1/auth/register',
                body={
                    'email': owner_email,
                    'password': OWNER_PASSWORD,
                    'firstName': 'Rehearsal',
                    'lastName': 'Owner',
                    'nationalId': str(1_000_000_000 + random.randint(0, 899_999_999)),
                    'residenceAddress': 'Calle 1 #2-3',
                    'residenceCity': 'Bogotá',
                    'residenceCountry': 'CO',
                    'residenceCityCode': '11001',
                    'birthDate': '1992-03-15',
                    'sex': 'masculino',
                },
            )
            assert_http(status == 201, f'registro falló en {label}', payload)
            dev = payload.get('dev') if isinstance(payload, dict) else None
            verification = dev.get('verificationToken') if isinstance(dev, dict) else None
            assert_http(isinstance(verification, str), 'registro sin token de verificación', payload)
            status, payload = http_json(
                base, 'POST', '/api/v1/auth/verify-email', body={'token': verification}
            )
            assert_http(status == 200, f'verificación falló en {label}', payload)
            owner_token, owner_id = self.login(base, owner_email, OWNER_PASSWORD)
            slug = f'rehearsal-{suffix}'
            status, payload = http_json(
                base,
                'POST',
                '/api/v1/admin/establishments',
                token=admin_token,
                body={
                    'name': 'Sede Rehearsal',
                    'slug': slug,
                    'address': 'Calle 1 #2-3',
                    'city': 'Bogotá',
                    'contactEmail': 'contacto@example.test',
                    'contactPhone': '+57 601 555 0101',
                    'sport': 'futbol',
                    'timezone': 'America/Bogota',
                    'currency': 'COP',
                    'transferKey': 'llave-rehearsal-2026',
                    'ownerUserId': owner_id,
                },
            )
            assert_http(status == 201, f'alta de sede falló en {label}', payload)
            establishment_id = payload.get('id') if isinstance(payload, dict) else None
            assert_http(isinstance(establishment_id, str), 'alta sin sede', payload)
            owner_token, owner_id = self.login(base, owner_email, OWNER_PASSWORD)
            local_tz = timezone(timedelta(hours=-5))
            date = (datetime.now(timezone.utc).astimezone(local_tz) + timedelta(days=3)).strftime('%Y-%m-%d')
            status, payload = http_json(
                base,
                'POST',
                f'/api/v1/establishments/{establishment_id}/shifts',
                token=owner_token,
                body={
                    'date': date,
                    'startTime': '10:00',
                    'endTime': '12:00',
                    'responsibleUserId': owner_id,
                    'openingCashMinor': 50_000,
                },
            )
            assert_http(status == 201, f'apertura de caja falló en {label}', payload)
            shift = payload if isinstance(payload, dict) else {}
            shift_id = shift.get('id')
            assert_http(isinstance(shift_id, str), 'apertura sin turno', payload)
            version = shift.get('openingVersion')
            assert_http(isinstance(version, int), 'turno sin openingVersion', payload)
            status, payload = http_json(
                base,
                'POST',
                f'/api/v1/establishments/{establishment_id}/shifts/{shift_id}/withdrawals',
                token=owner_token,
                headers={'Idempotency-Key': str(uuid.uuid4())},
                body={
                    'openingVersion': version,
                    'amountMinor': 10_000,
                    'withdrawnByName': 'Rehearsal',
                },
            )
            assert_http(status == 201, f'retiro de caja falló en {label}', payload)
            status, payload = http_json(
                base,
                'GET',
                f'/api/v1/establishments/{establishment_id}/shifts/{shift_id}',
                token=owner_token,
            )
            assert_http(status == 200 and isinstance(payload, dict), f'lectura de turno falló en {label}', payload)
            withdrawn = int(payload.get('withdrawalsTotalMinor', 0))
            sales = int(payload.get('cashSalesMinor', 0))
            observed_version = int(payload.get('openingVersion', version))
            expected_cash = 50_000 + sales - withdrawn
            assert_http(expected_cash >= 0, 'efectivo esperado negativo', payload)
            status, payload = http_json(
                base,
                'POST',
                f'/api/v1/establishments/{establishment_id}/shifts/{shift_id}/close',
                token=owner_token,
                body={
                    'openingVersion': observed_version,
                    'withdrawalsTotalMinor': str(withdrawn),
                    'cashSalesMinor': str(sales),
                    'countedCashMinor': expected_cash,
                },
            )
            assert_http(status == 200, f'cierre de caja falló en {label}', payload)
            status, payload = http_json(
                base,
                'GET',
                f'/api/v1/establishments/{establishment_id}/shifts/{shift_id}',
                token=owner_token,
            )
            assert_http(
                status == 200 and isinstance(payload, dict) and payload.get('status') == 'closed',
                f'el turno no quedó cerrado en {label}',
                payload,
            )
            checks.extend([f'{label}:caja_apertura', f'{label}:caja_retiro', f'{label}:caja_cierre'])
        return checks

    def execute(self) -> dict[str, object]:
        policies = self.repo / 'cerbos' / 'policies'
        if not policies.is_dir() or not any(policies.glob('*.yaml')):
            raise RecoveryError('No se encontraron políticas Cerbos para el ensayo aislado.')
        self.tmp = tempfile.TemporaryDirectory(prefix='dev-recovery-rehearsal-')
        tmp_path = Path(self.tmp.name)
        cerbos_config = tmp_path / 'cerbos.yaml'
        cerbos_config.write_text(
            'server:\n'
            '  httpListenAddr: "0.0.0.0:3592"\n'
            '  grpcListenAddr: "0.0.0.0:3593"\n'
            'storage:\n'
            '  driver: "disk"\n'
            '  disk:\n'
            '    directory: "/policies"\n'
            '    watchForChanges: false\n'
            'audit:\n'
            '  enabled: false\n'
            'telemetry:\n'
            '  disabled: true\n',
            encoding='utf-8',
        )
        self.write_env_file()
        try:
            run([
                'docker', 'network', 'create', '--internal',
                '--label', f'dev-recovery.rehearsal={self.id}',
                self.network,
            ])
            self.network_created = True
            run([
                'docker', 'run', '-d', '--name', self.db_name, '--pull', 'never',
                '--network', self.network,
                '--label', f'dev-recovery.rehearsal={self.id}',
                '-e', 'POSTGRES_USER=rehearsal',
                '-e', 'POSTGRES_PASSWORD=rehearsal',
                '-e', 'POSTGRES_DB=rehearsal',
                self.pg_image,
            ])
            self.add_container(self.db_name)
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                if run(
                    ['docker', 'exec', self.db_name, 'pg_isready', '-U', 'rehearsal', '-d', 'rehearsal'],
                    check=False,
                ).returncode == 0:
                    break
                time.sleep(1)
            else:
                raise RecoveryError('PostgreSQL del ensayo no quedó listo.')
            log('ensayo: PostgreSQL aislado listo')

            run([
                'docker', 'run', '-d', '--name', self.pdp_name, '--pull', 'never',
                '--network', self.network,
                '--label', f'dev-recovery.rehearsal={self.id}',
                '-v', f'{policies}:/policies:ro',
                '-v', f'{cerbos_config}:/config.yaml:ro',
                self.cerbos_image,
                'server', '--config=/config.yaml',
            ])
            self.add_container(self.pdp_name)
            wait_http_json(
                f'http://{self.container_ip(self.pdp_name)}:3592/_cerbos/health',
                45,
                lambda _payload: True,
            )
            log('ensayo: Cerbos aislado listo')

            # Migración real desde el esquema anterior hasta el objetivo.
            self.run_image(self.reserve_image, 'npm', ['run', 'db:deploy'], 'migración esquema origen')
            self.run_image(self.candidate_image, 'npm', ['run', 'db:deploy'], 'migración esquema objetivo')
            self.run_image(self.candidate_image, 'npm', ['run', 'authz:reconcile'], 'permisos candidata')
            authz_check = self.run_image(self.candidate_image, 'npm', ['run', 'authz:check'], 'verificación permisos candidata')
            assert_http(
                'AUTHZ_SHIFT_GRANTS_VERIFIED' in authz_check.splitlines(),
                'authz:check de la candidata no verificó los permisos de caja.',
            )
            self.run_image(self.candidate_image, 'npm', ['run', 'db:seed'], 'seed de la base aislada')
            self.run_image(
                self.candidate_image,
                'bash',
                ['scripts/ci/check-migration-drift.sh'],
                'deriva de migraciones candidata',
            )
            self.run_image(self.reserve_image, 'npm', ['run', 'authz:reconcile'], 'reconciliación reserva')
            reserve_check = self.run_image(self.reserve_image, 'npm', ['run', 'authz:check'], 'verificación permisos reserva')
            assert_http(
                'AUTHZ_SHIFT_GRANTS_VERIFIED' in reserve_check.splitlines(),
                'authz:check de la reserva no verificó los permisos sobre el esquema objetivo.',
            )

            reserve_base = self.start_api('reserva', self.reserve_image)
            candidate_base = self.start_api('candidata', self.candidate_image)
            checks = self.probe_api(reserve_base, 'reserva', cash_ops=True)
            checks.extend(self.probe_api(candidate_base, 'candidata', cash_ops=False))
            self.summary = {
                'rehearsal': 'passed',
                'checks': checks,
                'postgres_image': self.pg_image,
                'cerbos_image': self.cerbos_image,
                'reserve_image': self.reserve_image,
                'candidate_image': self.candidate_image,
            }
            return self.summary
        finally:
            self.cleanup()


def rehearse(
    repo: Path,
    root: Path,
    reserve_image: str,
    candidate_image: str,
) -> dict[str, object]:
    rehearsal = Rehearsal(repo, root, reserve_image, candidate_image)
    try:
        return rehearsal.execute()
    except RecoveryError:
        raise
    except Exception as error:  # noqa: BLE001 - el ensayo falla cerrado
        raise RecoveryError(f'El ensayo aislado falló: {error}') from error


def prepare(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    repo = Path(args.repo).resolve()
    mode = args.mode
    candidate = image_id(args.candidate)
    candidate_schema = pair_schema(repo, root, candidate)
    check_reader(repo, root, candidate)
    check_command = 'check-api' if mode == 'api' else 'check'

    manifest = read_manifest(root, mode)
    active_api = image_id(args.active_api) if args.active_api else None
    active_schema = (
        pair_schema(repo, root, active_api)
        if active_api and image_exists(active_api)
        else None
    )

    if manifest is not None and manifest[2] == candidate_schema:
        run(['bash', str(pair_script(repo)), check_command, candidate], cwd=root)
        changed = '1' if not active_schema or active_schema != candidate_schema else '0'
        write_plan(
            root,
            {
                'MODE': mode,
                'SCHEMA_CHANGED': changed,
                'TARGET_SCHEMA': candidate_schema,
                'SOURCE_SCHEMA': active_schema or candidate_schema,
                'RESERVE_API': manifest[0],
                'REHEARSAL': 'reused',
            },
        )
        log(f'pareja existente reutilizada sin ensayo (esquema {candidate_schema[:12]})')
        return 0

    if manifest is None:
        raise RecoveryError(
            'No existe manifiesto de pareja de emergencia probado; usa la ruta manual estricta.'
        )
    if not active_api or not active_schema:
        raise RecoveryError(
            'No se identificó la última API estable activa para reutilizarla como reserva; '
            'usa la ruta manual estricta.'
        )
    if active_api == candidate:
        raise RecoveryError('La última API estable coincide con la candidata; no hay reserva distinta.')
    check_reader(repo, root, active_api)
    if manifest[2] != active_schema:
        raise RecoveryError(
            'El hash del manifiesto no coincide con la última API estable activa; estado ambiguo, '
            'usa la ruta manual estricta.'
        )
    if active_schema == candidate_schema:
        raise RecoveryError(
            'El manifiesto y la candidata tienen esquemas distintos pero la API estable coincide; '
            'usa la ruta manual estricta.'
        )
    verify_reviewed_expansion(repo, active_schema, candidate_schema)
    log(
        'expansión revisada autorizada '
        f'{active_schema[:12]} -> {candidate_schema[:12]}; iniciando ensayo aislado'
    )
    summary = rehearse(repo, root, active_api, candidate)
    evidence = {
        'mode': mode,
        'reserve_api': active_api,
        'source_schema': active_schema,
        'target_schema': candidate_schema,
        'reviewed_from': active_schema,
        'reviewed_to': candidate_schema,
        'tested_candidate': candidate,
        'rehearsal': 'passed',
        'checks': summary.get('checks', []),
        'recorded_at': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'commit': args.commit or '',
    }
    path = evidence_path(root, mode, active_api, candidate_schema)
    manifest_path = root / manifest_name(mode)
    plan_path = root / PLAN_FILE
    routes_path = root / '.shift-site-routes'
    manifest_before = snapshot_path(manifest_path)
    plan_before = snapshot_path(plan_path)
    evidence_before = snapshot_path(path)
    routes_before = snapshot_path(routes_path)
    try:
        atomic_write(path, json.dumps(evidence, indent=2, sort_keys=True) + '\n')
        write_plan(
            root,
            {
                'MODE': mode,
                'SCHEMA_CHANGED': '1',
                'TARGET_SCHEMA': candidate_schema,
                'SOURCE_SCHEMA': active_schema,
                'RESERVE_API': active_api,
                'REHEARSAL': 'passed',
            },
        )
        env = os.environ.copy()
        env['SHIFT_RECOVERY_TARGET_SCHEMA'] = candidate_schema
        pin_command = ['pin-api', active_api] if mode == 'api' else ['pin', active_api, manifest[1]]
        run(['bash', str(pair_script(repo)), *pin_command], cwd=root, env=env)
        run(['bash', str(pair_script(repo)), check_command, candidate], cwd=root)
    except Exception as error:
        restore_path(path, evidence_before)
        restore_path(routes_path, routes_before)
        restore_path(plan_path, plan_before)
        restore_path(manifest_path, manifest_before)
        if isinstance(error, RecoveryError):
            raise
        raise RecoveryError(
            f'La preparación falló y se restauró el estado previo: {error}'
        ) from error
    log('ensayo superado, evidencia registrada, entorno verificado y manifiesto fijado atómicamente')
    return 0


def guard(args: argparse.Namespace) -> int:
    root = Path(args.root).resolve()
    plan_path = root / PLAN_FILE
    plan: dict[str, str] = {}
    if plan_path.exists():
        for line in plan_path.read_text(encoding='utf-8').splitlines():
            if '=' in line:
                key, value = line.split('=', 1)
                plan[key] = value
    if plan.get('SCHEMA_CHANGED') != '1':
        log('sin cambio de esquema: no se repite copia ni comprobación de turnos')
        return 0

    query = (
        'export PGPASSWORD="${POSTGRES_PASSWORD:-}"\n'
        'psql -X -v ON_ERROR_STOP=1 -At '
        '-U "${POSTGRES_USER:-postgres}" '
        '-d "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}"\n'
    )

    def psql_scalar(sql: str) -> str:
        proc = run(
            ['docker', 'compose', 'exec', '-T', 'db', 'sh', '-ec', query],
            cwd=root,
            input_text=sql,
        )
        lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
        if not lines:
            raise RecoveryError('La consulta de turnos no devolvió resultado.')
        return lines[-1]

    table_exists = psql_scalar("SELECT to_regclass('public.shifts') IS NOT NULL;\n")
    if table_exists == 'f':
        log('tabla shifts ausente: se asume 0 turnos abiertos')
        open_shifts = '0'
    elif table_exists == 't':
        open_shifts = psql_scalar("SELECT count(*) FROM public.shifts WHERE status = 'open';\n")
    else:
        raise RecoveryError(
            f'No se pudo comprobar la existencia de public.shifts: {table_exists}'
        )
    if open_shifts != '0':
        raise RecoveryError(
            'Hay turnos abiertos o no se pudo comprobar: la migración requiere 0 turnos abiertos.\n'
            + open_shifts
        )
    log('turnos abiertos: 0')

    backup_dir = root / BACKUP_DIR
    backup_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(backup_dir, 0o700)
    final = backup_dir / f'pre-migration-{args.run_id}.dump'
    if final.exists():
        raise RecoveryError(f'Ya existe la copia {final.name}; no se sobrescribe.')
    dump_sh = (
        'set -eu\n'
        'export PGPASSWORD="${POSTGRES_PASSWORD:-}"\n'
        'pg_dump -U "${POSTGRES_USER:-postgres}" '
        '-d "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}" '
        '--format=custom --no-password\n'
    )
    fd, tmp_name = tempfile.mkstemp(prefix='.pre-migration-', dir=str(backup_dir))
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'wb') as handle:
            proc = subprocess.run(
                ['docker', 'compose', 'exec', '-T', 'db', 'sh', '-ec', dump_sh],
                cwd=str(root),
                stdin=subprocess.DEVNULL,
                stdout=handle,
                stderr=subprocess.PIPE,
            )
            handle.flush()
            os.fsync(handle.fileno())
        if proc.returncode != 0:
            detail = proc.stderr.decode('utf-8', 'replace')[-1200:]
            raise RecoveryError(f'No se pudo crear la copia previa a la migración.\n{detail}')
        size = os.path.getsize(tmp_name)
        with open(tmp_name, 'rb') as handle:
            magic = handle.read(5)
        if size == 0 or magic != b'PGDMP':
            raise RecoveryError('La copia previa no es un pg_dump custom válido.')
        os.replace(tmp_name, final)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
    digest = hashlib.sha256(final.read_bytes()).hexdigest()
    atomic_write(Path(f'{final}.sha256'), f'{digest}  {final.name}\n')
    log(f'copia previa creada: {BACKUP_DIR}/{final.name} (sha256 {digest[:12]})')
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    prep = sub.add_parser('prepare', help='Prepara y fija la pareja de emergencia')
    prep.add_argument('--root', required=True, help='DEPLOY_PATH')
    prep.add_argument('--repo', required=True, help='árbol api desplegado')
    prep.add_argument('--mode', choices=['pair', 'api'], required=True)
    prep.add_argument('--candidate', required=True, help='ID de imagen candidata')
    prep.add_argument('--active-api', help='ID de la última API estable activa')
    prep.add_argument('--commit', help='SHA de Git del despliegue')
    prep.set_defaults(func=prepare)
    pre = sub.add_parser('guard', help='Copia previa y comprobación de turnos antes de migrar')
    pre.add_argument('--root', required=True, help='DEPLOY_PATH')
    pre.add_argument('--run-id', required=True)
    pre.set_defaults(func=guard)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        return args.func(args)
    except RecoveryError as error:
        print(f'::error::{error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
