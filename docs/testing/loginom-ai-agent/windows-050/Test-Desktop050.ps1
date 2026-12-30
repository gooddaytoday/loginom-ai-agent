# Windows PowerShell 5.1+. Use only with the disposable profile described in README.md.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Preflight', 'Installed', 'Logs', 'Removed', 'Owner', 'OtherUser', 'Audit', 'Legacy')]
    [string]$Phase,
    [ValidateSet('dev', 'prod')][string]$Channel = 'dev',
    [string]$Version = '0.5.0',
    [string]$Installer,
    [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha256,
    [string]$Publisher,
    [switch]$Unsigned,
    [string]$InstalledExe,
    [string]$ChromiumExe,
    [string]$LogDirectory,
    [string]$DumpDirectory,
    [string]$ConnectionDirectory,
    [string]$ProofFile,
    [string]$OwnerSid,
    [string[]]$AuditPaths,
    [string[]]$DiagnosticZip
)

$ErrorActionPreference = 'Stop'
$script:failed = 0
$slug = if ($Channel -eq 'dev') { 'loginom-ai-agent-dev' } else { 'loginom-ai-agent' }
$name = if ($Channel -eq 'dev') { 'Loginom AI Agent Dev' } else { 'Loginom AI Agent' }
$cacheName = if ($Channel -eq 'dev') { "$slug-updater" } else { '@loginom-ai-agentdesktop-updater' }
$uriRoot = "HKCU:\Software\Classes\$slug"

function Check([string]$Id, [string]$Label, [scriptblock]$Verify) {
    try { $passed = (& $Verify) -eq $true } catch { $passed = $false }
    if ($passed) {
        Write-Host "PASS $Id $Label"
    } else {
        $script:failed++
        Write-Host "FAIL $Id $Label"
    }
}

function Get-Entries {
    $path = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
    $roots = @("HKCU:\$path", "HKLM:\$path", 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')
    foreach ($root in $roots) {
        if (Test-Path -LiteralPath $root) {
            Get-ChildItem -LiteralPath $root | Where-Object {
                $_.GetValue('DisplayName') -match ('^' + [regex]::Escape($name) + '( \d.*)?$')
            }
        }
    }
}

function Get-UriCommand {
    (Get-Item -LiteralPath "$uriRoot\shell\open\command").GetValue('')
}

function Test-UriTarget {
    $key = Get-Item -LiteralPath $uriRoot
    $command = Get-UriCommand
    $target = [regex]::Match($command, '^\s*(?:"([^"]+)"|(\S+))\s+')
    $path = if ($target.Groups[1].Success) { $target.Groups[1].Value } else { $target.Groups[2].Value }
    return $key.GetValueNames() -contains 'URL Protocol' -and $target.Success -and
        [IO.Path]::GetFullPath($path) -eq [IO.Path]::GetFullPath($InstalledExe) -and
        $command -match '(?:^|\s)"?%1"?(?:\s|$)'
}

function Get-Record([string]$Line) {
    if ($Line.TrimStart().StartsWith('{')) {
        try { ConvertFrom-Json -InputObject $Line } catch { }
    }
}

function Test-Event($Record, [string]$Event, [string]$Scope = 'main') {
    return $Record.level -eq 'info' -and $Record.scope -ceq $Scope -and
        $Record.data -is [array] -and $Record.data[0] -ceq $Event
}

function Get-TestMarker([string]$Prompt) {
    $secret = Read-Host -Prompt $Prompt -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        $marker = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
        if ($marker -cnotmatch '^[A-Za-z0-9]{12,}$') { throw 'Invalid synthetic marker' }
        return $marker
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        $secret.Dispose()
    }
}

function Test-StreamMarker([IO.Stream]$Stream, [string[]]$Markers) {
    $reader = [IO.StreamReader]::new($Stream)
    try {
        $buffer = [char[]]::new(65536)
        $overlap = ($Markers | Measure-Object -Property Length -Maximum).Maximum - 1
        $tail = ''
        while (($size = $reader.ReadBlock($buffer, 0, $buffer.Length)) -gt 0) {
            $text = $tail + [string]::new($buffer, 0, $size)
            foreach ($marker in $Markers) {
                if ($text.Contains($marker)) { return $true }
            }
            $tail = $text.Substring([Math]::Max(0, $text.Length - $overlap))
        }
        return $false
    } finally { $reader.Dispose() }
}

if ([Environment]::OSVersion.Platform -ne 'Win32NT') {
    Write-Host 'FAIL A01 requires native Windows'
    exit 1
}

switch ($Phase) {
    'Preflight' {
        Check 'A01' 'Windows 11 x64, non-elevated interactive session, no external tools on PATH' {
            $os = Get-CimInstance Win32_OperatingSystem
            $cpu = @(Get-CimInstance Win32_Processor)
            $principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
            $commands = @(Get-Command node,bun,python,python3,npm,chrome,chromium -ErrorAction SilentlyContinue)
            return $os.ProductType -eq 1 -and [int]$os.BuildNumber -ge 22000 -and $cpu.Count -gt 0 -and
                @($cpu | Where-Object Architecture -ne 9).Count -eq 0 -and
                -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and
                [Environment]::UserInteractive -and (Get-Process -Id $PID).SessionId -ne 0 -and $commands.Count -eq 0
        }
        Check 'A02' 'installer SHA-256 matches manifest' {
            return [bool]$ExpectedSha256 -and (Get-FileHash -LiteralPath $Installer -Algorithm SHA256).Hash -eq $ExpectedSha256
        }
        Check 'A03' 'installer Authenticode matches manifest' {
            $signature = Get-AuthenticodeSignature -LiteralPath $Installer
            if ($Unsigned) { return -not $Publisher -and $signature.Status -eq 'NotSigned' }
            return [bool]$Publisher -and $signature.Status -eq 'Valid' -and $signature.SignerCertificate.Subject -eq $Publisher
        }
    }
    'Installed' {
        Check 'A04' 'channel executable and bundled Node/Chromium paths' {
            $exe = Get-Item -LiteralPath $InstalledExe
            $chromium = Get-Item -LiteralPath $ChromiumExe
            $resources = Join-Path $exe.DirectoryName 'resources\loginom'
            return -not $exe.PSIsContainer -and $exe.Name -eq "$slug.exe" -and
                (Test-Path -LiteralPath (Join-Path $resources 'bin\node.exe') -PathType Leaf) -and
                -not $chromium.PSIsContainer -and $chromium.Name -eq 'chrome.exe' -and
                $chromium.FullName.StartsWith($resources + '\', [StringComparison]::OrdinalIgnoreCase)
        }
        Check 'A05' 'single Installed Apps entry for current user and expected version' {
            $entries = @(Get-Entries)
            return $entries.Count -eq 1 -and $entries[0].Name.StartsWith('HKEY_CURRENT_USER\') -and
                $entries[0].GetValue('DisplayVersion') -eq $Version
        }
        Check 'A06' 'channel URI targets the installed executable' { Test-UriTarget }
    }
    'Logs' {
        Check 'A07' 'packaged startup, ready service and revealed window' {
            $main = Join-Path $LogDirectory 'main.log'
            $records = Get-Content -LiteralPath $main -Encoding UTF8 | ForEach-Object { Get-Record $_ }
            $startup = $records | Where-Object {
                (Test-Event $_ 'app starting') -and $_.data[1].packaged -is [bool] -and
                    $_.data[1].packaged -and $_.data[1].version -ceq $Version
            } | Select-Object -First 1
            $ready = $records | Where-Object { Test-Event $_ 'v2 CLI background service ready' } | Select-Object -First 1
            $visible = $records | Where-Object { Test-Event $_ 'main window visible' } | Select-Object -First 1
            return [bool]($startup -and $ready -and $visible)
        }
        Check 'A08' 'no errors, unexpected crashes or dumps in clean startup logs' {
            $logs = @(Get-ChildItem -LiteralPath $LogDirectory -Recurse -File -Filter '*.log')
            if (-not ($logs.Name -contains 'main.log')) { return $false }
            if (-not [IO.Path]::IsPathRooted($DumpDirectory)) { return $false }
            foreach ($root in @($LogDirectory, $DumpDirectory)) {
                if ((Test-Path -LiteralPath $root) -and
                    (Get-ChildItem -LiteralPath $root -Recurse -File -Filter '*.dmp' | Select-Object -First 1)) { return $false }
            }
            foreach ($log in $logs) {
                foreach ($line in Get-Content -LiteralPath $log.FullName -Encoding UTF8) {
                    if ([string]::IsNullOrWhiteSpace($line)) { continue }
                    $record = Get-Record $line
                    if ($record.level -in @('error', 'fatal') -or
                        $line -match '\[(?:error|fatal)\]|level=(?:ERROR|FATAL)|uncaught|unhandled rejection|did not answer the subscribe') { return $false }
                    if ($log.Name -eq 'crash.log') {
                        $time = [datetime]::MinValue
                        if (-not (Test-Event $record 'crash reporter started' 'crash') -or
                            -not [datetime]::TryParse([string]$record.timestamp, [ref]$time) -or
                            [string]::IsNullOrWhiteSpace($record.data[1].path)) { return $false }
                    }
                }
            }
            return $true
        }
    }
    'Removed' {
        Check 'A09' 'executable, uninstall entry, URI, shortcuts and updater cache removed' {
            if (-not [IO.Path]::IsPathRooted($InstalledExe) -or [IO.Path]::GetFileName($InstalledExe) -ne "$slug.exe") { return $false }
            $links = foreach ($folder in @('DesktopDirectory', 'StartMenu')) {
                Get-ChildItem -LiteralPath ([Environment]::GetFolderPath($folder)) -Recurse -File -Filter "$name.lnk"
            }
            return -not (Test-Path -LiteralPath $InstalledExe) -and @(Get-Entries).Count -eq 0 -and
                -not (Test-Path -LiteralPath $uriRoot) -and -not (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA $cacheName)) -and
                -not $links
        }
    }
    'Owner' {
        Check 'A10' 'connection and generations limited to owner, SYSTEM and Administrators by ACL' {
            $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            $allowed = @($owner, 'S-1-5-18', 'S-1-5-32-544')
            $active = Join-Path $ConnectionDirectory 'connection.json'
            $generations = Join-Path $ConnectionDirectory 'generations'
            if (-not (Test-Path -LiteralPath $active -PathType Leaf) -or
                -not (Get-ChildItem -LiteralPath $generations -File -Filter '*.json' | Select-Object -First 1)) { return $false }
            $items = @(Get-Item -LiteralPath $ConnectionDirectory) + @(Get-ChildItem -LiteralPath $ConnectionDirectory -Recurse -Force)
            foreach ($item in $items) {
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
                $acl = Get-Acl -LiteralPath $item.FullName
                if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { return $false }
                foreach ($ace in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
                    if ($ace.AccessControlType -eq 'Allow' -and $ace.IdentityReference.Value -notin $allowed -and
                        -not ($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { return $false }
                }
            }
            return $true
        }
        Check 'A11' 'CurrentUser DPAPI opens candidate connection with the synthetic password' {
            if ([string]::IsNullOrWhiteSpace($ProofFile)) { return $false }
            Add-Type -AssemblyName System.Security
            $active = Join-Path $ConnectionDirectory 'connection.json'
            $secrets = (Get-Content -LiteralPath $active -Encoding UTF8 -Raw | ConvertFrom-Json).secrets
            if ($secrets.format -cne 'loginom-cli-secrets-v1' -or $secrets.protection -cne 'dpapi') { return $false }
            $cipher = [Convert]::FromBase64String($secrets.payload)
            $entropy = [Text.Encoding]::UTF8.GetBytes('loginom-cli-secrets-v1')
            $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
            $clear = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $entropy, $scope)
            try {
                $marker = Get-TestMarker 'Synthetic Loginom password'
                if (([Text.Encoding]::UTF8.GetString($clear) | ConvertFrom-Json).password -cne $marker) { return $false }
            } finally { [Array]::Clear($clear, 0, $clear.Length) }
            $stream = [IO.File]::Open($ProofFile, 'CreateNew', 'Write', 'None')
            try { $stream.Write($cipher, 0, $cipher.Length) } finally { $stream.Dispose() }
            $hash = (Get-FileHash -LiteralPath $ProofFile -Algorithm SHA256).Hash
            $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            Write-Host "EVIDENCE DPAPI proof SHA256=$hash owner SID=$sid"
            return $true
        }
    }
    'OtherUser' {
        $differentUser = $OwnerSid -match '^S-1-\d+(?:-\d+)+$' -and
            [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne $OwnerSid
        Check 'A12' 'second account denied read access to owner connection record' {
            if (-not $differentUser) { return $false }
            try {
                $stream = [IO.File]::OpenRead((Join-Path $ConnectionDirectory 'connection.json'))
                $stream.Dispose()
                return $false
            } catch [UnauthorizedAccessException] { return $true }
        }
        Check 'A13' 'second account cannot decrypt the same candidate ciphertext' {
            if (-not $differentUser -or -not $ExpectedSha256 -or
                (Get-FileHash -LiteralPath $ProofFile -Algorithm SHA256).Hash -ne $ExpectedSha256) { return $false }
            Add-Type -AssemblyName System.Security
            $cipher = [IO.File]::ReadAllBytes($ProofFile)
            $entropy = [Text.Encoding]::UTF8.GetBytes('loginom-cli-secrets-v1')
            $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
            $control = [Security.Cryptography.ProtectedData]::Protect([byte[]](0), $entropy, $scope)
            $roundTrip = [Security.Cryptography.ProtectedData]::Unprotect($control, $entropy, $scope)
            if ($roundTrip.Length -ne 1 -or $roundTrip[0] -ne 0) { return $false }
            try {
                $clear = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $entropy, $scope)
                [Array]::Clear($clear, 0, $clear.Length)
                return $false
            } catch [Security.Cryptography.CryptographicException] { return $true }
        }
    }
    'Audit' {
        Check 'A14' 'two distinct diagnostic ZIPs and no synthetic markers in audited files' {
            if (-not $AuditPaths -or $DiagnosticZip.Count -ne 2) { return $false }
            $archives = @(Get-Item -LiteralPath $DiagnosticZip)
            if ($archives.Count -ne 2 -or $archives.PSIsContainer -contains $true) { return $false }
            $hashes = @(Get-FileHash -LiteralPath $archives.FullName -Algorithm SHA256)
            if ($hashes.Count -ne 2 -or $hashes[0].Hash -eq $hashes[1].Hash) { return $false }
            $markers = @((Get-TestMarker 'Synthetic Loginom password'), (Get-TestMarker 'Synthetic key'))
            if ($markers[0] -ceq $markers[1]) { return $false }
            $needles = $markers + @($markers | ForEach-Object { ($_.ToCharArray() -join "`0") })
            foreach ($path in $AuditPaths) {
                $item = Get-Item -LiteralPath $path -Force
                $files = if ($item.PSIsContainer) { Get-ChildItem -LiteralPath $path -Recurse -File -Force } else { $item }
                if (-not $files) { return $false }
                foreach ($file in $files) {
                    if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
                    if (Test-StreamMarker ([IO.File]::OpenRead($file.FullName)) $needles) { return $false }
                }
            }
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            foreach ($archive in $archives) {
                $zip = [IO.Compression.ZipFile]::OpenRead($archive.FullName)
                try {
                    if (-not ($zip.Entries | Where-Object Name -like '*.log' | Select-Object -First 1)) { return $false }
                    foreach ($entry in $zip.Entries) {
                        if ($entry.Name -and (Test-StreamMarker ($entry.Open()) $needles)) { return $false }
                    }
                } finally { $zip.Dispose() }
            }
            return $true
        }
    }
    'Legacy' {
        Check 'A15' '0.4.4 prod executable, URI and updater cache fingerprint' {
            if ($Channel -ne 'prod' -or $Version -ne '0.4.4' -or -not (Test-UriTarget)) { return $false }
            $entries = @(Get-Entries)
            if ($entries.Count -ne 1 -or $entries[0].GetValue('DisplayVersion') -ne $Version) { return $false }
            $cache = Join-Path $env:LOCALAPPDATA $cacheName
            if (-not (Test-Path -LiteralPath $cache -PathType Container)) { return $false }
            $exeHash = (Get-FileHash -LiteralPath $InstalledExe -Algorithm SHA256).Hash
            $parts = @($exeHash, (Get-UriCommand))
            $parts += @(Get-ChildItem -LiteralPath $cache -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
                $_.FullName.Substring($cache.Length) + '=' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
            })
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($parts -join "`n"))).Replace('-', '') }
            finally { $sha.Dispose() }
            Write-Host "EVIDENCE legacy EXE SHA256=$exeHash fingerprint SHA256=$digest"
            return -not $ExpectedSha256 -or $digest -eq $ExpectedSha256
        }
    }
}

exit [int]($script:failed -gt 0)
