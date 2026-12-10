#!/bin/bash
set -a
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    ''|\#*) continue ;;
  esac
  key=${line%%=*}
  val=${line#*=}
  export "$key=$val"
done < /root/top-fleet-trips/backend/.env
set +a
export PYTHONPATH=/root/top-fleet-trips/backend
exec /usr/bin/python3 -m uvicorn app.main:app --host 0.0.0.0 --port 8004
