# Windows releases

Tag builds publish two executable files and SHA256SUMS.txt. With no secrets the workflow produces unsigned files at no certificate cost. Signing authenticates the downloadable installer and portable file. The executable inside NSIS is built before that signing step.

## Configure Actions

In the GitHub repository choose Settings → Secrets and variables → Actions → New repository secret. Limit release tags and secret access to trusted maintainers.

- For Azure Trusted Signing (Artifact Signing), create a validated account, certificate profile and application identity with signer access. Save AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET, SIGNING_ENDPOINT, SIGNING_ACCOUNT and SIGNING_PROFILE. The workflow selects Azure when AZURE_CLIENT_SECRET exists. [Microsoft's regional pricing](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/) lists monthly tiers and overage charges. Check your subscription for the price.
- For an exportable PFX, leave the Azure selector absent. Store PFX_PASSWORD and PFX_BASE64. To upload the latter privately in PowerShell use `[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path .\publisher.pfx))) | gh secret set PFX_BASE64`. A certificate provider may charge for issuance and renewal. A hardware-bound private key cannot use this route. Keep keys outside the repository.

## Verify a download

Run `Get-AuthenticodeSignature .\daily-consistency-tracker.exe | Format-List Status,SignerCertificate`. For a signed release check Valid and the expected publisher. Run `Get-FileHash .\daily-consistency-tracker.exe -Algorithm SHA256` and compare all digits to that file's entry in the trusted release's SHA256SUMS.txt. A mismatch means stop.

For a verified unsigned download, Windows may say “Windows protected your PC”. Select **More info > Run anyway** only if you trust the source. If policy blocks it, contact your administrator. Never disable SmartScreen.
