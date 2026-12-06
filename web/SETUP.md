# Local development and verification

Start in the `web/` directory. All paths and references to the repository root in this guide are relative to that directory.

Use Python 3.11 or 3.12, Node 22 or 24, npm, Git, and an isolated PostgreSQL 16 or 18 installation. The local verified Windows toolchain used Python 3.11 and Node 24. Run only with synthetic data and separate migration and runtime roles.

1. Create an empty database with a name beginning synapse_test_. Give a dedicated non-superuser migration login ownership of that database. In that isolated cluster, create the non-login synapse_api group with NOSUPERUSER, NOBYPASSRLS, NOCREATEDB and NOCREATEROLE. Grant only that group to the non-superuser runtime login. Revoke public database CONNECT and schema CREATE. Grant the runtime login CONNECT, without schema ownership. Create the two database URLs in process-local configuration. Avoid shell history containing role passwords.
2. From the repository root, run python -m venv .venv and activate it, then python -m pip install -r backend/requirements.txt. Provide DATABASE_URL for the runtime identity, MIGRATION_DATABASE_URL for the migration identity, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and an independent development JWT_SECRET_KEY. Disable dotenv autoload by setting PYTHON_DOTENV_DISABLED=1 and setting SYNAPSE_ENV_FILE to the empty string. Use GOOGLE values supplied by a synthetic fixture for tests. Test configuration must not point at a personal or service database.
3. Run python -m alembic -c alembic.ini upgrade head from backend/. Run python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 from the repository root for local liveness. The API binds loopback.
4. In desktop/, run npm ci, npm run typecheck, npm run lint and npm run dev. Open http://127.0.0.1:5173. Set WEB_ORIGIN to that exact value in the API environment. The development UI forwards relative /api requests to 127.0.0.1:8000. Completing local ordinary sign-in needs an appropriately registered preview client or the local evaluator fixture. Do not send an operator's personal credentials to the test provider.
5. For backend verification use the same isolated PostgreSQL targets as TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL. From the repository root run python -B -m pytest -q backend/tests/test_bootstrap_postgres.py backend/tests/test_onboarding.py backend/tests/test_browser_sessions.py backend/tests/test_databank_collections.py backend/tests/test_web_vault_roles.py. These tests contact PostgreSQL during session startup and write synthetic rows. The runtime must not have SUPERUSER or BYPASSRLS.
6. From desktop/ run npm test -- --maxWorkers=2 for the focused retained frontend tests. To build the browser distribution, run node desktop/scripts/qualify-build.mjs --web-release from the repository root. This writes a fresh manifest and production assets under ignored .pipeline-local paths, with source maps and external credentials omitted. The exact deployment boundary and live OAuth review are separate.

For the local real-browser evaluator rehearsal against the migrated disposable database, use a fresh test process, TEST_DATABASE_URL and TEST_MIGRATION_DATABASE_URL and Chromium from Playwright. Install it with npx playwright install chromium in desktop/. In the repository root create an empty subdirectory of .pipeline-local/fresh-install and set SYNAPSE_GUEST_BROWSER_OUTPUT to its absolute path. Set SYNAPSE_GUEST_BROWSER_BUILD to the absolute dist path emitted by the production build. Set SYNAPSE_LOCAL_EVALUATOR=1 and SYNAPSE_CONNECTED_BROWSER_JOURNEYS=1, then run python -B -m backend.tests.web_guest_browser. It starts a temporary same-origin server on loopback and replaces external identity traffic with fixture responses. Local release evidence does not demonstrate HTTPS or live identity-provider admission.

Do not configure Redis, object storage, AI or analytics providers for this lane. Use one test worker for Playwright and keep failure attachments local.

## Genuine private MCP in the synthetic evaluator

Use the pinned optional requirements from the repository root.

```powershell
python -m pip install -r backend/requirements.txt -c backend/constraints-web.txt -r backend/requirements-mcp.txt
python -B -m unittest backend.tests.test_synix_mcp_protocol backend.tests.test_openai_responses_protocol
```

Prepare the restricted disposable database from the setup above. For the browser lane, use `node desktop/scripts/qualify-build.mjs --web-release` to build the production browser assets, and set `SYNAPSE_GUEST_BROWSER_BUILD` to the resulting absolute dist path. Use a new child of `.pipeline-local/fresh-install` for `SYNAPSE_GUEST_BROWSER_OUTPUT`. Set `SYNAPSE_LOCAL_EVALUATOR=1`, `SYNAPSE_CONNECTED_BROWSER_JOURNEYS=1` and `SYNAPSE_CONNECTED_MCP=1` for the test process, then run `python -B -m backend.tests.web_guest_browser`. Model output and identity are simulated. The MCP client and a private request-local server exchange framed JSON-RPC. Use no paid provider key. This fixture selects both the Databank and Calendar journeys. The ledger checks apply only to a separately created synthetic evaluator database. Setup and roles are described in [AI decisions](AI_EXECUTION_DECISIONS.md).
