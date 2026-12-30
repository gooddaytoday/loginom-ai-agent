param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$Application,
    [Parameter(Mandatory)][string]$Cli,
    [string]$Uninstaller,
    [string]$Publisher
)

$ErrorActionPreference = 'Stop'
$results = [ordered]@{}
foreach ($entry in ([ordered]@{ installer = $Installer; application = $Application; cli = $Cli; uninstaller = $Uninstaller }).GetEnumerator()) {
    if (-not $entry.Value) { continue }

    $signature = Get-AuthenticodeSignature -LiteralPath $entry.Value
    if (-not $Publisher) {
        if ($signature.Status -ne 'NotSigned') { throw "Expected NotSigned on $($entry.Key), got $($signature.Status)" }
        $results[$entry.Key] = @{ status = 'NotSigned' }
        continue
    }

    if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or -not $signature.SignerCertificate -or -not $signature.TimeStamperCertificate) {
        throw "Expected trusted, timestamped Authenticode on $($entry.Key), got $($signature.Status)"
    }
    $name = $signature.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ($name -cne $Publisher) {
        throw "Expected trusted, timestamped Authenticode from the configured publisher on $($entry.Key), got $($signature.Status)"
    }
    $results[$entry.Key] = @{
        status = 'Valid'
        publisher = $name
        thumbprint = $signature.SignerCertificate.Thumbprint
        timestampAuthority = $signature.TimeStamperCertificate.Subject
    }
}
$results | ConvertTo-Json -Compress -Depth 3
