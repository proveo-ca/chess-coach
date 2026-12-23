# Resume the StarChess WebLLM trial

This branch pins the game code, the encrypted checkpoint and the runtime files for the same WebLLM comparison. The private Git bundle includes Review replays, the blinded schedule, trial progress, telemetry and the recovery tools. Keep the recovery key and decrypted files outside the working tree.

## 1. Prepare the checkout

Use a fresh checkout of this branch with Git, Bash, GNU tar, GnuPG 2, Node 22, pnpm 10 and Bun. Run these commands from the repository root. Set `KEY` to the path of the separate recovery file on the machine running GnuPG. If the key lives on the host and the project runs in a sandbox, make the file available privately or decrypt on the host. Keep the key out of the repository and shell history.

```bash
pnpm install --frozen-lockfile
```

## 2. Unlock the backup once

```bash
(
  set -eu
  umask 077
  test -s "${KEY:?Set KEY to the private recovery file path}"
  archive="$PWD/recovery/starchess"
  private="$(git rev-parse --absolute-git-dir)/starchess-resume"
  (cd "$archive" && sha256sum -c SHA256SUMS)
  mkdir -m 700 "$private"
  gpg --no-options --batch --no-symkey-cache --pinentry-mode loopback \
    --passphrase-file "$KEY" --output "$private/checkpoint.tar" \
    --decrypt "$archive/checkpoint.tar.gpg"
  tar --no-same-owner --no-same-permissions -xf "$private/checkpoint.tar" -C "$private"
  (cd "$private" && sha256sum -c trial-runtime.sha256)
  git bundle verify "$private/checkpoint.bundle"
  git clone "$private/checkpoint.bundle" "$private/checkpoint"
  (cd "$private/checkpoint" && sha256sum -c SHA256SUMS)
)
```

Continue only after all checks pass. The directory creation step protects an earlier recovery. For an existing verified recovery, start at step 3.

## 3. Start the same trial server

```bash
CP="$(git rev-parse --absolute-git-dir)/starchess-resume/checkpoint"
bash "$CP/start-trial.sh" 5173 --recover-assets
```

This restores missing runtime files under `.cache/ml` and runs model admission. Use a dedicated workspace port and forward it to a host localhost port. The two numbers can differ.

## 4. Check and restore the browser

Use the host Brave profile with WebGPU and the project's `proveo-host-cdp` bridge. In a second terminal, set `HOST_PORT` to the **host** port mapped to this server. Close the destination tabs before restoration. Run the check first.

```bash
CP="$(git rev-parse --absolute-git-dir)/starchess-resume/checkpoint"
proveo-host-cdp exec node "$CP/restore.mjs" "${HOST_PORT:?Set HOST_PORT to the host port}"
```

If it reports identical data, open Review. If the destination is empty, restore it with

```bash
proveo-host-cdp exec node "$CP/restore.mjs" "$HOST_PORT" --apply
```

The tool checks the model and trial in a disposable profile. It refuses conflicting saves and active games. The original port can be offline. If it reports a conflict, preserve the newer progress and inspect the private README before proceeding.

Open the printed Review URL and confirm its trial count matches the private checkpoint. Use the same browser profile, hostname and host port throughout the rest of the trial. A Review file import by itself cannot resume a blinded trial.
