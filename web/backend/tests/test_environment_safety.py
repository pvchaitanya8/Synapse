import pytest

from backend.tests.environment import (
    EXTERNAL_INTEGRATIONS, configure_test_environment, local_test_database, require_restricted_role,
)


@pytest.mark.parametrize("superuser,bypass_rls", [(True, False), (False, True), (True, True)])
def test_privileged_runtime_roles_are_rejected(superuser, bypass_rls):
    with pytest.raises(RuntimeError, match="without SUPERUSER or BYPASSRLS"):
        require_restricted_role(superuser=superuser, bypass_rls=bypass_rls)


def test_restricted_runtime_role_is_allowed():
    require_restricted_role(superuser=False, bypass_rls=False)


@pytest.mark.parametrize("url", [
    "", "postgresql+asyncpg://runner:placeholder-1@example.test/synapse_test",
    "postgresql+asyncpg://runner:secret@127.0.0.1/railway",
    "postgresql+asyncpg://runner:secret@127.0.0.1/synapse_test?host=production.example",
    "postgresql+asyncpg://runner:secret@127.0.0.1/synapse_test#private",
    "postgresql+asyncpg://runner:secret@127.0.0.1:invalid/synapse_test",
    "postgresql+asyncpg://runner:secret@127.0.0.1:65536/synapse_test",
    "postgresql+asyncpg://runner:secret@127.0.0.1:0/synapse_test",
    "postgresql+asyncpg://runner:secret@127.0.0.1/test/other",
    "postgresql+asyncpg://runner:secret@127.0.0.1/test%2Fother",
    "sqlite:///synapse_test", "postgresql+asyncpg://127.0.0.1/synapse_test",
])
def test_unsafe_database_is_rejected_without_disclosing_credentials(url):
    with pytest.raises(RuntimeError) as failure:
        local_test_database(url)
    assert "secret" not in str(failure.value)
    if url:
        assert url not in str(failure.value)


@pytest.mark.parametrize("url,target", [
    ("postgresql+asyncpg://runner:qa@127.0.0.1:55432/synapse_test", ("127.0.0.1", 55432, "synapse_test")),
    ("postgresql://runner:qa@localhost/synapse_test", ("localhost", 5432, "synapse_test")),
    ("postgresql+asyncpg://runner:qa@[::1]:55432/synapse_test_qa", ("::1", 55432, "synapse_test_qa")),
])
def test_local_database_coordinates_are_explicit(url, target):
    assert local_test_database(url) == target


@pytest.mark.parametrize("changes", [
    {}, {"TEST_DATABASE_URL": "postgresql://runner:placeholder-1@example.test/synapse_test"},
    {"TEST_DATABASE_URL": "postgresql://runner:qa@localhost/synapse_test",
     "TEST_MIGRATION_DATABASE_URL": "postgresql://owner:secret@localhost/other_test"},
])
def test_invalid_configuration_is_atomic(changes):
    environment = {"DATABASE_URL": "must-not-be-used", "GEMINI_API_KEY": "must-not-be-used", **changes}
    before = environment.copy()
    with pytest.raises(RuntimeError):
        configure_test_environment(environment)
    assert environment == before


def test_valid_configuration_clears_external_credentials_and_keeps_separate_migration_role():
    runtime = "postgresql+asyncpg://runner:qa@127.0.0.1:55432/synapse_test"
    migration = "postgresql+asyncpg://owner:qa@127.0.0.1:55432/synapse_test"
    environment = {"TEST_DATABASE_URL": runtime, "TEST_MIGRATION_DATABASE_URL": migration,
                   **{name: "must-not-be-used" for name in EXTERNAL_INTEGRATIONS}}
    configure_test_environment(environment)
    assert environment["DATABASE_URL"] == runtime
    assert environment["MIGRATION_DATABASE_URL"] == migration
    assert environment["LLM_MOCK_ENABLED"] == "true"
    assert environment["LANGCHAIN_TRACING_V2"] == environment["LANGSMITH_TRACING"] == "false"
    assert environment["GOOGLE_CLIENT_ID"] == environment["GOOGLE_CLIENT_SECRET"] == "local-test"
    assert environment['SYNAPSE_ENV_FILE'] == '' and environment['PYTHON_DOTENV_DISABLED'] == '1'
    assert all(environment[name] == "" for name in EXTERNAL_INTEGRATIONS)


def test_missing_migration_url_reuses_the_validated_local_target():
    environment = {"TEST_DATABASE_URL": "postgresql://runner:qa@localhost/synapse_test"}
    configure_test_environment(environment)
    assert environment["MIGRATION_DATABASE_URL"] == environment["DATABASE_URL"]


def test_application_settings_do_not_read_dotenv_in_the_owned_profile(monkeypatch, tmp_path):
    import importlib.util
    import sys
    from pathlib import Path
    from pydantic_settings.sources import DotEnvSettingsSource

    synthetic = tmp_path / 'synthetic.env'
    synthetic.write_text('UNUSED_SYNTHETIC_VALUE=never-read', encoding='utf-8')
    def reject_read(*_args, **_kwargs):
        raise AssertionError('Dotenv must not be read')
    monkeypatch.setattr(DotEnvSettingsSource, '_read_env_file', reject_read)
    monkeypatch.setenv('SYNAPSE_ENV_FILE', '')
    spec = importlib.util.spec_from_file_location('synthetic_settings_privacy',
        Path(__file__).resolve().parents[1] / 'config.py')
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, module)
    spec.loader.exec_module(module)
    assert module.settings.gemini_api_key == ''
    # Positive control: the same installed source trap catches an enabled file.
    with pytest.raises(AssertionError, match='Dotenv must not be read'):
        module.Settings(_env_file=synthetic)
    # Normal application import still selects .env by default. Test that branch
    # only in this synthetic directory; never open the repository's private file.
    monkeypatch.chdir(tmp_path)
    (tmp_path / '.env').write_text('UNUSED_SYNTHETIC_VALUE=never-read', encoding='utf-8')
    monkeypatch.delenv('SYNAPSE_ENV_FILE')
    default_spec = importlib.util.spec_from_file_location('synthetic_default_settings_privacy', spec.origin)
    default_module = importlib.util.module_from_spec(default_spec)
    monkeypatch.setitem(sys.modules, default_spec.name, default_module)
    with pytest.raises(AssertionError, match='Dotenv must not be read'):
        default_spec.loader.exec_module(default_module)


def test_legacy_load_dotenv_is_disabled_before_it_can_open_a_file(monkeypatch, tmp_path):
    from dotenv import load_dotenv
    from dotenv.main import DotEnv
    def reject_stream(*_args, **_kwargs):
        raise AssertionError('Dotenv stream must not open')
    monkeypatch.setattr(DotEnv, '_get_stream', reject_stream)
    monkeypatch.setenv('PYTHON_DOTENV_DISABLED', '1')
    assert load_dotenv(tmp_path / 'synthetic.env') is False
    monkeypatch.delenv('PYTHON_DOTENV_DISABLED')
    with pytest.raises(AssertionError, match='Dotenv stream must not open'):
        load_dotenv(tmp_path / 'synthetic.env')
