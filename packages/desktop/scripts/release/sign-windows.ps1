param([Parameter(Mandatory)][string]$Path)

$ErrorActionPreference = 'Stop'
$version = '0.5.8'
if (-not (Get-Module -ListAvailable -Name TrustedSigning | Where-Object Version -EQ ([version]$version))) {
    Install-Module -Name TrustedSigning -RequiredVersion $version -Force -Repository PSGallery -Scope CurrentUser
}
Import-Module TrustedSigning -RequiredVersion $version -Force

Invoke-TrustedSigning -Endpoint $env:AZURE_TRUSTED_SIGNING_ENDPOINT `
    -CodeSigningAccountName $env:AZURE_TRUSTED_SIGNING_ACCOUNT_NAME `
    -CertificateProfileName $env:AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE `
    -Files (Get-Item -LiteralPath $Path).FullName `
    -FileDigest SHA256 -TimestampDigest SHA256 -TimestampRfc3161 'http://timestamp.acs.microsoft.com' `
    -ExcludeEnvironmentCredential:$false -ExcludeManagedIdentityCredential:$true `
    -ExcludeWorkloadIdentityCredential:$true -ExcludeSharedTokenCacheCredential:$true `
    -ExcludeVisualStudioCredential:$true -ExcludeVisualStudioCodeCredential:$true `
    -ExcludeAzureCliCredential:$true -ExcludeAzurePowerShellCredential:$true `
    -ExcludeAzureDeveloperCliCredential:$true -ExcludeInteractiveBrowserCredential:$true
