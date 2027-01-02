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

The overview links to accounts at or above 80% of their quota, enabled accounts active during the last seven days, and unused invitations ordered by expiry. It also counts codes expiring within 72 hours. Use the search, status and ordering controls in **Users** or **Invitations** to locate a record. Open an account to check its storage and activity before changing access. Total quota is the sum of account allowances. Actual writes also require enough free disk space.

1. Set the default storage limit or keep 100 GiB. Generate an invitation for one person, choose 1–365 days (default 7) and confirm the initial limit for this account.
2. Copy the six-character code immediately and send it privately. Later the console shows only its last two characters. Revoke unused invitations if a code is lost or sent to the wrong person.
3. The recipient opens `/register` from the sign-in page and enters the code. New codes accept either case. Older 32-character codes remain case-sensitive until redeemed, revoked or expired. The recipient chooses a username and a password of 12–512 characters, then signs in. A successful registration consumes the code. Pausing registration blocks new signups without changing expiry dates or existing logins.
4. In **Users**, check storage usage, change a member's quota in whole GiB or suspend access. The quota covers personal inputs and projects, including pending transfers. It cannot be reduced below current usage. Changes to defaults apply to future invitations. Disabling an account revokes its sessions and retains its files. Re-enabling it requires a new login.

Back up the full state, including `members.sqlite` and the matching `invite.key`. The service creates this private key on first issue of a short code. Preserve its permissions (0600). Never replace the key independently. Do not start an older service that ignores suspensions or cannot read short codes with this state.

### Account activity

The owner sees each account's successful sign-ins, use sessions, estimated active duration and most recent activity in UTC. Counts start with this release. Open tabs must reload the new client after saving their work. A workbench visit starts a new session after 30 minutes without activity. Refreshing the page or switching tabs within that period keeps the current session. Sign-ins are counted separately, including sign-ins that lead directly to the administration page.

The hosted workbench and library report active intervals while visible and focused. After 60 seconds without input the timer pauses. Overlapping intervals for one account are counted once. Reports can be lost when offline or closing the browser, so durations are estimates. The server keeps one aggregate row per account and receives no keystrokes, pointer positions, file names or experiment contents from the timer.

### Personal settings

Click your name in the library or choose **Tools → My account**. The account panel shows your role, storage breakdown, recent sign-in, estimated active time and linked drives. Your optional display name and organization live in your private space. Editing them leaves the login name and analysis history intact. If another tab has saved a newer profile, keep any text you need, cancel the edit and refresh the account panel.

Language and NCF opening preferences are specific to the account in this browser. **Appearance** previews density plot colors in both light and dark themes. Use **Selected acquisition first** to start with a single acquisition even for small multi-sample NCFs.

## Large imports and versions

Keep the importing tab open. You can switch between the library and the workbench during a transfer. Upload progress counts acknowledged bytes. The browser sends at most 8 MiB per request and reduces the chunk size down to 1 MiB on HTTP 413. Cancel during upload or cloud copy. Indexing and final storage have separate status labels. If the final response is lost, the client checks the receipt before reporting the outcome. Check **My space** before retrying an unconfirmed import.

**In My space** identifies a durable copy of that cloud file version. Open an NCF from the drive to check the current version and use the saved copy. With Nextcloud, this sends a conditional HEAD request. An unchanged copy needs no new import, download or acquisition index. **Show in My space** locates the saved file even if you renamed or moved it locally. Open from **My space** when the drive is unavailable.

NCF imports verify the file on disk before saving it, even when you choose **Import** without opening it. For cloud imports the disk checksum must match the download. The server can reuse this check after an application restart on the same Linux boot. A private, disposable 32-byte receipt binds the immutable input path and SHA-256 to the boot, device, inode, size, modification time and change time. If any value differs, the receipt is missing or the boot ID is unavailable, the server verifies the local bytes again. A checksum mismatch stops opening. A remote version tag alone cannot verify local bytes.

Nextcloud matches the server, account ID, remote path, ETag and size within the signed-in user's space. Reconnecting to the same account requires a fresh listing. Older connection-specific links upgrade on a verified open while the original connection is available. If the remote version changes, refresh the drive. Importing that version keeps the old source and its saved analyses separate. To continue editing a draft, use **Saved versions → Autosaves**.

Use one threaded application worker as shown above. The in-memory registry allows four background imports and up to two per account, with up to 128 completed receipts retained for ten minutes. These jobs do not provide resume after a worker restart or tab closure. Source limits are 12 GiB for NCF and 500 MiB for FCS. The reader also limits a single acquisition to 100 million event values across all channels. Storage quota, available disk, supported instrument structures and memory still apply.

**Automatic** loads a selected acquisition first above 96 usable acquisitions or 192 MiB of estimated decoded event columns (96 MiB on browsers reporting at most 4 GiB of device memory). The estimate uses four bytes per value. For verified analysis, the plate remains available and **Save well** keeps the current well. When the full set fits the larger manual limit, **Open all original wells in a new tab** starts from the source. Save your current edits first if you need them. If only raw events can be verified, the workspace explains the missing analysis and allows additional records within the memory budget. A failed identity check or an unavailable saved version never triggers raw substitution.

If the server is at capacity (HTTP 429) when automatically opening a well, the browser can download and process that well's complete events. An explicitly selected server engine and saved server revisions keep their original mode. Reopening a well after it leaves memory starts from the source or its explicitly saved version. Recover earlier edits under **Saved versions → Autosaves**. A new editing session keeps its own draft.

Large unsigned NCF versions use the autosave event encoding inside the private gzip archive. This preserves the original floating-point bits and keeps the analysis and presentation with the events. Rebuild the web client and both engines together. Updated clients can restore earlier JSON versions. Older clients cannot open the new binary revisions. Portable JSON and signed project formats are unchanged. A very large well may exceed the 512 MiB hosted JSON limit and still fit a library version.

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
