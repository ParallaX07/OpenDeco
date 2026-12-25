# Releases

Each version is one GitHub release with the Android app (`deco-panel-X.Y.Z.apk`), the Windows download (`opendeco-windows.zip`) and the no-Docker server bundle (`opendeco-server.tar.gz`), plus the Docker image `ghcr.io/parallax07/opendeco` tagged `X.Y.Z` and `latest`.

To cut a release, add `vX.Y.Z.md` here (for example `v1.1.0.md`) and merge it into `main`. The file becomes the release notes as written, with a "Built from" line added at the end. Say what changed in the server and in the app.

- The highest version number is the current one (`v1.10.0` is newer than `v1.9.0`). Every other `.md` file here, apart from this one, must follow the same naming, with minor and patch numbers up to 99.
- Merges that touch no release notes publish nothing.
- To rebuild the current version, start **Release** by hand from the Actions tab, or edit its notes: the files, image and notes are replaced, and its tag stays where it is.
- Nothing is published unless the server, the Windows zip and the app all build and pass their tests.

Signing is set up once with `android/setup-signing.sh`.
