# Engineering instructions

Work from the supported Web scope and tests in this tree. Use Python with the existing locked runtime requirements, React and TypeScript with the npm lockfile, and PostgreSQL with separate restricted runtime and migration roles. Keep one local verification lane active at a time. Never run tests against an unknown database or with live accounts, external AI credentials or personal browser data.

Preserve App Lock, per-session protections, user-held draft keys, server-side current authority, scoped relations and reviewed durable changes. Exercise failure and recovery paths as well as successful behavior. Keep security and feature claims tied to executed tests. Browser-fixture results do not certify hosted, provider or native-device behavior.

Review publication and release effects separately. Keep secrets, private paths, production configuration, raw diagnostic evidence and personal information out of commits.
