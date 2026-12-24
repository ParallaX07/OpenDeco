# Android app releases

To cut a release, add `vX.Y.Z.md` here (for example `v1.1.0.md`) and merge it into `main`. The file becomes the release notes as written, with a "Built from" line added at the end.

- The highest version number is the current one (`v1.10.0` is newer than `v1.9.0`). Every other `.md` file here, apart from this one, must follow the same naming.
- A merge without a new file rebuilds the current version: the APK and notes on its release are replaced, and its tag stays where it is. So every merge publishes an APK.
- A version with no release yet gets a new release and tag, with `deco-panel-X.Y.Z.apk` attached.

Signing is set up once with `android/setup-signing.sh`.
