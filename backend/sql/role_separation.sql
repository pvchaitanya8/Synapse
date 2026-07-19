-- =============================================================================
-- Synapse Role Separation for Railway Production
-- =============================================================================
-- Execute these commands in the Railway PostgreSQL console as the default
-- postgres superuser.  This creates a restricted DML-only role for the
-- application runtime, ensuring RLS cannot be bypassed.
--
-- After running, update your .env:
--   DATABASE_URL=postgresql://synapse_api:<password>@<host>:<port>/<db>
-- =============================================================================

-- 1. Create the restricted API role
CREATE ROLE synapse_api WITH LOGIN PASSWORD 'CHANGE_ME_TO_A_SECURE_PASSWORD';

-- 2. Grant connection
GRANT CONNECT ON DATABASE railway TO synapse_api;

-- 3. Grant schema usage
GRANT USAGE ON SCHEMA public TO synapse_api;

-- 4. Grant DML privileges on all existing tables
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO synapse_api;

-- 5. Grant usage on all sequences (needed for serial/identity columns)
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO synapse_api;

-- 6. Set defaults so FUTURE tables also get these grants automatically
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO synapse_api;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO synapse_api;

-- 7. Verify (optional)
-- SELECT rolname, rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname IN ('synapse_app', 'synapse_api');
