# Compatibility and data handling

The product name has changed from FlowForge to CytoGlint. The wire and storage identifiers remain stable so existing projects and browser preferences stay discoverable.

- Retain `.flowforge`, `.flowforge.json`, `.ffpack`, legacy data tags, the local trash directory and existing IndexedDB keys. Moving an installation to a different origin changes the browser's storage scope.
- The hosted application checks `X-Flow-Client` on protected API requests. Save work before upgrading. If an old tab reports a client mismatch, preserve the tab and open a fresh one. A stale client cannot safely save newer fields.
- Current Web projects can carry the `flowforge-web-002` format marker. Older desktop or command-line builds can reject these projects and package manifest version 2. Never force a downgrade by editing a version marker.
- A project package may include source bytes or historical revisions if selected. Review its contents before sharing. A subset export and a complete project package serve different purposes.
- An NCF import can recover supported records and analysis layouts. It does not rewrite the original vendor archive. Check unsupported or inferred settings before drawing conclusions.
- For an upgrade, stage the new server and browser together. Stop new traffic, finish active transfers and computations, and verify a full backup and an independent restore before changing the service. After writes with a newer format, keep the newer revisions and use a compatible build for recovery.
