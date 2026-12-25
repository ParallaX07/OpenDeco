# Development

Uses [Vite+](https://viteplus.dev) (`vp`) with pnpm; don't call `pnpm` or `npm` directly. Development and tests use the fake Deco.

```bash
vp install
vp dev                  # web app and server
vp check [--fix]        # format, lint, type check
vp test [<filter>]
vp build                # web app
vp run build:server
vp run start            # built server
vp run bundle           # the no-Docker bundle, after both builds
vp run bundle:windows   # opendeco-windows.zip, after the bundle
vp run db:generate      # new migration
vp run screenshots      # README images, after both builds; needs Chrome or Chromium
```

## Live scripts

The `vp run live:*` scripts talk to the real Deco. They read `data/router-state.md`; copy [docs/router-state.example.md](router-state.example.md) there first. The Deco allows one admin session, and a script only sees a panel on the machine it runs on, at `HOST:PORT`, so stop a panel running anywhere else before you run one.

Before the first live write from a script, run `vp run live:snapshot`: it saves the settings the panel can read (except a few slow or personal ones) to the database and to a redacted JSON file.

On Windows the `vp run live:*` scripts cannot check that the PC is on a cable: some refuse to run, others trust your `--link ethernet`, so never pass it on Wi-Fi.

## Build a release bundle

```bash
vp install
vp build
vp run build:server
vp run bundle
```

This makes `dist/bundle/opendeco-server.tar.gz`. Unpack it somewhere else to run it: the next `vp run bundle` deletes `dist/bundle`, with any settings and database inside.

## Releasing

Add `releases/vX.Y.Z.md` with the release notes and merge it into `main`. GitHub Actions then tests and builds everything and publishes one release with the APK, the server bundle and the Windows zip, and the image `ghcr.io/parallax07/opendeco` tagged `X.Y.Z` and `latest`. Other merges publish nothing. See [releases/README.md](../releases/README.md).

Once, in a new repository: run `android/setup-signing.sh` (needs a JDK and a logged-in `gh`) to create the app's signing key and store it in the repository's secrets, back up the files it names, and make the container package public in its settings after the first publish.

## Contributing

Run `vp check` and `vp test` before a pull request. Changes must work against the fake Deco; [docs/safety.md](safety.md) has the rules for anything that writes to a real one.
