<#
  Shows the built website on this computer at http://localhost:8080/

  It sends the security headers written in public\_headers, as a host that reads that
  file does, apart from the two rules that force https, which cannot work on localhost.
  So a page that works here works on such a host too.

  Start it with:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\preview.ps1
  Stop it with Ctrl+C or by closing the window.
  It only listens on this computer: nobody else on the network can reach it.
#>
param(
  [int]$Port = 8080,
  [string]$Root = '',
  [switch]$NoBrowser,
  # The settings below are only used by the automated checks (tools\test.ps1).
  #   -ProbeDir      also serves the test files in that folder under /__test/
  #   -InjectProbe   adds the two probe scripts to every page it serves
  #   -AllowFraming  lets the test page show the site inside a frame
  [string]$ProbeDir = '',
  [switch]$InjectProbe,
  [switch]$AllowFraming
)

$ErrorActionPreference = 'Stop'

if (-not $Root) { $Root = Join-Path (Split-Path -Parent $PSScriptRoot) 'public' }
if (-not (Test-Path $Root -PathType Container)) {
  Write-Host "Nothing to show yet: the folder $Root does not exist. Run tools\build.ps1 first." -ForegroundColor Yellow
  exit 1
}
$Root = (Resolve-Path $Root).Path.TrimEnd('\')
if ($ProbeDir) { $ProbeDir = (Resolve-Path $ProbeDir).Path.TrimEnd('\') }

$types = @{
  '.html' = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'text/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.xml'  = 'application/xml; charset=utf-8'
  '.txt'  = 'text/plain; charset=utf-8'
  '.svg'  = 'image/svg+xml'
  '.jpg'  = 'image/jpeg'
  '.jpeg' = 'image/jpeg'
  '.png'  = 'image/png'
  '.webp' = 'image/webp'
  '.ico'  = 'image/x-icon'
  '.woff2' = 'font/woff2'
}

# Reads the _headers file the hosts use: a path on its own line, then indented "Name: value" lines.
function Read-HeaderRules {
  $file = Join-Path $Root '_headers'
  $rules = New-Object System.Collections.ArrayList
  if (-not (Test-Path $file)) { return ,$rules }
  $current = $null
  foreach ($line in [System.IO.File]::ReadAllLines($file)) {
    if ($line.Trim() -eq '' -or $line.TrimStart().StartsWith('#')) { continue }
    if ($line -match '^\S') {
      $pattern = '^' + [regex]::Escape($line.Trim()).Replace('\*', '.*') + '$'
      $current = @{ Pattern = $pattern; Headers = (New-Object System.Collections.ArrayList) }
      [void]$rules.Add($current)
    }
    elseif ($current -and $line -match '^\s+([^:\s][^:]*):\s*(.*)$') {
      [void]$current.Headers.Add(@($Matches[1].Trim(), $Matches[2].Trim()))
    }
  }
  return ,$rules
}

$rules = Read-HeaderRules

function Send-Bytes($response, [byte[]]$bytes, [bool]$withBody) {
  $response.ContentLength64 = $bytes.Length
  if ($withBody) { $response.OutputStream.Write($bytes, 0, $bytes.Length) }
  $response.Close()
}

function Send-Response($context) {
  $request = $context.Request
  $response = $context.Response
  $path = [System.Uri]::UnescapeDataString($request.Url.AbsolutePath)
  $withBody = $request.HttpMethod -ne 'HEAD'

  if ($request.HttpMethod -ne 'GET' -and $request.HttpMethod -ne 'HEAD') {
    $response.StatusCode = 405
    $response.Close()
    return
  }

  $isProbe = $ProbeDir -and $path.StartsWith('/__test/')
  $base = if ($isProbe) { $ProbeDir } else { $Root }
  $relative = if ($isProbe) { $path.Substring(8) } else { $path.TrimStart('/') }
  $file = $null

  # Never serve anything outside the folder, whatever the address says.
  # An address with characters that cannot be in a file name simply is not found.
  $candidate = $null
  try { $candidate = [System.IO.Path]::GetFullPath((Join-Path $base ($relative -replace '/', '\'))) } catch { $candidate = $null }
  if ($candidate -and ($candidate -eq $base -or $candidate.StartsWith($base + '\', [System.StringComparison]::OrdinalIgnoreCase))) {
    try {
      if (Test-Path -LiteralPath $candidate -PathType Container) {
        if (-not $path.EndsWith('/')) {
          # Send the browser to the folder's proper address. It is rebuilt from the real folder name,
          # so nothing typed into the address can turn this into a redirect to another website.
          $parts = @($candidate.Substring($base.Length).Split('\') | Where-Object { $_ } | ForEach-Object { [System.Uri]::EscapeDataString($_) })
          $prefix = if ($isProbe) { '/__test/' } else { '/' }
          $response.StatusCode = 301
          $response.RedirectLocation = $prefix + ($parts -join '/') + $(if ($parts.Count) { '/' } else { '' }) + $request.Url.Query
          $response.Close()
          return
        }
        $candidate = Join-Path $candidate 'index.html'
      }
      if (Test-Path -LiteralPath $candidate -PathType Leaf) { $file = $candidate }
    } catch { $file = $null }
  }

  $status = 200
  if (-not $file) {
    $status = 404
    $notFound = Join-Path $Root '404.html'
    if (Test-Path $notFound) { $file = $notFound }
  }
  $response.StatusCode = $status

  if (-not $isProbe) {
    foreach ($rule in $rules) {
      if ($path -notmatch $rule.Pattern) { continue }
      foreach ($header in $rule.Headers) {
        $name = $header[0]; $value = $header[1]
        if ($AllowFraming) {
          if ($name -eq 'X-Frame-Options') { continue }
          if ($name -eq 'Content-Security-Policy') { $value = $value.Replace("frame-ancestors 'none'", "frame-ancestors 'self'") }
        }
        # This directive would send every request to https://localhost, which does not exist.
        if ($name -eq 'Content-Security-Policy') { $value = ($value -replace ';?\s*upgrade-insecure-requests', '') }
        if ($name -eq 'Strict-Transport-Security') { continue }
        $response.AddHeader($name, $value)
      }
    }
  }

  if (-not $file) {
    $response.ContentType = 'text/plain; charset=utf-8'
    Send-Bytes $response ([System.Text.Encoding]::UTF8.GetBytes('Not found')) $withBody
    return
  }

  $extension = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
  $response.ContentType = if ($types.ContainsKey($extension)) { $types[$extension] } else { 'application/octet-stream' }
  $bytes = [System.IO.File]::ReadAllBytes($file)

  if ($InjectProbe -and $ProbeDir -and -not $isProbe -and $extension -eq '.html') {
    $html = [System.Text.Encoding]::UTF8.GetString($bytes)
    $html = $html.Replace('<head>', '<head><script src="/__test/probe-early.js"></script>')
    $html = $html.Replace('</body>', '<script src="/__test/probe.js" defer></script></body>')
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($html)
  }

  # Text files are sent compressed when the browser accepts it, as web hosts do.
  $isText = @('.html', '.css', '.js', '.json', '.xml', '.txt', '.svg') -contains $extension
  if ($isText -and $bytes.Length -gt 1024 -and ([string]$request.Headers['Accept-Encoding']) -match 'gzip') {
    $packed = New-Object System.IO.MemoryStream
    $gzip = New-Object System.IO.Compression.GZipStream($packed, [System.IO.Compression.CompressionMode]::Compress, $true)
    $gzip.Write($bytes, 0, $bytes.Length)
    $gzip.Close()
    $bytes = $packed.ToArray()
    $packed.Dispose()
    $response.AddHeader('Content-Encoding', 'gzip')
    $response.AddHeader('Vary', 'Accept-Encoding')
  }

  Send-Bytes $response $bytes $withBody
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
try { $listener.Start() }
catch {
  Write-Host "Could not start on port $Port. Something else may be using it. Try: tools\preview.ps1 -Port 8090" -ForegroundColor Yellow
  exit 1
}

Write-Host ''
Write-Host "  Your site is showing at  http://localhost:$Port/" -ForegroundColor Green
Write-Host '  Leave this window open while you look. Press Ctrl+C to stop.'
Write-Host ''
if (-not $NoBrowser) { Start-Process "http://localhost:$Port/" }

try {
  while ($listener.IsListening) {
    $task = $listener.GetContextAsync()
    while (-not $task.Wait(250)) { }
    $context = $task.Result
    try { Send-Response $context }
    catch { try { $context.Response.Abort() } catch { } }
  }
}
finally {
  $listener.Stop()
  $listener.Close()
}
