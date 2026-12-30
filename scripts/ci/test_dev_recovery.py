#!/usr/bin/env python3
"""Pruebas unitarias de la preparación automática de recuperación DEV."""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import stat
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('dev_recovery', ROOT / 'scripts/ops/dev_recovery.py')
assert SPEC and SPEC.loader
dev_recovery = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dev_recovery)


class ExpansionGateTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        (self.repo / 'scripts/ops').mkdir(parents=True)

    def write_expansions(self, text: str) -> None:
        (self.repo / dev_recovery.EXPANSIONS_FILE).write_text(text, encoding='utf-8')

    def test_accepts_exact_reviewed_pair(self) -> None:
        source = 'a' * 64
        target = 'b' * 64
        self.write_expansions(f'# comentario\n{source} {target}  # revisión 123\n')
        self.assertEqual(dev_recovery.load_expansions(self.repo), {(source, target)})
        dev_recovery.verify_reviewed_expansion(self.repo, source, target)

    def test_rejects_missing_or_reversed_transition(self) -> None:
        source = 'a' * 64
        target = 'b' * 64
        self.write_expansions(f'{source} {target}\n')
        with self.assertRaises(dev_recovery.RecoveryError):
            dev_recovery.verify_reviewed_expansion(self.repo, target, source)
        with self.assertRaises(dev_recovery.RecoveryError):
            dev_recovery.verify_reviewed_expansion(self.repo, source, 'c' * 64)

    def test_rejects_malformed_line(self) -> None:
        self.write_expansions('no-es-un-hash tampoco\n')
        with self.assertRaises(dev_recovery.RecoveryError):
            dev_recovery.load_expansions(self.repo)


class GuardTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.root = base / 'deploy'
        self.root.mkdir()
        self.bin = base / 'bin'
        self.bin.mkdir()
        self.log = base / 'docker.log'
        fake_docker = self.bin / 'docker'
        fake_docker.write_text(
            textwrap.dedent(
                f"""\
                #!/usr/bin/env bash
                set -euo pipefail
                cmd=$(printf '%s' "$*" | tr '\\n' ' ')
                printf '%s|stdin=%s\\n' "$cmd" "$(readlink /proc/self/fd/0 2>/dev/null || echo desconocido)" >> {self.log}
                if [ "$1" = compose ] && [ "$2" = exec ]; then
                  script="$7"
                  case "$script" in
                    *psql*)
                      sql=$(cat | tr '\\n' ' ')
                      printf 'SQL|%s\\n' "$sql" >> {self.log}
                      if [ "${{FAKE_PSQL_FAIL:-0}}" = 1 ]; then
                        echo 'psql: connection refused' >&2
                        exit 1
                      fi
                      if [[ "$sql" == *to_regclass* ]]; then
                        printf '%s\\n' "${{FAKE_SHIFTS_TABLE:-t}}"
                      else
                        printf '%s\\n' "${{FAKE_OPEN_SHIFTS:-0}}"
                      fi
                      ;;
                    *pg_dump*)
                      cat >/dev/null
                      if [ "${{FAKE_DUMP_FAIL:-0}}" = 1 ]; then
                        echo 'pg_dump: fallo simulado' >&2
                        exit 1
                      fi
                      printf 'PGDMPsimulado'
                      ;;
                    *) echo "comando inesperado" >&2; exit 2 ;;
                  esac
                  exit 0
                fi
                echo "docker inesperado: $*" >&2
                exit 2
                """
            ),
            encoding='utf-8',
        )
        os.chmod(fake_docker, 0o755)
        self.env = os.environ.copy()
        self.env['PATH'] = f"{self.bin}:{self.env['PATH']}"
        self.write_plan('SCHEMA_CHANGED=1')

    def write_plan(self, body: str) -> None:
        (self.root / dev_recovery.PLAN_FILE).write_text(body + '\n', encoding='utf-8')

    def guard(self, run_id: str = 'run-1') -> None:
        previous = os.environ.copy()
        try:
            os.environ.update(self.env)
            dev_recovery.guard(argparse.Namespace(root=str(self.root), run_id=run_id))
        finally:
            os.environ.clear()
            os.environ.update(previous)

    def test_schema_change_checks_shifts_and_creates_verified_backup(self) -> None:
        self.guard()
        backup = self.root / dev_recovery.BACKUP_DIR / 'pre-migration-run-1.dump'
        self.assertTrue(backup.exists())
        self.assertEqual(backup.read_bytes()[:5], b'PGDMP')
        self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)
        sidecar = Path(f'{backup}.sha256').read_text(encoding='utf-8').split()
        self.assertEqual(sidecar[0], hashlib.sha256(backup.read_bytes()).hexdigest())
        log_text = self.log.read_text(encoding='utf-8')
        self.assertIn('to_regclass', log_text)
        self.assertIn('count(*)', log_text)
        pg_line = next(line for line in log_text.splitlines() if 'pg_dump' in line)
        self.assertIn('stdin=/dev/null', pg_line)

    def test_missing_shifts_table_skips_count_but_creates_backup(self) -> None:
        os.environ['FAKE_SHIFTS_TABLE'] = 'f'
        try:
            self.guard()
        finally:
            os.environ.pop('FAKE_SHIFTS_TABLE', None)
        backup = self.root / dev_recovery.BACKUP_DIR / 'pre-migration-run-1.dump'
        self.assertTrue(backup.exists())
        log_text = self.log.read_text(encoding='utf-8')
        self.assertIn('to_regclass', log_text)
        self.assertNotIn('count(*)', log_text)

    def test_database_error_is_propagated_and_aborts_before_backup(self) -> None:
        os.environ['FAKE_PSQL_FAIL'] = '1'
        try:
            with self.assertRaises(dev_recovery.RecoveryError) as error:
                self.guard()
        finally:
            os.environ.pop('FAKE_PSQL_FAIL', None)
        self.assertIn('connection refused', str(error.exception))
        backup_dir = self.root / dev_recovery.BACKUP_DIR
        self.assertFalse(backup_dir.exists() and any(backup_dir.iterdir()))

    def test_open_shifts_abort_before_backup(self) -> None:
        os.environ['FAKE_OPEN_SHIFTS'] = '1'
        try:
            with self.assertRaises(dev_recovery.RecoveryError) as error:
                self.guard()
        finally:
            os.environ.pop('FAKE_OPEN_SHIFTS', None)
        self.assertIn('turnos abiertos', str(error.exception))
        backup_dir = self.root / dev_recovery.BACKUP_DIR
        self.assertFalse(backup_dir.exists() and any(backup_dir.glob('*.dump')))

    def test_dump_failure_leaves_no_partial_backup(self) -> None:
        os.environ['FAKE_DUMP_FAIL'] = '1'
        try:
            with self.assertRaises(dev_recovery.RecoveryError):
                self.guard()
        finally:
            os.environ.pop('FAKE_DUMP_FAIL', None)
        backup_dir = self.root / dev_recovery.BACKUP_DIR
        self.assertFalse(backup_dir.exists() and any(backup_dir.iterdir()))

    def test_unchanged_schema_skips_backup_and_shift_query(self) -> None:
        self.write_plan('SCHEMA_CHANGED=0')
        self.guard()
        self.assertFalse(self.log.exists())


class PrepareTest(unittest.TestCase):
    source = 'a' * 64
    target = 'b' * 64
    active = 'sha256:' + '1' * 64
    candidate = 'sha256:' + '2' * 64
    site = 'sha256:' + '3' * 64

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.root = base / 'deploy'
        self.root.mkdir()
        self.repo = base / 'repo'
        ops = self.repo / 'scripts/ops'
        ops.mkdir(parents=True)
        pair = ops / 'shift-recovery-pair.sh'
        pair.write_text(
            textwrap.dedent(
                f"""\
                #!/usr/bin/env bash
                set -euo pipefail
                cmd=$1; shift
                if [ -n "${{FAKE_PAIR_LOG:-}}" ]; then printf '%s %s\\n' "$cmd" "$*" >> "$FAKE_PAIR_LOG"; fi
                case "$cmd" in
                  schema-id)
                    case "$1" in
                      {self.active}) printf '%s\\n' {self.source} ;;
                      {self.candidate}) printf '%s\\n' {self.target} ;;
                      *) exit 1 ;;
                    esac ;;
                  check-reader) printf '%s\\n' "$1" ;;
                  check|check-api) exit "${{FAKE_CHECK_RC:-0}}" ;;
                  pin|pin-api)
                    if [ "${{FAKE_PIN_RC:-0}}" = 1 ]; then exit 1; fi
                    if [ "$cmd" = pin ]; then
                      manifest=.shift-recovery-pair; api=$1; site=$2
                    else
                      manifest=.shift-recovery-api; api=$1; site=-
                    fi
                    printf '%s %s %s\\n' "$api" "$site" "${{SHIFT_RECOVERY_TARGET_SCHEMA:?}}" > "$manifest"
                    ;;
                  *) exit 2 ;;
                esac
                """
            ),
            encoding='utf-8',
        )
        os.chmod(pair, 0o755)
        bindir = base / 'bin'
        bindir.mkdir()
        docker = bindir / 'docker'
        docker.write_text(
            textwrap.dedent(
                f"""\
                #!/usr/bin/env bash
                set -euo pipefail
                [ "$1" = image ] && [ "$2" = inspect ] || exit 2
                ref="${{!#}}"
                case "$ref" in
                  {self.active}|{self.candidate}|{self.site}) printf '%s\\n' "$ref" ;;
                  *) exit 1 ;;
                esac
                """
            ),
            encoding='utf-8',
        )
        os.chmod(docker, 0o755)
        self.env = os.environ.copy()
        self.env['PATH'] = f"{bindir}:{self.env['PATH']}"
        self.pair_log = base / 'pair.log'
        self.env['FAKE_PAIR_LOG'] = str(self.pair_log)
        self.write_manifest(f'{self.active} {self.site} {self.source}\n')

    def write_manifest(self, body: str) -> None:
        (self.root / '.shift-recovery-pair').write_text(body, encoding='utf-8')

    def write_api_manifest(self, body: str) -> None:
        (self.root / '.shift-recovery-api').write_text(body, encoding='utf-8')

    def write_expansion(self) -> None:
        (self.repo / dev_recovery.EXPANSIONS_FILE).write_text(
            f'{self.source} {self.target}\n', encoding='utf-8'
        )

    def run_prepare(self, mode: str = 'pair') -> int:
        previous = os.environ.copy()
        try:
            os.environ.clear()
            os.environ.update(self.env)
            args = argparse.Namespace(
                root=str(self.root),
                repo=str(self.repo),
                mode=mode,
                candidate=self.candidate,
                active_api=self.active,
                commit='abc123',
            )
            return dev_recovery.prepare(args)
        finally:
            os.environ.clear()
            os.environ.update(previous)

    def test_hash_change_without_reviewed_expansion_aborts_before_rehearsal(self) -> None:
        from unittest import mock

        with mock.patch.object(
            dev_recovery, 'rehearse', side_effect=AssertionError('no debe ensayar')
        ):
            with self.assertRaises(dev_recovery.RecoveryError) as error:
                self.run_prepare()
        self.assertIn('no autorizado', str(error.exception))
        self.assertEqual(
            (self.root / '.shift-recovery-pair').read_text(encoding='utf-8'),
            f'{self.active} {self.site} {self.source}\n',
        )

    def test_hash_change_rehearsed_pins_target_and_links_evidence(self) -> None:
        from unittest import mock

        self.write_expansion()
        with mock.patch.object(
            dev_recovery, 'rehearse', return_value={'checks': ['reserva:caja_cierre']}
        ) as rehearsal:
            self.assertEqual(self.run_prepare(), 0)
        rehearsal.assert_called_once()
        manifest = (self.root / '.shift-recovery-pair').read_text(encoding='utf-8').split()
        self.assertEqual(manifest, [self.active, self.site, self.target])
        evidence = json.loads(
            dev_recovery.evidence_path(self.root, 'pair', self.active, self.target).read_text(
                encoding='utf-8'
            )
        )
        self.assertEqual(evidence['source_schema'], self.source)
        self.assertEqual(evidence['target_schema'], self.target)
        self.assertEqual(evidence['reserve_api'], self.active)
        self.assertEqual(evidence['reviewed_from'], self.source)
        self.assertEqual(evidence['rehearsal'], 'passed')
        plan = (self.root / dev_recovery.PLAN_FILE).read_text(encoding='utf-8')
        self.assertIn('SCHEMA_CHANGED=1', plan)
        self.assertIn('REHEARSAL=passed', plan)
        commands = [
            line.split()[0]
            for line in self.pair_log.read_text(encoding='utf-8').splitlines()
            if line.strip()
        ]
        self.assertIn('pin', commands)
        self.assertIn('check', commands)
        self.assertLess(commands.index('pin'), commands.index('check'))

    def test_api_only_expansion_runs_check_api(self) -> None:
        from unittest import mock

        self.write_api_manifest(f'{self.active} - {self.source}\n')
        self.write_expansion()
        with mock.patch.object(
            dev_recovery, 'rehearse', return_value={'checks': ['candidata:login']}
        ):
            self.assertEqual(self.run_prepare(mode='api'), 0)
        manifest = (self.root / '.shift-recovery-api').read_text(encoding='utf-8').split()
        self.assertEqual(manifest, [self.active, '-', self.target])
        commands = [
            line.split()[0]
            for line in self.pair_log.read_text(encoding='utf-8').splitlines()
            if line.strip()
        ]
        self.assertIn('pin-api', commands)
        self.assertIn('check-api', commands)
        self.assertLess(commands.index('pin-api'), commands.index('check-api'))

    def test_failed_expansion_check_restores_previous_state(self) -> None:
        from unittest import mock

        self.write_expansion()
        old_plan = 'MODE=pair\nSCHEMA_CHANGED=0\n'
        (self.root / dev_recovery.PLAN_FILE).write_text(old_plan, encoding='utf-8')
        evidence_path = dev_recovery.evidence_path(self.root, 'pair', self.active, self.target)
        evidence_path.parent.mkdir(parents=True, exist_ok=True)
        evidence_path.write_text('{"previous": true}\n', encoding='utf-8')
        routes_path = self.root / '.shift-site-routes'
        routes_path.write_text('{"previous": "routes"}\n', encoding='utf-8')
        self.env['FAKE_CHECK_RC'] = '1'
        with mock.patch.object(
            dev_recovery, 'rehearse', return_value={'checks': ['reserva:caja_cierre']}
        ):
            with self.assertRaises(dev_recovery.RecoveryError):
                self.run_prepare()
        self.assertEqual(
            (self.root / '.shift-recovery-pair').read_text(encoding='utf-8'),
            f'{self.active} {self.site} {self.source}\n',
        )
        self.assertEqual((self.root / dev_recovery.PLAN_FILE).read_text(encoding='utf-8'), old_plan)
        self.assertEqual(evidence_path.read_text(encoding='utf-8'), '{"previous": true}\n')
        self.assertEqual(routes_path.read_text(encoding='utf-8'), '{"previous": "routes"}\n')

    def test_failed_expansion_pin_removes_new_evidence_and_plan(self) -> None:
        from unittest import mock

        self.write_expansion()
        evidence_path = dev_recovery.evidence_path(self.root, 'pair', self.active, self.target)
        self.env['FAKE_PIN_RC'] = '1'
        with mock.patch.object(
            dev_recovery, 'rehearse', return_value={'checks': ['reserva:caja_cierre']}
        ):
            with self.assertRaises(dev_recovery.RecoveryError):
                self.run_prepare()
        self.assertEqual(
            (self.root / '.shift-recovery-pair').read_text(encoding='utf-8'),
            f'{self.active} {self.site} {self.source}\n',
        )
        self.assertFalse((self.root / dev_recovery.PLAN_FILE).exists())
        self.assertFalse(evidence_path.exists())

    def test_write_plan_failure_happens_before_pin_and_preserves_manifest(self) -> None:
        from unittest import mock

        self.write_expansion()
        old_plan = 'OLD=1\n'
        (self.root / dev_recovery.PLAN_FILE).write_text(old_plan, encoding='utf-8')
        with mock.patch.object(
            dev_recovery, 'rehearse', return_value={'checks': ['reserva:caja_cierre']}
        ), mock.patch.object(dev_recovery, 'write_plan', side_effect=OSError('disk full')):
            with self.assertRaises(dev_recovery.RecoveryError) as error:
                self.run_prepare()
        self.assertIn('disk full', str(error.exception))
        self.assertEqual(
            (self.root / '.shift-recovery-pair').read_text(encoding='utf-8'),
            f'{self.active} {self.site} {self.source}\n',
        )
        self.assertEqual((self.root / dev_recovery.PLAN_FILE).read_text(encoding='utf-8'), old_plan)
        commands = [
            line.split()[0]
            for line in self.pair_log.read_text(encoding='utf-8').splitlines()
            if line.strip()
        ]
        self.assertNotIn('pin', commands)

    def test_matching_manifest_uses_fast_path_without_rehearsal(self) -> None:
        from unittest import mock

        self.write_manifest(f'{self.active} {self.site} {self.target}\n')
        with mock.patch.object(
            dev_recovery, 'rehearse', side_effect=AssertionError('no debe ensayar')
        ):
            self.assertEqual(self.run_prepare(), 0)
        plan = (self.root / dev_recovery.PLAN_FILE).read_text(encoding='utf-8')
        self.assertIn('REHEARSAL=reused', plan)
        self.assertIn('TARGET_SCHEMA=' + self.target, plan)

    def test_failed_existing_check_preserves_manifest(self) -> None:
        from unittest import mock

        self.write_manifest(f'{self.active} {self.site} {self.target}\n')
        old = os.environ.get('FAKE_CHECK_RC')
        self.env['FAKE_CHECK_RC'] = '1'
        try:
            with self.assertRaises(dev_recovery.RecoveryError):
                self.run_prepare()
        finally:
            if old is None:
                self.env.pop('FAKE_CHECK_RC', None)
            else:
                self.env['FAKE_CHECK_RC'] = old
        self.assertEqual(
            (self.root / '.shift-recovery-pair').read_text(encoding='utf-8'),
            f'{self.active} {self.site} {self.target}\n',
        )


class RehearsalTest(unittest.TestCase):
    reserve = 'sha256:' + '4' * 64
    candidate = 'sha256:' + '5' * 64

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.root = base / 'root'
        self.root.mkdir()
        self.repo = base / 'repo'
        (self.repo / 'cerbos' / 'policies').mkdir(parents=True)
        (self.repo / 'cerbos' / 'policies' / 'policy.yaml').write_text('x: 1\n', encoding='utf-8')
        self.bindir = base / 'bin'
        self.bindir.mkdir()
        self.log = base / 'docker.log'
        docker = self.bindir / 'docker'
        docker.write_text(
            textwrap.dedent(
                f"""\
                #!/usr/bin/env bash
                set -euo pipefail
                printf '%s\\n' "$*" >> {self.log}
                case "${{1:-}}" in
                  network)
                    case "${{2:-}}" in
                      create)
                        [ "${{FAKE_NETWORK_CREATE_FAIL:-0}}" = 1 ] && exit 1
                        exit 0
                        ;;
                      inspect)
                        printf '%s\\n' "${{FAKE_NETWORK_LABEL:-}}"
                        ;;
                      rm)
                        exit 0
                        ;;
                    esac
                    ;;
                  inspect)
                    printf '%s\\n' "${{FAKE_CONTAINER_LABEL:-}}"
                    ;;
                  run)
                    [ "${{FAKE_RUN_FAIL:-0}}" = 1 ] && exit 1
                    echo fakecontainerid
                    ;;
                  rm)
                    exit 0
                    ;;
                  exec)
                    exit 0
                    ;;
                esac
                exit 0
                """
            ),
            encoding='utf-8',
        )
        os.chmod(docker, 0o755)
        self.prev_env = os.environ.copy()
        self.addCleanup(self.restore_env)
        os.environ['PATH'] = f"{self.bindir}:{os.environ['PATH']}"
        os.environ['DEV_RECOVERY_POSTGRES_IMAGE'] = 'postgres:test'
        os.environ['DEV_RECOVERY_CERBOS_IMAGE'] = 'cerbos:test'
        for key in ('FAKE_NETWORK_CREATE_FAIL', 'FAKE_NETWORK_LABEL',
                    'FAKE_CONTAINER_LABEL', 'FAKE_RUN_FAIL'):
            os.environ.pop(key, None)

    def restore_env(self) -> None:
        os.environ.clear()
        os.environ.update(self.prev_env)

    def set_env(self, **values: str) -> None:
        os.environ.update(values)

    def make_rehearsal(self) -> dev_recovery.Rehearsal:
        return dev_recovery.Rehearsal(self.repo, self.root, self.reserve, self.candidate)

    def read_log(self) -> str:
        return self.log.read_text(encoding='utf-8') if self.log.exists() else ''

    def test_start_api_uses_unique_name_and_skips_failed_container(self) -> None:
        rehearsal = self.make_rehearsal()
        self.set_env(FAKE_RUN_FAIL='1')
        with self.assertRaises(dev_recovery.RecoveryError):
            rehearsal.start_api('reserva', self.reserve)
        self.assertEqual(rehearsal.containers, [])
        log = self.read_log()
        self.assertIn(f'api-reserva-{rehearsal.id}', log)
        rehearsal.cleanup()
        log = self.read_log()
        self.assertNotIn('rm -f -v', log)
        self.assertNotIn('network rm', log)

    def test_start_api_registers_container_after_run_success(self) -> None:
        from unittest import mock

        rehearsal = self.make_rehearsal()
        with mock.patch.object(rehearsal, 'container_ip', return_value='10.0.0.5'), \
             mock.patch.object(dev_recovery, 'wait_http_json', return_value={'status': 'ok'}):
            base = rehearsal.start_api('candidata', self.candidate)
        self.assertEqual(base, 'http://10.0.0.5:3000')
        self.assertEqual(rehearsal.containers, [f'api-candidata-{rehearsal.id}'])

    def test_cleanup_only_removes_owned_recorded_resources(self) -> None:
        rehearsal = self.make_rehearsal()
        rehearsal.add_container('api-reserva-ajeno')
        rehearsal.network_created = True
        self.set_env(FAKE_CONTAINER_LABEL='otro-id', FAKE_NETWORK_LABEL='otro-id')
        rehearsal.cleanup()
        log = self.read_log()
        self.assertNotIn('rm -f -v', log)
        self.assertNotIn('network rm', log)
        self.assertEqual(rehearsal.containers, [])
        self.assertFalse(rehearsal.network_created)

        self.log.unlink()
        owned = f'api-reserva-{rehearsal.id}'
        rehearsal.add_container(owned)
        rehearsal.network_created = True
        self.set_env(FAKE_CONTAINER_LABEL=rehearsal.id, FAKE_NETWORK_LABEL=rehearsal.id)
        rehearsal.cleanup()
        log = self.read_log()
        self.assertIn(f'rm -f -v {owned}', log)
        self.assertIn(f'network rm {rehearsal.network}', log)

    def test_execute_does_not_remove_network_when_creation_fails(self) -> None:
        rehearsal = self.make_rehearsal()
        self.set_env(FAKE_NETWORK_CREATE_FAIL='1')
        with self.assertRaises(dev_recovery.RecoveryError):
            rehearsal.execute()
        log = self.read_log()
        self.assertIn('network create', log)
        self.assertNotIn('network rm', log)
        self.assertEqual(rehearsal.containers, [])
        self.assertFalse(rehearsal.network_created)


class EvidencePathTest(unittest.TestCase):
    def test_evidence_name_binds_mode_reserve_and_target(self) -> None:
        root = Path('/tmp/deploy')
        api = 'sha256:' + '1' * 64
        target = '2' * 64
        self.assertEqual(
            dev_recovery.evidence_path(root, 'pair', api, target),
            Path('/tmp/deploy/.shift-recovery-evidence/pair-' + '1' * 64 + '-' + target + '.json'),
        )


if __name__ == '__main__':
    unittest.main()
