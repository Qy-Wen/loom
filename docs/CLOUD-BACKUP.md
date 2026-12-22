**English** | [简体中文](./CLOUD-BACKUP.zh-CN.md)

# Cloud backup

Loom connects directly to your cloud account, without a Loom server or account. Tencent COS is currently supported. Each library has one latest copy: updates are manual, local deletions propagate on the next successful update, and cloud changes can be pulled into the current folder or restored into a new library. No backup history is kept.

## Set up

Cloud storage defaults to **None (local only)**. No credentials are needed and cloud backup jobs and change tracking stay off. Save this option to disable an existing connection; local libraries and cloud copies stay intact. Encrypted provider settings remain on this computer and are restored when you select that provider again.

1. Create a **private, standard-storage** COS bucket. Note its full name, including APPID, and region, such as `ap-shanghai`. Keep bucket versioning off. If already enabled, suspend it; existing historical versions need separate cleanup. See [versioning configuration](https://cloud.tencent.com/document/product/436/19884).
2. Create a dedicated CAM API key scoped to this bucket. It needs `GetBucket`, `HeadObject`, `GetObject`, `PutObject`, `DeleteObject`, `InitiateMultipartUpload`, `UploadPart`, `CompleteMultipartUpload`, `ListMultipartUploads` and `ListParts`. See the [authorization guide](https://cloud.tencent.com/document/practice/436/31923) and [Node upload guide](https://cloud.tencent.com/document/product/436/64980). ACL modification permission is unnecessary.
3. Open **Settings → Cloud backup**, select Tencent COS and enter the bucket, region and keys. All data is stored under the fixed `loom/` directory in the bucket; no prefix configuration is needed. Save and test listing, upload, read and delete access.
4. Open a library and select **Update cloud copy**. On another computer, configure the same bucket, refresh **Cloud libraries**, restore a completed copy, then open the restored library.

Requests run in Electron Main, so bucket CORS configuration is unnecessary. Credentials are encrypted in `~/.loom/` and excluded from libraries. Saved values stay in their inputs, masked by default, and can be revealed or edited. Configure credentials and models separately on each computer.

Connection test errors identify the failed COS operation. For `COS DeleteObject: AccessDenied (HTTP 403)`, check that the dedicated user's CAM policy and bucket policy allow `cos:DeleteObject` under `loom/`, including temporary probes in `loom/connection-test/`. An update with no obsolete remote files can succeed without exercising deletion permission.

## Layout

```text
loom/
  libraries/<library ID>/
    Photos/Travel/a.jpg
    Documents/note.md
    .loom/…                 library metadata and the current manifest
  .loom/libraries/<library ID>.json   one current status per library
```

File names, relative paths and empty directories are preserved. Existing copies under `loom/v1/` or other custom paths are left in place; new operations use `loom/` and do not migrate those copies. IDs isolate libraries and survive root folder renames. Hashes detect content changes and verify restored files; they are not object names. Updates overwrite the current copy instead of creating dated backup directories.

## Update and restore

- Current library backup shows the last successful backup, detected changes and failures. The local cache is scoped by library ID and cloud destination and survives library switches and restarts. Opening a library compares file attributes; matching attributes still require a content preview for verification.
- Preview changes lists added, modified and deleted files and empty folders, plus estimated upload bytes. Metadata and chat changes are collapsed separately. It only reads cloud storage. Preparation briefly pauses library and Agent tasks, then hashes every local file; large libraries take time. Estimates exclude manifests and request overhead.
- File watching covers original files and persistent `.loom` data while excluding caches and local permissions. Changes during or after checking mark the preview as potentially stale; background metadata writes can trigger this too. Updates capture the latest local state; edits during upload remain pending. Offline status does not detect other devices changing the cloud copy; previews refresh the cloud manifest.
- Includes regular files, metadata and graph databases, grade LUTs, chat history, skills, memory and tool results. Excludes preview caches, traces and local command permissions. Links and special files are rejected.
- Preparation stops library/Agent tasks, closes storage, copies persistent metadata and inventories files, then reopens the library. Upload runs in the background. A source file changed before staging causes failure and can be retried.
- Every update hashes file contents and checks remote ETags. Candidates with matching size/mtime get read-only verification and skip the temporary copy when content and ETag match. Likely edits are hashed while staging; captured metadata is verified and uploaded directly. Up to 3 files run concurrently with a 64 MiB staging budget; one oversized file takes the full budget. Temporary disk space is roughly metadata plus `max(64 MiB, largest file)`. Files over 8 MiB use multipart upload with SDK retries.
- Verified file progress is kept in `~/.loom/`, scoped by cloud destination and library ID. After failure or cancellation, retry checks source contents and remote size/ETag before reusing completed files. A different cloud revision or damaged log discards the progress. Logs are cleared on completion with no task history. Recovery is per completed file; Loom does not persist additional multipart progress.
- Backup progress shows checked files and actual upload payload separately. Checked files include unchanged files that need no upload, so the checked count is not the upload amount. Manifests, request overhead and retransmitted bytes are not included in the upload payload figure.
- All uploads must succeed before removing remote files and folder markers absent locally. Deletion is bounded to this library's prefix. Cancelled/failed updates remain incomplete and cannot be restored; retry verifies and repairs the copy. There is no previous historical copy to roll back to during an update.
- **Pull cloud changes** previews the latest remote state for the current library ID. A common content baseline is recorded only after successful upload, restore or pull, separately for each destination, library ID and local root. A copied or renamed root without a recorded baseline uses conservative first-pull choices. Remote-only edits apply locally; local-only edits stay pending; changes on both sides require an explicit local/cloud choice. Without a baseline, uncertain differences require a choice. Ordinary conflicts can be resolved individually or in bulk; databases, tags, relations and chat data are one metadata group. Directory deletion, type replacement and case renames are whole-subtree decisions.
- Pull pauses library and Agent tasks until applied or cancelled; leaving the cloud page cancels it. It downloads only selected changed files, verifies hashes and remote revision, and prepares an independent local tree beside the library (fast filesystem clones where supported, full copies otherwise). Caches and local permissions are retained. This needs temporary space up to a full library copy on filesystems without cloning. Source edits or transfer failures abort before replacing the root. A failed reopen rolls back; startup recovers interrupted replacements. Successful temporary copies are removed, with no history. If recovery finds an already installed tree, it retains that tree beside the library as `Loom-pull-recovered-…` to preserve possible external edits.
- Restore verifies every size and SHA-256, checks that the remote copy did not change during download, then creates the original library folder directly under the selected location, with no extra wrapper. If the name is taken, a numeric suffix such as `Photos 2` is added; existing files and folders are preserved. Chat working directories are relocated and unfinished Agent requests are cancelled before scheduling resumes.
- Finish updating on one device before pulling on another. Pull first before uploading from an older device: uploads explicitly mirror local state to cloud. Concurrent cloud writers and database-row merging are outside this version. Windows-incompatible names cannot be restored on Windows. Case/Unicode collisions are rejected. File permissions and extended attributes are not preserved.

Configure a COS lifecycle rule for abandoned multipart uploads. Do not expire or archive live copies. Earlier trial `objects/` and `records/` are not migrated or cleared automatically; remove them manually in COS once no longer needed. New updates manage only their `libraries/<library ID>/` subtree and library status file.

## Adding a provider

Provider config/credential types live in `shared/cloud-providers/` and require an explicit `provider`. Extend the config/connection unions, IDs and defaults; register validation and an `ObjectStore` factory in `main/cloud-backup/providers.ts`; add the form and translations in `settings-cloud-providers.tsx`.

The controller receives the factory through dependency injection and the engine has no COS dependency. Adapters own authentication, prefixes, pagination, retries and cancellation. They supply object sizes/content ETags, publish uploads atomically, enforce streaming download limits and delete only the specified object. The storage format contains no provider-specific fields.

## Performance checks

From `packages/app`, run `node --experimental-strip-types scripts/benchmark-cloud-backup.mjs`. It generates 129 MiB of files and simulates provider request latency to measure initial backup, unchanged update, one-file edit and interrupted retry. Reports include elapsed time, stream I/O and uploaded bytes. It uses no cloud account and does not measure real COS throughput. Stream counters exclude metadata capture and direct JSON readFile/writeFile operations.
