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

## Invitation registration and storage

Sign in as the existing site owner. Open **Tools → Site administration** in the library or **Window → Site administration** in the workbench. The console opens in a separate tab at `/admin`. Ordinary accounts cannot use the console.

1. Set the default storage limit or keep 100 GiB. Generate an invitation for one person, choose 1–365 days (default 7) and confirm the initial limit for this account.
2. Copy the six-character code immediately and send it privately. Later the console shows only its last two characters. Revoke unused invitations if a code is lost or sent to the wrong person.
3. The recipient opens `/register` from the sign-in page and enters the code. New codes accept either case. Older 32-character codes remain case-sensitive until redeemed, revoked or expired. The recipient chooses a username and a password of 12–512 characters, then signs in. A successful registration consumes the code. Pausing registration blocks new signups without changing expiry dates or existing logins.
4. In **Users**, check storage usage, change a member's quota in whole GiB or suspend access. The quota covers personal inputs and projects, including pending transfers. It cannot be reduced below current usage. Changes to defaults apply to future invitations. Disabling an account revokes its sessions and retains its files. Re-enabling it requires a new login.

Back up the full state, including `members.sqlite` and the matching `invite.key`. The service creates this private key on first issue of a short code. Preserve its permissions (0600). Never replace the key independently. Do not start an older service that ignores suspensions or cannot read short codes with this state.

### Account activity

The owner sees each account's successful sign-ins, use sessions, estimated active duration and most recent activity in UTC. Counts start with this release. Open tabs must reload the new client after saving their work. A workbench visit starts a new session after 30 minutes without activity. Refreshing the page or switching tabs within that period keeps the current session. Sign-ins are counted separately, including sign-ins that lead directly to the administration page.

The hosted workbench and library report active intervals while visible and focused. After 60 seconds without input the timer pauses. Overlapping intervals for one account are counted once. Reports can be lost when offline or closing the browser, so durations are estimates. The server keeps one aggregate row per account and receives no keystrokes, pointer positions, file names or experiment contents from the timer.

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
