#Requires -Version 7.0
<#
.SYNOPSIS
Read Conditional Access policies from Microsoft Graph into a new JSON file.
.DESCRIPTION
Requires Microsoft.Graph.Authentication, delegated Policy.Read.All and a
supported Entra role. Use the global cloud and a separate PowerShell process.
Policy names, assignments and object IDs are sensitive. Store exports privately.
.EXAMPLE
pwsh -NoProfile -File ./scripts/Export-CaSnapshot.ps1 -Path ../before.json
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string]$Path,
    [guid]$TenantId
)

$ErrorActionPreference = 'Stop'
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
$directory = [IO.Path]::GetDirectoryName($target)
if ([IO.Path]::GetExtension($target) -ne '.json') { throw 'Choose a .json file.' }
if (-not [IO.Directory]::Exists($directory)) { throw 'Create the destination directory first.' }
if (Test-Path -LiteralPath $target) { throw 'The destination already exists. Choose a new filename.' }

$auth = @{
    Scopes       = @('Policy.Read.All')
    Environment  = 'Global'
    ContextScope = 'Process'
    NoWelcome    = $true
}
if ($PSBoundParameters.ContainsKey('TenantId')) { $auth.TenantId = $TenantId.ToString() }

$endpoint = 'https://graph.microsoft.com/v1.0/identity/conditionalAccess/policies'
$uri = $endpoint
$visited = [Collections.Generic.HashSet[string]]::new()
$policies = [Collections.Generic.List[string]]::new()
Connect-MgGraph @auth | Out-Null
try {
    while ($uri) {
        if (-not $visited.Add($uri) -or $visited.Count -gt 1000) {
            throw 'Repeated or excessive Graph pages. No snapshot written.'
        }
        $raw = Invoke-MgGraphRequest -Method GET -Uri $uri -OutputType Json
        $page = [System.Text.Json.JsonDocument]::Parse([string]$raw)
        try {
            # Preserve policy JSON, including nested arrays and date-like names.
            # Omit the response envelope, paging tokens and sign-in context.
            $root = $page.RootElement
            foreach ($policy in $root.GetProperty('value').EnumerateArray()) {
                $policies.Add($policy.GetRawText())
            }
            $uri = $null
            $link = [System.Text.Json.JsonElement]::new()
            if ($root.TryGetProperty('@odata.nextLink', [ref]$link)) {
                $uri = $link.GetString()
                # Preserve the complete query but never follow a different endpoint.
                if (-not $uri -or -not $uri.StartsWith($endpoint + '?', [StringComparison]::OrdinalIgnoreCase)) {
                    throw 'Unexpected Graph next link. No snapshot written.'
                }
            }
        }
        finally {
            $page.Dispose()
        }
    }
}
finally {
    Disconnect-MgGraph | Out-Null
}

$json = '{"value":[' + ($policies -join ',') + ']}'
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
if ($bytes.Length -gt 5MB) { throw 'Snapshot exceeds the PolicyDelta 5 MiB input limit.' }

# Move only a finished file into place. File.Move refuses to overwrite even if
# another process creates the destination while Graph pages are being fetched.
$temp = [IO.Path]::Combine($directory, [IO.Path]::GetRandomFileName())
$stream = [IO.File]::Open($temp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
    try { $stream.Write($bytes, 0, $bytes.Length) }
    finally { $stream.Dispose() }
    [IO.File]::Move($temp, $target)
}
finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
}
Write-Output "Saved $($policies.Count) policies."
