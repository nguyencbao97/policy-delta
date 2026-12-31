#Requires -Version 7.0
# Run in a fresh shell with pwsh -NoProfile -File ./tests/export.test.ps1
# The three local functions stand in for the SDK. No sign-in or network required.
$ErrorActionPreference = 'Stop'
$exporter = Join-Path $PSScriptRoot '../scripts/Export-CaSnapshot.ps1'
$base = 'https://graph.microsoft.com/v1.0/identity/conditionalAccess/policies'
$second = $base + '?$skiptoken=abc%2Bdef'
$memory = @{
    Requests = [Collections.Generic.List[string]]::new()
    Replies = [Collections.Generic.Queue[string]]::new()
    Connected = $false
}

function Connect-MgGraph {
    param([string[]]$Scopes, $Environment, $ContextScope, [switch]$NoWelcome, $TenantId)
    if (($Scopes -join ',') -ne 'Policy.Read.All' -or $Environment -ne 'Global' -or $ContextScope -ne 'Process') {
        throw 'Unexpected Graph scope or environment.'
    }
    $memory.Connected = $true
}

function Invoke-MgGraphRequest {
    param($Method, $Uri, $OutputType)
    if (-not $memory.Connected -or $Method -ne 'GET' -or $OutputType -ne 'Json') {
        throw 'Unexpected request.'
    }
    $memory.Requests.Add($Uri)
    return $memory.Replies.Dequeue()
}

function Disconnect-MgGraph {
    $memory.Connected = $false
}

function Expect-Failure {
    param([scriptblock]$Action, [string]$Message)
    try { & $Action }
    catch {
        if ($_.Exception.Message -notlike "*$Message*") { throw }
        return
    }
    throw "Expected an error containing '$Message'."
}

$work = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
[IO.Directory]::CreateDirectory($work) | Out-Null
try {
    $out = Join-Path $work 'test.json'
    $memory.Replies.Enqueue('{"@odata.context":"omit","value":[{"id":"first","groups":["one"]}],"@odata.nextLink":"' + $second + '"}')
    $memory.Replies.Enqueue('{"value":[{"id":"second"}]}')
    & $exporter -Path $out | Out-Null
    $expected = '{"value":[{"id":"first","groups":["one"]},{"id":"second"}]}'
    if ([IO.File]::ReadAllText($out) -cne $expected) { throw 'Wrong snapshot or leaked envelope.' }
    if (($memory.Requests -join '|') -cne "$base|$second" -or $memory.Connected) { throw 'Paging or logout failed.' }
    Expect-Failure { & $exporter -Path $out } 'already exists'
    if ([IO.File]::ReadAllText($out) -cne $expected) { throw 'Overwrote existing snapshot.' }

    $bad = Join-Path $work 'bad.json'
    $memory.Replies.Enqueue('{"value":[],"@odata.nextLink":"https://example.invalid/policies"}')
    Expect-Failure { & $exporter -Path $bad } 'Unexpected Graph next link'
    if ($memory.Requests.Count -ne 3 -or $memory.Connected -or (Test-Path $bad)) { throw 'Unsafe redirect or partial output.' }

    $cycle = '{"value":[],"@odata.nextLink":"' + $second + '"}'
    $memory.Replies.Enqueue($cycle)
    $memory.Replies.Enqueue($cycle)
    Expect-Failure { & $exporter -Path $bad } 'Repeated or excessive'
    if ($memory.Connected -or (Test-Path $bad)) { throw 'Cycle left a login or partial file.' }

    $empty = Join-Path $work 'empty.json'
    $memory.Replies.Enqueue('{"value":[]}')
    & $exporter -Path $empty | Out-Null
    if ([IO.File]::ReadAllText($empty) -cne '{"value":[]}') { throw 'Empty result was not an array.' }
    Write-Output 'Offline exporter checks passed.'
}
finally {
    [IO.Directory]::Delete($work, $true)
}
