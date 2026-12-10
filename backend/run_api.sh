#!/bin/bash
# Wrapper to ensure env vars are passed to Python

export FLEET_USERS="danat.yoh:$2b$12$gJT/5BY9fdBpnf0fN5CznOAGI81dMgcrSnc8jaoTMxzxLueWClQsC,alula.yem:123,barbra.sem:123,getnet.topwhaterethiopia.com:$2b$12$bt2EBcqFsH8hIuFkl5NMJOWf9hn79PKVeT/J2O7..VG8MKPE0tRUC,bilisuma.get:123,abebe.mel:123,ketoran.tam:123,daw.gel:123,ach.jif:123,minase.zew:123,eyuel.hib:123"
export MAYET_URL="https://mayetgps.com/"
export MAYET_USERNAME="top@mayet.com"
export MAYET_PASSWORD="***"
export DATABASE_URL="postgresql+asyncpg://testbed_user:testbed%40321@100.121.12.65:5432/TOP_2019"
export DB_QUERY_TIMEOUT_SECONDS="20"
export DB_CONNECT_TIMEOUT_SECONDS="8"
export ODOO_DATABASE_URL="postgresql+asyncpg://testbed_user:testbed%40321@100.121.12.65:5432/TOP_2019"
export FLEET_INSECURE_DEV="1"
export FLEET_AUTH_SECRET="***"
export REDIS_URL="redis://localhost:6379/0"

cd /root/top-fleet-trips/backend
exec /usr/bin/python3 -m uvicorn app.main:app --host 0.0.0.0 --port 8004