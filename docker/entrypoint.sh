#!/bin/sh
set -eu
umask 077
case "$1" in
    init|add|passwd)
        exec python members.py "$@"
        ;;
    serve)
        if [ ! -s "$FLOW_STATE/account.json" ]; then
            echo "Create the first account in an empty volume with: docker compose run --rm web init admin" >&2
            exit 1
        fi
        python -I -B check_runtime.py
        exec gunicorn --no-control-socket --bind 0.0.0.0:9118 --workers 1 --threads 6 --timeout 300 --limit-request-line 4096 app:app
        ;;
    *)
        exec "$@"
        ;;
esac
