CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION auth;
ALTER ROLE auth SET search_path = auth, public;
DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres NOLOGIN; END IF; END $$;
