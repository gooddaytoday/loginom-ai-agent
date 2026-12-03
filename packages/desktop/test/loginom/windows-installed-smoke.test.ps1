[CmdletBinding()]
param([string]$RipgrepPath = 'rg')
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'windows-installed-smoke.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
# Load the actual check functions, never the installer, registry or process operations.
foreach ($name in @('Check', 'Convert-LogRecord', 'Read-LogRecords', 'Test-LogEvent', 'Test-StartupLog', 'Test-CrashLog', 'Test-ErrorLogLine', 'Get-LogFiles', 'Check-Logs', 'Stop-Requests', 'Test-RetiredEndpoint', 'Get-ChannelResources', 'Test-InstalledUriScheme', 'Test-PortExcluded', 'Get-ProcessRole', 'Owned')) {
    $fn = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true)
    if (-not $fn) { throw "Missing smoke function: $name" }
    Invoke-Expression $fn.Extent.Text
}
function Assert([bool]$Pass, [string]$Message) { if (-not $Pass) { throw $Message } }
foreach ($case in @(
    @{ slug='loginom-ai-agent'; cache='@loginom-ai-agentdesktop-updater'; uri='loginom-ai-agent' },
    @{ slug='loginom-ai-agent-beta'; cache='loginom-ai-agent-beta-updater'; uri='loginom-ai-agent-beta' },
    @{ slug='loginom-ai-agent-dev'; cache='loginom-ai-agent-dev-updater'; uri='loginom-ai-agent-dev' }
)) {
    $resolved = Get-ChannelResources $case.slug 'C:\lab\LocalAppData'
    Assert ($resolved.updaterCache -eq "C:\lab\LocalAppData\$($case.cache)") "Wrong cache for $($case.slug)"
    Assert ($resolved.uriRoot -eq "HKCU:\Software\Classes\$($case.uri)") "Wrong URI class for $($case.slug)"
    Assert ($resolved.uriKey -eq "$($resolved.uriRoot)\shell\open\command") "Wrong URI command key for $($case.slug)"
}
Write-Output 'PASS channel resources: prod, beta, dev'
foreach ($case in @(
    @{ command='"C:\lab\installed\loginom-ai-agent.exe" "%1"'; owned=$true },
    @{ command='C:\lab\installed\loginom-ai-agent.exe %1'; owned=$true },
    @{ command='"c:\LAB\INSTALLED\loginom-ai-agent.exe" "%1"'; owned=$true },
    @{ command='"C:\lab\installed\loginom-ai-agent-dev.exe" "%1"'; owned=$false },
    @{ command='"C:\lab\installed-dev\loginom-ai-agent-dev.exe" "%1"'; owned=$false },
    @{ command='"C:\lab\installed\..\prod\loginom-ai-agent.exe" "%1"'; owned=$false },
    @{ command='"C:\foreign\app.exe" "C:\lab\installed\argument"'; owned=$false },
    @{ command=''; owned=$false }
)) {
    Assert ((Test-InstalledUriScheme $case.command 'C:\lab\installed\loginom-ai-agent.exe') -eq $case.owned) 'URI ownership check failed'
}
Write-Output 'PASS URI ownership: quoted/unquoted, case, another EXE in the same directory, foreign sibling, traversal, arguments and absence'
$start = '{"timestamp":"2026-12-01T22:28:38.109Z","level":"info","scope":"main","data":["app starting",{"packaged":true,"version":"2.3.0"}]}'
$ready = '{"timestamp":"2026-12-01T22:28:40.176Z","level":"info","scope":"main","data":["v2 CLI background service ready",{"port":28290}]}'
$healthy = @($start, $ready | ForEach-Object { Convert-LogRecord $_ })
Assert (-not (Test-StartupLog @(Convert-LogRecord $start) '2.3.0')) 'Startup without service readiness accepted'
Assert (-not (Test-StartupLog $healthy '2.3.1')) 'Wrong version accepted'
Assert (-not (Test-StartupLog @((Convert-LogRecord $start.Replace('true', 'false')), $healthy[1]) '2.3.0')) 'Unpackaged app accepted'
Assert (-not (Test-StartupLog @($healthy[0], (Convert-LogRecord $ready.Replace('"info"', '"error"'))) '2.3.0')) 'An error record accepted as ready'
Assert (Test-StartupLog $healthy '2.3.0') 'Healthy startup rejected'
Write-Output 'PASS startup log: version, packaged, the window reached its service'
$visible = '{"timestamp":"2026-12-01T22:28:39.505Z","level":"info","scope":"main","data":["main window visible",{"window":"main"}]}'
foreach ($case in @(
    @{ line=$visible; revealed=$true },
    @{ line=$visible.Replace('"main","data"', '"renderer","data"'); revealed=$false },
    @{ line=$visible.Replace('"info"', '"warn"'); revealed=$false },
    @{ line=$visible.Replace('"main window visible",{"window":"main"}', '"startup details",{"note":"main window visible"}'); revealed=$false },
    @{ line=$visible.TrimEnd('}'); revealed=$false }
)) {
    Assert ((Test-LogEvent (Convert-LogRecord $case.line) 'main window visible') -eq $case.revealed) "Unexpected window reveal result for $($case.line)"
}
Write-Output 'PASS window reveal: exact event, scope and level in a complete JSON record'
$netsh = @"

Protocol tcp Port Exclusion Ranges

Start Port    End Port
----------    --------
     28200       28299
     50000       50059     *

* - Administered port exclusions.

"@
Assert (Test-PortExcluded $netsh 28290) 'Reserved port missed'
Assert (Test-PortExcluded $netsh 28200) 'Range start missed'
Assert (Test-PortExcluded $netsh 50059) 'Administered range end missed'
Assert (-not (Test-PortExcluded $netsh 28300)) 'Free port reported reserved'
Assert (-not (Test-PortExcluded ($netsh -replace '(?m)^\s+\d+\s+\d+.*$', '') 28290)) 'Empty table reported a reservation'
Write-Output 'PASS excluded port ranges: inside, edges, administered, outside, empty table'
$install = 'C:\lab\run\installed'
foreach ($case in @(
    @{ process=@{ ProcessId=10; ExecutablePath='C:\x\AppData\Roaming\com.loginom.aiagent.dev\cli-stages\2.3.0-x64\loginom-ai-agent-cli.exe'; CommandLine='' }; service=10; role='service' },
    @{ process=@{ ProcessId=11; ExecutablePath='C:\x\AppData\Roaming\com.loginom.aiagent.dev\cli-stages\2.3.0-x64\loginom-ai-agent-cli.exe'; CommandLine='' }; service=0; role='service' },
    @{ process=@{ ProcessId=12; ExecutablePath="$install\resources\loginom\bin\node.exe"; CommandLine="`"$install\resources\loginom\bin\node.exe`" --use-system-ca $install\resources\loginom\host\node-host.mjs" }; service=10; role='node-host' },
    @{ process=@{ ProcessId=13; ExecutablePath="$install\resources\loginom\bin\node.exe"; CommandLine="node.exe $install\resources\loginom\runtime\src\knowledge-entry.mjs" }; service=10; role='help' },
    @{ process=@{ ProcessId=14; ExecutablePath="$install\resources\loginom\browsers\chromium-1246\chrome-win64\chrome.exe"; CommandLine='chrome.exe --type=renderer' }; service=10; role='browser' },
    @{ process=@{ ProcessId=15; ExecutablePath="$install\resources\loginom\ripgrep\rg.exe"; CommandLine='rg.exe' }; service=10; role='runtime' },
    @{ process=@{ ProcessId=16; ExecutablePath="$install\loginom-ai-agent-dev.exe"; CommandLine='loginom-ai-agent-dev.exe --type=gpu-process' }; service=10; role='electron' },
    @{ process=@{ ProcessId=17; ExecutablePath='C:\Windows\System32\conhost.exe'; CommandLine='conhost.exe 0x4' }; service=10; role='other' },
    @{ process=@{ ProcessId=18; ExecutablePath="$install-old\loginom-ai-agent-dev.exe"; CommandLine='' }; service=10; role='other' }
)) {
    $actual = Get-ProcessRole ([pscustomobject]$case.process) $case.service $install
    Assert ($actual -eq $case.role) "process $($case.process.ProcessId): expected $($case.role), actual $actual"
}
Write-Output 'PASS process roles: service by registration and stage copy, Node host, Help, browser, runtime, Electron, foreign'
$userData = 'C:\lab\user-data'
function Process-Table {
    @{ ProcessId=17; ParentProcessId=13; CreationTime=30; Name='conhost.exe' }
    @{ ProcessId=21; ParentProcessId=11; CreationTime=10; Name='winlogon.exe' }
    @{ ProcessId=23; ParentProcessId=21; CreationTime=15; Name='dwm.exe' }
    @{ ProcessId=25; ParentProcessId=11; CreationTime=$null; Name='unknown.exe' }
    @{ ProcessId=27; ParentProcessId=19; CreationTime=40; Name='unknown-parent-time.exe' }
    @{ ProcessId=11; ParentProcessId=0; CreationTime=20; Name='app.exe' }
    @{ ProcessId=13; ParentProcessId=0; CreationTime=25; ExecutablePath="$userData\cli-stages\loginom-ai-agent-cli.exe" }
    @{ ProcessId=19; ParentProcessId=0; CreationTime=$null; ExecutablePath="$install\resources\loginom\bin\node.exe"; CommandLine='node.exe node-host.mjs' }
}
$owned = @(Owned 11 0 | ForEach-Object { "$($_.pid):$($_.role)" } | Sort-Object)
Assert (($owned -join ' ') -eq '11:other 13:service 17:other 19:node-host') "Wrong owned processes: $owned"
Write-Output 'PASS process ownership: reused parent PID, missing times, real conhost and executable paths'
$startup = '{"timestamp":"2026-12-01T22:28:38.109Z","level":"info","scope":"crash","data":["crash reporter started",{"path":"C:\\lab\\profile\\desktop\\Crashpad"}]}'
$crash = '{"timestamp":"2026-12-01T22:28:41.109Z","level":"error","data":["previous session ended unexpectedly"]}'
Assert (Test-CrashLog ($startup + "`r`n")) 'Normal crash setup rejected'
Assert (-not (Test-CrashLog ($startup + "`n" + $crash))) 'Unexpected crash record accepted'
Assert (Test-CrashLog '') 'Empty crash log rejected'
Assert (-not (Test-CrashLog ($startup + "`nunexpected metadata"))) 'Unexpected crash-log content accepted'
Assert (-not (Test-CrashLog $startup.TrimEnd('}'))) 'Incomplete crash setup accepted'
Write-Output 'PASS crash records'
Assert (Test-ErrorLogLine $crash) 'Desktop JSON error missed'
Assert (Test-ErrorLogLine '{"level":"FATAL","data":["service stopped"]}') 'Service JSON fatal error missed'
Assert (-not (Test-ErrorLogLine '{"level":"info","data":["diagnostic",{"level":"error"}]}')) 'Context mistaken for error level'
Write-Output 'PASS error lines: top-level Desktop and service log levels'
$root = Join-Path ([IO.Path]::GetTempPath()) ('windows-smoke-regression-' + [guid]::NewGuid().ToString('N'))
try {
    New-Item -ItemType Directory -Path $root | Out-Null
    $path = Join-Path $root 'payload.asar'
    [IO.File]::WriteAllBytes($path, ([byte[]]@(0,1,0,1) + [Text.Encoding]::UTF8.GetBytes('mcp.loginom.ai') + [byte[]]@(0,1,0,1)))
    Assert (Test-RetiredEndpoint $root $RipgrepPath) 'Binary retired endpoint missed'
    [IO.File]::WriteAllText($path, 'https://app.loginom.ai/resources/help')
    Assert (-not (Test-RetiredEndpoint $root $RipgrepPath)) 'Clean payload rejected'
    Write-Output 'PASS retired endpoint scan of binary payloads'

    $service = New-Item -ItemType Directory -Path (Join-Path $root 'service')
    $stop = '{"timestamp":"2026-12-01T22:28:43.727Z","level":"INFO","data":["shutdown started",{"reason":"service stop"},{}]}'
    Set-Content -LiteralPath (Join-Path $service.FullName 'service-21-other.log') -Value $stop -Encoding UTF8
    Assert ((Stop-Requests $root 42) -eq 0) 'Another service stop was counted'
    Set-Content -LiteralPath (Join-Path $service.FullName 'service-42-current.log') -Value @($stop, $stop.Replace('"reason":"service stop"', '"signal":"SIGTERM"')) -Encoding UTF8
    Assert ((Stop-Requests $root 42) -eq 1) 'Expected precisely one shutdown started by a service stop request'
    Write-Output 'PASS service stop request: exact reason and process'

    $logs = Join-Path $root 'profile/logs'
    $prior = New-Item -ItemType Directory -Path (Join-Path $logs '0.4') -Force
    $legacy = "[2026-11-23 20:00:00.000] [info]  (crash) crash reporter started { path: 'C:\lab\profile\Crashpad' }"
    $priorCrash = Join-Path $prior.FullName 'crash.log'
    [IO.File]::WriteAllText($priorCrash, $legacy)
    [IO.File]::WriteAllText((Join-Path $prior.FullName 'renderer.log'), '[error] earlier renderer error')
    $existingLogs = @(Get-LogFiles $logs | ForEach-Object FullName)

    $healthyRun = New-Item -ItemType Directory -Path (Join-Path $logs 'current')
    [IO.File]::WriteAllText((Join-Path $healthyRun.FullName 'crash.log'), $startup)
    [IO.File]::WriteAllText((Join-Path $healthyRun.FullName 'main.log'), $start)
    $checks = [Collections.Generic.List[object]]::new()
    Check-Logs $logs $existingLogs
    Assert (($checks | Where-Object id -eq 'no-crash-events').status -eq 'PASS') 'Legacy crash log failed a healthy run'
    Assert (($checks | Where-Object id -eq 'no-error-lines').status -eq 'PASS') 'Legacy renderer log failed a healthy run'
    Assert ([IO.File]::ReadAllText($priorCrash) -ceq $legacy) 'Legacy crash log changed'

    $earlyRun = New-Item -ItemType Directory -Path (Join-Path $logs 'before-main')
    $earlyCrash = Join-Path $earlyRun.FullName 'crash.log'
    [IO.File]::WriteAllText($earlyCrash, $crash)
    $checks.Clear()
    Check-Logs $logs $existingLogs
    $crashCheck = $checks | Where-Object id -eq 'no-crash-events'
    Assert ($crashCheck.status -eq 'FAIL' -and $crashCheck.detail.EndsWith($earlyCrash)) 'Early crash without main.log was missed'
    Assert (($checks | Where-Object id -eq 'no-error-lines').status -eq 'FAIL') 'An error from the current smoke was missed'
    Write-Output 'PASS connection profile logs: legacy files preserved, early crash and current errors reported'
} finally { Remove-Item -LiteralPath $root -Recurse -Force }
Write-Host 'PASS: Windows installed smoke regression checks'
exit 0
