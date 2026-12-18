# Code signing

Releases are Authenticode signed with [Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/)
(formerly Trusted Signing), the same setup as the owner's other apps, in `.github/workflows/release.yml`.

| Setting | Value |
| --- | --- |
| Endpoint | `https://eus.codesigning.azure.net/` |
| Signing account | `networktoolkit-signing` |
| Certificate profile | `jpaull-codesign` (Public Trust) |
| Signing action | `azure/artifact-signing-action` (pinned by commit), SHA-256 digest, RFC 3161 timestamp from `http://timestamp.acs.microsoft.com` |

## How it is wired

- The release job runs in the GitHub environment **`release`**, which only `main` may use (deployment branch policy).
- The environment's variables hold identifiers, not secrets: `AZURE_CLIENT_ID` (the **github-codesign** app
  registration), `AZURE_TENANT_ID`, `ARTIFACT_SIGNING_ENDPOINT`, `ARTIFACT_SIGNING_ACCOUNT`, `ARTIFACT_SIGNING_PROFILE`.
- `azure/login` signs in with OpenID Connect and `allow-no-subscriptions`; no password, client secret or certificate
  is stored in GitHub. The github-codesign app registration has an organization-wide federated credential,
  `techsavageworks-org-release`: `claims['sub'] matches 'repo:TechSavageWorks*:environment:release'` with
  `repository_owner_id` 365274365. It covers this repository without a per-repository entry. (This repository's
  own subject is `repo:TechSavageWorks@365274365/Ruckus-Mount-Builder@1502362666:environment:release`.)
- The workflow signs, in order: `app/update-install.ps1` (before packaging, so the copy inside the app is signed),
  `Ruckus Mount Builder.exe` inside the unpacked app, then the portable `Ruckus_Mount_Builder_<version>_Windows_x64.exe`
  built around it. `Get-AuthenticodeSignature` must report all three `Valid` with a timestamp and the same signer,
  or the run stops before anything is published.
- After publication the workflow downloads the release again and checks every asset against `SHA256SUMS.txt`,
  that the tag points at the built commit and that the downloaded EXE is still validly signed.

## What the app checks before installing an update

The SHA-256 and size from `update-manifest.json` (and `SHA256SUMS.txt`), a valid Windows PE image with the expected
product name and version, and, when the running copy is signed, a valid Authenticode signature from the same signer.
A hash proves integrity against the release, not who published it; the signature check adds that.

## Changing it

The signing account and certificate profile are shared with the owner's other apps. Certificates are short-lived
and renewed by Azure; the timestamp keeps older releases valid. Never add a client secret or a certificate file to
this repository.
