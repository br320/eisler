# kicad-remote — KiCad 10 on another machine, over SSH

**Status: untested.** No Raspberry Pi was available when this was written and this desktop has no key-based SSH
login to itself, so these wrappers have never run end to end. They are the third choice, for a host with no
KiCad 10 of its own (see `deploy/README.md`, "Raspberry Pi").

## What it does

`kicad-cli` and `kicad-python` here are drop-in replacements for the repository's `bin/` wrappers. Each runs the
same command, in the same working directory, with the same arguments, on the machine named by
`EISLER_KICAD_REMOTE`, through that machine's own `bin/kicad-cli` / `bin/kicad-python`.

## Setup

On the machine with KiCad 10 (for example the desktop), reachable over the tailnet:

1. Clone Eisler there (only `bin/` and `packages/kicad-runner` scripts are used) and note the path.
2. Allow key-based SSH from the Pi: `ssh-copy-id user@desktop` from the Pi; `ssh -o BatchMode=yes user@desktop true`
   must succeed without a prompt.

KiCad must see the **same files at the same paths** as Eisler does. Share the data directory and the checkout
from the Pi to the KiCad machine at identical paths, for example with sshfs on the KiCad machine:

```sh
mkdir -p /home/pi/eisler-data /home/pi/eisler
sshfs pi@raspberrypi:/home/pi/eisler-data /home/pi/eisler-data
sshfs pi@raspberrypi:/home/pi/eisler /home/pi/eisler        # scripts and scratch directories of the checkout
```

(With the KiCad Flatpak the shared paths must also lie under the KiCad user's `$HOME`, or be granted with
`flatpak override --user --filesystem=/home/pi org.kicad.KiCad`.)

On the Pi, in `~/.config/eisler/eisler.env`:

```
EISLER_KICAD_REMOTE=user@desktop
EISLER_KICAD_REMOTE_REPO=/home/pi/eisler
EISLER_KICAD_CLI=/home/pi/eisler/deploy/kicad-remote/kicad-cli
EISLER_KICAD_PYTHON=/home/pi/eisler/deploy/kicad-remote/kicad-python
```

and, because the Flatpak rule about `$HOME` does not describe this setup, `"kicad": { "sandboxRoot": null }` in
`eisler.config.json` if the data directory is not under the Pi user's home. Then `deploy/eislerctl restart` and
`deploy/check-host.sh --service-env`.

## Limits

- Every KiCad call pays an SSH connection (add `ControlMaster auto` / `ControlPersist 10m` for the host in
  `~/.ssh/config` to reuse one) and sshfs file access; expect it to be several times slower than local KiCad.
- Eisler stops working when the KiCad machine is off or the share is unmounted; `eisler doctor` then fails on
  the `kicad` line.
- A command killed on the Pi (timeout) does not always kill the remote KiCad process.
- Files are written by the remote user through the share: both users must be able to write the data directory.
