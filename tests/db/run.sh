#!/bin/sh
# Runs the database tests against a throwaway local PostgreSQL database.
#   PGHOST=/tmp/pg PGPORT=54329 PGUSER=postgres sh tests/db/run.sh
set -e
cd "$(dirname "$0")/../.."
psql -q -c "DROP DATABASE IF EXISTS tatu_test" -c "CREATE DATABASE tatu_test"
psql -q -d tatu_test -v ON_ERROR_STOP=1 -f tests/db/supabase-stub.sql $(ls supabase/migrations/*.sql | sed 's/^/-f /') -f tests/db/flow.test.sql
