param(
  [ValidateSet('debug', 'release')]
  [string]$Configuration = 'debug'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$companion = Join-Path $projectRoot "src-tauri\target\$Configuration\lightr-browser-mcp.exe"
if (-not (Test-Path -LiteralPath $companion -PathType Leaf)) {
  throw "Companion MCP artifact is missing: $companion"
}

# The companion only contacts the socket on tools/call, and that one case is
# expected to fail. Keep the endpoint/token local and non-secret for CI logs.
# 127.0.0.1:9 (discard) is normally closed, so the bridge connect fails fast.
$dummyArgs = '--socket 127.0.0.1:9 --token smoke --conn-id smoke'

$initializeRequest = '{"jsonrpc":"2.0","id":"smoke-init","method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0.0.0"}}}'
$toolsListRequest = '{"jsonrpc":"2.0","id":"smoke-tools-list","method":"tools/list","params":{}}'
$unknownToolRequest = '{"jsonrpc":"2.0","id":"smoke-unknown-tool","method":"tools/call","params":{"name":"browser_unknown","arguments":{}}}'
$unpairedRefRequest = '{"jsonrpc":"2.0","id":"smoke-unpaired-ref","method":"tools/call","params":{"name":"browser_screenshot","arguments":{"tabId":"tab-1","ref":"18"}}}'
$clickMissingGenerationRequest = '{"jsonrpc":"2.0","id":"smoke-click-missing-generation","method":"tools/call","params":{"name":"browser_click","arguments":{"tabId":"tab-1","ref":"s0e1"}}}'
$typeMissingTextRequest = '{"jsonrpc":"2.0","id":"smoke-type-missing-text","method":"tools/call","params":{"name":"browser_type","arguments":{"tabId":"tab-1","generation":"g","ref":"s0e1"}}}'
$pressMissingKeyRequest = '{"jsonrpc":"2.0","id":"smoke-press-missing-key","method":"tools/call","params":{"name":"browser_press_key","arguments":{"tabId":"tab-1","generation":"g"}}}'
$selectEmptyValuesRequest = '{"jsonrpc":"2.0","id":"smoke-select-empty-values","method":"tools/call","params":{"name":"browser_select_option","arguments":{"tabId":"tab-1","generation":"g","ref":"s0e1","values":[]}}}'
$evalMissingCodeRequest = '{"jsonrpc":"2.0","id":"smoke-eval-missing-code","method":"tools/call","params":{"name":"browser_eval","arguments":{"tabId":"tab-1"}}}'
$evalBlankCodeRequest = '{"jsonrpc":"2.0","id":"smoke-eval-blank-code","method":"tools/call","params":{"name":"browser_eval","arguments":{"tabId":"tab-1","code":"   "}}}'
$bridgeFailureRequest = '{"jsonrpc":"2.0","id":"smoke-bridge-failure","method":"tools/call","params":{"name":"browser_snapshot","arguments":{"tabId":"tab-1"}}}'
$openTabMissingUrlRequest = '{"jsonrpc":"2.0","id":"smoke-open-missing-url","method":"tools/call","params":{"name":"browser_open_tab","arguments":{}}}'
$longUrl = ('x' * 2049)
$openTabLongUrlRequest = "{`"jsonrpc`":`"2.0`",`"id`":`"smoke-open-long-url`",`"method`":`"tools/call`",`"params`":{`"name`":`"browser_open_tab`",`"arguments`":{`"url`":`"$longUrl`"}}}"
$navigateMissingUrlRequest = '{"jsonrpc":"2.0","id":"smoke-navigate-missing-url","method":"tools/call","params":{"name":"browser_navigate","arguments":{"tabId":"tab-1"}}}'
$closeTabMissingIdRequest = '{"jsonrpc":"2.0","id":"smoke-close-missing-id","method":"tools/call","params":{"name":"browser_close_tab","arguments":{}}}'

$expectedTools = @(
  'browser_list_tabs',
  'browser_snapshot',
  'browser_console_messages',
  'browser_screenshot',
  'browser_open_tab',
  'browser_navigate',
  'browser_close_tab',
  'browser_click',
  'browser_hover',
  'browser_type',
  'browser_press_key',
  'browser_select_option',
  'browser_eval'
)

# MCP stdio is UTF-8 by spec. Windows PowerShell 5.1 decodes child stdout with
# the console code page instead (936 on zh-CN), which turns multi-byte
# characters into mojibake and can consume a following '{' / '}' as a
# double-byte trail byte - ConvertFrom-Json then fails inside the payload.
# Launch the companion directly and force UTF-8 decoding of its stdout.
function Invoke-Companion {
  param(
    [Parameter(Mandatory)][string]$ToolsEnabled,
    [Parameter(Mandatory)][string]$Payload
  )

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $companion
  $psi.Arguments = "$dummyArgs --tools-enabled $ToolsEnabled"
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding $false

  # Windows PowerShell 5.1 builds Process.StandardInput from Console.InputEncoding
  # and .NET Framework has no StandardInputEncoding knob. When that encoding emits
  # a BOM, the companion's UTF-8 line reader rejects the first line and silently
  # drops the request. Force a BOM-less UTF-8 writer; PowerShell 7 already does.
  $previousInputEncoding = [Console]::InputEncoding
  try {
    [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
  } catch {
    # Hosts without a console may refuse the change; keep the host default.
  }

  try {
    $process = [System.Diagnostics.Process]::Start($psi)
    try {
      $readTask = $process.StandardOutput.ReadToEndAsync()
      $process.StandardInput.WriteLine($Payload)
      $process.StandardInput.Close()

      # 30s covers the socket timeout on the bridge-failure case; a hung
      # companion must fail the smoke instead of blocking forever.
      if (-not $readTask.Wait(30000)) {
        $process.Kill()
        throw "Companion MCP did not answer within 30s: $companion"
      }
      $output = $readTask.Result
      if (-not $process.WaitForExit(5000)) {
        $process.Kill()
        throw "Companion MCP did not exit after stdin closed: $companion"
      }
      $exitCode = $process.ExitCode
    } finally {
      $process.Dispose()
    }
  } finally {
    [Console]::InputEncoding = $previousInputEncoding
  }

  $lines = @($output -split "`r?`n" | Where-Object { -not ([string]::IsNullOrWhiteSpace($_)) })
  $line = if ($lines.Count -gt 0) { $lines[0] } else { $null }
  if ($exitCode -ne 0) {
    throw "Companion MCP exited with code ${exitCode}: $companion"
  }
  if ([string]::IsNullOrWhiteSpace($line)) {
    throw "Companion MCP did not return a response: $companion"
  }
  return $line | ConvertFrom-Json
}

# --- a. initialize ---------------------------------------------------------
$init = Invoke-Companion -ToolsEnabled 'true' -Payload $initializeRequest
if ($init.result.protocolVersion -ne '2024-11-05') {
  throw "initialize.protocolVersion mismatch: $($init.result.protocolVersion)"
}
if ($init.result.serverInfo.name -ne 'lightr-browser') {
  throw "initialize.serverInfo.name mismatch: $($init.result.serverInfo.name)"
}

# --- b. tools/list enabled -------------------------------------------------
$list = Invoke-Companion -ToolsEnabled 'true' -Payload $toolsListRequest
$names = @($list.result.tools | ForEach-Object { $_.name })
if ($names.Count -ne 13) {
  throw "tools/list (enabled) returned $($names.Count) tools, expected 13: $($names -join ', ')"
}
$missing = @($expectedTools | Where-Object { $_ -notin $names })
if ($missing.Count -gt 0) {
  throw "tools/list (enabled) is missing: $($missing -join ', ')"
}
$extra = @($names | Where-Object { $_ -notin $expectedTools })
if ($extra.Count -gt 0) {
  throw "tools/list (enabled) has unexpected tools: $($extra -join ', ')"
}

# --- c. tools/list disabled ------------------------------------------------
$disabled = Invoke-Companion -ToolsEnabled 'false' -Payload $toolsListRequest
$disabledNames = @($disabled.result.tools | ForEach-Object { $_.name })
if ($disabledNames.Count -ne 0) {
  throw "tools/list (disabled) returned $($disabledNames.Count) tools: $($disabledNames -join ', ')"
}

# --- d. unknown tool -------------------------------------------------------
$unknown = Invoke-Companion -ToolsEnabled 'true' -Payload $unknownToolRequest
if ($null -eq $unknown.error) {
  throw 'tools/call with an unknown tool did not return a JSON-RPC error'
}
if ($unknown.error.code -ne -32602) {
  throw "tools/call with an unknown tool returned error code $($unknown.error.code), expected -32602"
}

# --- e. generation/ref must pair ------------------------------------------
$unpaired = Invoke-Companion -ToolsEnabled 'true' -Payload $unpairedRefRequest
if ($null -eq $unpaired.error) {
  throw 'tools/call with ref but no generation did not return a JSON-RPC error'
}
if ($unpaired.error.code -ne -32602) {
  throw "tools/call with ref but no generation returned error code $($unpaired.error.code), expected -32602"
}

# --- f. unreachable bridge is a tool-level (isError) result ----------------
$failure = Invoke-Companion -ToolsEnabled 'true' -Payload $bridgeFailureRequest
if ($null -ne $failure.error) {
  throw "tools/call against an unreachable bridge returned a JSON-RPC error: $($failure.error.message)"
}
if ($failure.result.isError -ne $true) {
  throw 'tools/call against an unreachable bridge did not set result.isError = true'
}

# --- g. open_tab requires url --------------------------------------------
$missingUrl = Invoke-Companion -ToolsEnabled 'true' -Payload $openTabMissingUrlRequest
if ($missingUrl.error.code -ne -32602) {
  throw "browser_open_tab without url returned error code $($missingUrl.error.code), expected -32602"
}

# --- h. open_tab url length boundary (2049 > 2048) -----------------------
$longUrlResult = Invoke-Companion -ToolsEnabled 'true' -Payload $openTabLongUrlRequest
if ($longUrlResult.error.code -ne -32602) {
  throw "browser_open_tab with a 2049-char url returned error code $($longUrlResult.error.code), expected -32602"
}

# --- i. navigate requires both tabId and url -----------------------------
$navigateMissingUrl = Invoke-Companion -ToolsEnabled 'true' -Payload $navigateMissingUrlRequest
if ($navigateMissingUrl.error.code -ne -32602) {
  throw "browser_navigate without url returned error code $($navigateMissingUrl.error.code), expected -32602"
}

# --- j. close_tab requires tabId -----------------------------------------
$closeMissingId = Invoke-Companion -ToolsEnabled 'true' -Payload $closeTabMissingIdRequest
if ($closeMissingId.error.code -ne -32602) {
  throw "browser_close_tab without tabId returned error code $($closeMissingId.error.code), expected -32602"
}

# --- k. action tools require generation / ref / text / key / values ------
foreach ($case in @(
  @{ Name = 'browser_click without generation'; Payload = $clickMissingGenerationRequest },
  @{ Name = 'browser_type without text'; Payload = $typeMissingTextRequest },
  @{ Name = 'browser_press_key without key'; Payload = $pressMissingKeyRequest },
  @{ Name = 'browser_select_option with no values'; Payload = $selectEmptyValuesRequest },
  @{ Name = 'browser_eval without code'; Payload = $evalMissingCodeRequest },
  @{ Name = 'browser_eval with blank code'; Payload = $evalBlankCodeRequest }
)) {
  $result = Invoke-Companion -ToolsEnabled 'true' -Payload $case.Payload
  if ($result.error.code -ne -32602) {
    throw "$($case.Name) returned error code $($result.error.code), expected -32602"
  }
}

Write-Host "Companion browser MCP smoke passed ($Configuration): $companion"
Write-Host "  initialize / tools-list enabled($($names.Count)) / tools-list disabled(0) / unknown tool(-32602) / unpaired ref(-32602) / nav params(-32602) / action params(-32602) / bridge failure(isError)"
