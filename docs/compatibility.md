# Compatibility and data handling

The product name has changed from FlowForge to CytoGlint. The wire and storage identifiers remain stable so existing projects and browser preferences stay discoverable.

- Retain `.flowforge`, `.flowforge.json`, `.ffpack`, legacy data tags, the local trash directory and existing IndexedDB keys. Moving an installation to a different origin changes the browser's storage scope.
- The hosted application checks `X-Flow-Client` on protected API requests. Save work before upgrading. If an old tab reports a client mismatch, preserve the tab and open a fresh one. A stale client cannot safely save newer fields.
- Current Web projects can carry the `flowforge-web-002` format marker. Older desktop or command-line builds can reject these projects and package manifest version 2. Never force a downgrade by editing a version marker.
- A project package may include source bytes or historical revisions if selected. Review its contents before sharing. A subset export and a complete project package serve different purposes.
- An NCF import can recover supported records and analysis layouts. It does not rewrite the original vendor archive. Check unsupported or inferred settings before drawing conclusions.
- For an upgrade, stage the new server and browser together. Stop new traffic, finish active transfers and computations, and verify a full backup and an independent restore before changing the service. After writes with a newer format, keep the newer revisions and use a compatible build for recovery.

## NCF experiments

Opening a multi-sample NCF from the library imports every available acquisition into one browser workspace. The selected SD sets the starting sample. Each event stream must match the file digest, SD, sample configuration and event count. Cancellation or a failed transfer discards the staged experiment. Records marked unavailable in the inventory stay visible for review.

Supported saved analyses retain each sample’s own plots, gates and compensation. If analysis recovery is unsupported, the workspace indicates raw events. Source specimen IDs can still be available in that case. Samples with no grouping information appear under Ungrouped. The library’s **Raw sample** action explicitly adds one acquisition to the current workspace.

In Experiment Manager, **dropping a single sample on the center of another sample row immediately replaces the target's plots, gates and compensation**, even across specimens. Dropping it on the center of a specimen row applies the same replacement to every sample there except the source. Row edges are reserved for reordering. If the source has no compensation, replacement clears target compensation.

Gate colors and label positions follow the source analysis. CytoGlint recalculates counts and percentages from each target’s events, including the parent population for each child gate. Save the project to retain the transferred appearance. Older browser tabs may skip transferred palette settings when reopening a newer project. Open a fresh tab after upgrading and keep the original project before saving a copy.

Each target keeps its original events and post gain. Incompatible channels, marker labels or matrices block the entire replacement. Use **Undo** in the current workspace to reverse the whole drop.

To review the targets first and keep their compensation, choose **Apply gates to specimen** from the sample menu. This separate action includes the plots that own the gates and asks for confirmation.

Saving a multi-sample experiment stores the workspace as a project version. Existing single-well revisions and explicit browser or server well links keep their per-well behavior. For a restored experiment, click the filename in the analysis toolbar to inspect the original well in a separate tab. The source file stays unchanged.
