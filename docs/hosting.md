# Hosted setup

For container deployment, follow [Docker Compose](docker.md), including first login, offline installation and volume recovery. The instructions below cover a direct Linux installation.

Build the engines and static application as described in the [README](../README.md). The Linux service uses one Gunicorn worker with multiple threads. Some sessions and pending operations live in worker memory.

## Local account and service

Run these commands from the repository root in a dedicated development environment. Choose a new, private state directory and an empty input directory outside the checkout. The isolated NCF worker uses the system Python at `/usr/bin/python3`. It needs NumPy for non-identity matrices. Check the system interpreter separately from the service virtual environment.

```sh
umask 077
python3 -m venv .venv
.venv/bin/python -m pip install -r server/requirements.txt
/usr/bin/python3 -I -c 'import numpy'
npm run build:server
export FLOW_STATE="$HOME/.local/share/cytoglint/state"
export FLOW_ROOT="$HOME/.local/share/cytoglint/example-input"
export FLOW_DIST="$PWD/dist"
export FLOW_CLI="$PWD/target/release/flow-project"
export FLOW_COMPUTE_NODE="$(command -v node)"
export FLOW_PORT=9118
export FLOW_SYNC=0
mkdir -p "$FLOW_ROOT"
.venv/bin/python server/members.py init admin
.venv/bin/python -m gunicorn --chdir server --bind 127.0.0.1:9118 --workers 1 --threads 6 --timeout 300 app:app
```

Initialize the owner only once, in an empty state directory. The command reads the password interactively. When using a custom Cargo target directory, update `FLOW_CLI` to the path printed by the build. Open [the local login](http://127.0.0.1:9118/login). Create an additional user with `.venv/bin/python server/members.py add researcher`. Set `FLOW_SYNC=1` only after verifying the configured source. This enables background scanning and catalogue maintenance.

## Optional integrations

| Setting | Use |
| --- | --- |
| `FLOW_PUBLIC_HOST` | One exact host name or a comma-separated list for a trusted HTTPS proxy. Keep the service on loopback. Forward the original Host and set X-Forwarded-Proto to https. Each host uses separate browser storage and login cookies. Register cloud provider callbacks for each host where needed. |
| `FLOW_DAV_ORIGIN`, `FLOW_DAV_USER`, `FLOW_DAV_FOLDER` | Owner Nextcloud HTTPS origin, permanent DAV user ID and folder. Unset FLOW_ROOT to use this connector. Preserve the user ID across upgrades. |
| `FLOW_NEXTCLOUD_URL` | Nextcloud endpoint for personal cloud connections. |
| `FLOW_CLOUD_KEY` | Persistent Fernet key for cloud credentials. Supply from a private store and protect it with backups. |
| `FLOW_GOOGLE_CLIENT_ID`, `FLOW_GOOGLE_CLIENT_SECRET` | Optional Google Drive application credentials. |
| `FLOW_ONEDRIVE_CLIENT_ID`, `FLOW_ONEDRIVE_CLIENT_SECRET` | Optional OneDrive application credentials. |

Disable optional integrations by leaving their credentials unset. Never serve the state directory or repository as static files. Store production configuration outside the checkout. See [compatibility](compatibility.md) for upgrade precautions.
