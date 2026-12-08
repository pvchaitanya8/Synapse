-- =============================================================================
-- Synapse restricted application privilege group
-- =============================================================================
-- Bootstrap only in an explicitly authorized database as a role administrator.
-- New installations use a NOLOGIN group, with separately provisioned runtime
-- credentials. This script never creates a shared password or changes an
-- existing login's credential/custody. Existing clusters require independent
-- role and membership verification before deployment.
--
-- Grant this group to the separately provisioned restricted runtime login.
-- Never grant runtime membership in the schema-owner/migration role.
-- =============================================================================

-- 1. Create the restricted privilege group (no credentials).
CREATE ROLE synapse_api NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- 2. Grant connection
DO $$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO synapse_api', current_database());
END;
$$;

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
