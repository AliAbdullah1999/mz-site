<#
  Tests the website in a real browser (Google Chrome or Microsoft Edge; no window is shown).

  What it does
    1. Builds temporary copies of the site: with nothing optional switched on, with Google
       Analytics on, with Tag Manager on, with advertising on, with an AdSense account
       connected but ads off, and with everything on (web address, Analytics, advertising, prices).
    2. Shows their pages at phone, tablet and desktop width (every page of the first copy at
       all three), presses the buttons, fills in the order form, makes privacy choices, tries
       hostile input, and writes down what happened.
    3. Measures how fast the main pages load on a slow phone connection.

  Safe by design
    - The copies use made-up IDs (G-TEST000000 and so on). They exist only in a temporary
      folder that is deleted at the end. The real site and its settings are never changed.
    - The browser is started so that it can reach this computer only. Nothing is sent to
      Google, WhatsApp or anyone else, and nothing on the internet is tested.

  Run it with:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\test.ps1
  The complete run takes about twenty minutes. The result is printed, and saved in
  docs\test-report.txt
#>
param(
  [string]$Only = '',      # test only these copies, for example:  -Only plain,ga
  [switch]$SkipSpeed,      # leave out the loading-speed measurements
  [switch]$KeepFiles,      # do not delete the temporary folder afterwards
  [string]$Report = '',    # where the report is saved (default: docs\test-report.txt)
  [string]$Tests = '',     # run only these kinds of test, for example:  -Tests form,menu
  [int]$Limit = 0          # run at most this many browser tests per copy (for a quick try-out)
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web.Extensions

$tools = $PSScriptRoot
$project = Split-Path -Parent $tools
# Without -Report the report goes to docs\test-report.txt. A bare file name, or any path that does not
# start at a drive, counts from the folder the command was typed in.
if (-not $Report) { $Report = Join-Path $project 'docs\test-report.txt' }
else { $Report = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Report) }
$utf8 = New-Object System.Text.UTF8Encoding $false
$json = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$json.MaxJsonLength = [int]::MaxValue
$json.RecursionLimit = 200
$shell = Join-Path $PSHOME 'powershell.exe'

# Made-up values for the temporary copies. tools\tests\probe.js knows the same ones.
$GA_ID = 'G-TEST000000'
$GTM_ID = 'GTM-TEST000'
$ADS_CLIENT = 'ca-pub-0000000000000000'
$TEST_SITE = 'https://www.example.com'
$VERIFY_CODE = 'TESTCODE_abcdefghijklmnop_0123456789'
$TEST_SLOTS = @{ 'home-mid' = '1111111111'; 'shop-after-collection' = '2222222222'; 'article-end' = '3333333333' }
$GOOGLE_URLS = @{
  ga  = "https://www.googletagmanager.com/gtag/js?id=$GA_ID"
  gtm = "https://www.googletagmanager.com/gtm.js?id=$GTM_ID"
  ads = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=$ADS_CLIENT"
}

$variants = @(
  @{ Name = 'plain';   Flags = 'plain';                     About = 'nothing optional switched on, and no web address' },
  @{ Name = 'ga';      Flags = 'ga';                        About = 'Google Analytics switched on' },
  @{ Name = 'gtm';     Flags = 'gtm';                       About = 'Google Tag Manager switched on' },
  @{ Name = 'ads';     Flags = 'ads';                       About = 'advertising switched on' },
  @{ Name = 'account'; Flags = 'account';                   About = 'AdSense account connected, ads still off (waiting for approval)' },
  @{ Name = 'full';    Flags = 'live-ga-ads-priced-verify'; About = 'everything on: web address, Analytics, advertising, prices' }
)
if ($Only) {
  $wanted = $Only -split '\s*,\s*'
  $variants = @($variants | Where-Object { $wanted -contains $_.Name })
  if (-not $variants.Count) { Write-Host "Nothing to test: -Only must name one or more of plain, ga, gtm, ads, account, full." -ForegroundColor Yellow; exit 1 }
}

$browser = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $browser) { Write-Host 'These tests need Google Chrome or Microsoft Edge, and neither was found.' -ForegroundColor Yellow; exit 1 }

$work = Join-Path ([System.IO.Path]::GetTempPath()) ('mz-site-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force $work | Out-Null
$probeDir = Join-Path $work 'probe'
New-Item -ItemType Directory -Force $probeDir | Out-Null
Copy-Item -Path (Join-Path $tools 'tests\*') -Destination $probeDir -Force

$started = New-Object System.Collections.ArrayList     # every program this script starts, so it can stop exactly those
$rows = New-Object System.Collections.ArrayList        # one line per check
$notes = [ordered]@{}                                   # things worth reading that are not pass or fail
$startedAt = Get-Date

function Write-Utf8([string]$path, [string]$text) { [System.IO.File]::WriteAllText($path, $text, $utf8) }
function Read-Utf8([string]$path) { return [System.IO.File]::ReadAllText($path, $utf8) }

function Add-Row([string]$variant, [string]$job, [string]$test, [string]$where, [string]$name, [bool]$ok, [string]$detail) {
  [void]$rows.Add([pscustomobject]@{ Variant = $variant; Job = $job; Test = $test; Where = $where; Name = $name; Ok = $ok; Detail = $detail })
}

function Add-Note([string]$heading, [string]$line) {
  if (-not $notes.Contains($heading)) { $notes[$heading] = New-Object System.Collections.ArrayList }
  if (-not $notes[$heading].Contains($line)) { [void]$notes[$heading].Add($line) }
}

function Stop-Started {
  foreach ($process in @($started)) {
    try { if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -Confirm:$false -ErrorAction Stop } } catch { }
  }
  $started.Clear()
}

function Stop-One($process) {
  try { if ($process -and -not $process.HasExited) { Stop-Process -Id $process.Id -Force -Confirm:$false -ErrorAction Stop } } catch { }
  [void]$started.Remove($process)
}

function Get-FreePort {
  $listener = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = $listener.LocalEndpoint.Port
  $listener.Stop()
  return $port
}

# ------------------------------------------------------------------ temporary copies of the site

function New-TestBuild([hashtable]$variant) {
  $folder = Join-Path $work $variant.Name
  New-Item -ItemType Directory -Force $folder | Out-Null
  $flags = $variant.Flags -split '-'

  $config = (Read-Utf8 (Join-Path $project 'site.config.json')) | ConvertFrom-Json
  $config.siteUrl = $(if ($flags -contains 'live') { $TEST_SITE } else { '' })
  $config.verification.googleSearchConsole = $(if ($flags -contains 'verify') { $VERIFY_CODE } else { '' })
  $config.verification.bingWebmaster = ''
  $config.analytics.ga4MeasurementId = $(if ($flags -contains 'ga') { $GA_ID } else { '' })
  $config.analytics.gtmContainerId = $(if ($flags -contains 'gtm') { $GTM_ID } else { '' })
  $config.adsense.publisherId = $(if ($flags -contains 'ads' -or $flags -contains 'account') { $ADS_CLIENT } else { '' })
  $config.adsense.showAds = [bool]($flags -contains 'ads')
  foreach ($slot in @($config.adsense.slots.PSObject.Properties)) {
    $slot.Value = $(if ($flags -contains 'ads') { $TEST_SLOTS[$slot.Name] } else { '' })
  }
  $configPath = Join-Path $folder 'site.config.json'
  Write-Utf8 $configPath (ConvertTo-Json $config -Depth 8)

  $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $tools 'build.ps1'), '-Out', (Join-Path $folder 'public'), '-ConfigFile', $configPath, '-Quiet')
  $dataPath = Join-Path $project 'src\data\shop.json'
  if ($flags -contains 'priced') {
    # Made-up prices, to test how prices are shown. One design fully priced, one with a single
    # price for every size, one with only one size priced, one with none.
    $data = (Read-Utf8 $dataPath) | ConvertFrom-Json
    $set = @(
      @{ single = 3500; double = 4500; king = 5000; superking = 5500 },
      @{ single = 4000; double = 4000; king = 4000; superking = 4000 },
      @{ single = $null; double = 4200; king = $null; superking = $null },
      @{ single = $null; double = $null; king = $null; superking = $null }
    )
    for ($i = 0; $i -lt 4; $i++) {
      foreach ($size in 'single', 'double', 'king', 'superking') { $data.products[$i].prices.$size = $set[$i][$size] }
    }
    $data.mattressCovers[0].price = 1500
    $dataPath = Join-Path $folder 'shop.json'
    Write-Utf8 $dataPath (ConvertTo-Json $data -Depth 8)
    $arguments += @('-DataFile', $dataPath)
  }

  $output = (& $shell @arguments | Out-String)
  if ($LASTEXITCODE -ne 0) { throw "The test copy '$($variant.Name)' could not be built:`n$output" }
  return @{ Public = (Join-Path $folder 'public'); Config = $configPath; Data = $dataPath; Folder = $folder }
}

# The built shop data says which designs come in the four sizes, and which have one size and one price.
# The two kinds of design page work differently, so tests are run on one of each.
function Get-DesignPages([string]$public) {
  $text = (Read-Utf8 (Join-Path $public 'js\data.js')).Trim()
  $text = ($text -replace '^window\.MZ\s*=\s*', '') -replace ';\s*$', ''
  $shop = $json.DeserializeObject($text)
  $sized = @($shop['products'] | Where-Object { $_['sized'] } | ForEach-Object { '/' + $_['path'] })
  $fixed = @($shop['products'] | Where-Object { -not $_['sized'] } | ForEach-Object { '/' + $_['path'] })
  if (-not $sized.Count -or -not $fixed.Count) { throw 'The tests need at least one design that comes in sizes and one that has a single price.' }
  return @{ Sized = $sized[0]; Fixed = $fixed[0] }
}

function Get-PagePaths([string]$public) {
  return @(Get-ChildItem $public -Recurse -Filter 'index.html' | ForEach-Object {
      $relative = $_.DirectoryName.Substring($public.Length).Replace('\', '/')
      if ($relative) { "$relative/" } else { '/' }
    } | Sort-Object)
}

# ------------------------------------------------------------------ the local server and the browser

function Start-TestServer([string]$root, [bool]$forBrowserTests) {
  $port = Get-FreePort
  $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$tools\preview.ps1`"", '-Port', $port, '-Root', "`"$root`"", '-NoBrowser', '-ProbeDir', "`"$probeDir`"")
  if ($forBrowserTests) { $arguments += @('-InjectProbe', '-AllowFraming') }
  $log = Join-Path $work "server-$port"
  $process = Start-Process -FilePath $shell -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput "$log.out" -RedirectStandardError "$log.err"
  [void]$started.Add($process)
  for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 250
    if ($process.HasExited) { break }
    try {
      $answer = Invoke-WebRequest -Uri "http://localhost:$port/robots.txt" -UseBasicParsing -TimeoutSec 2
      if ($answer.StatusCode -eq 200) { return @{ Process = $process; Port = $port; Base = "http://localhost:$port" } }
    } catch { }
  }
  throw "The local server did not start. See $log.err"
}

$script:socket = $null
$script:nextId = 0
$script:waiting = $null
$script:buffer = New-Object byte[] 262144
$script:assembled = New-Object System.IO.MemoryStream
$script:replies = @{}
$script:currentJob = ''
$script:runnerDone = $false
$script:loadFired = $false
$script:outside = New-Object System.Collections.ArrayList
$script:console = New-Object System.Collections.ArrayList
$script:transferred = 0

function Start-TestBrowser([string]$name) {
  $userData = Join-Path $work "browser-$name"
  New-Item -ItemType Directory -Force $userData | Out-Null
  $arguments = @(
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--disable-default-apps', '--disable-component-extensions-with-background-pages', '--mute-audio', '--hide-scrollbars', '--remote-debugging-port=0',
    "--user-data-dir=`"$userData`"", '--window-size=1500,1000',
    # The browser may look up no name except "localhost", so it cannot reach any other computer.
    '--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE localhost"',
    'about:blank'
  )
  $process = Start-Process -FilePath $browser -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $work "browser-$name.out") -RedirectStandardError (Join-Path $work "browser-$name.err")
  [void]$started.Add($process)

  $portFile = Join-Path $userData 'DevToolsActivePort'
  $port = 0
  for ($i = 0; $i -lt 100 -and -not $port; $i++) {
    Start-Sleep -Milliseconds 200
    if (Test-Path $portFile) {
      $lines = @(Get-Content -LiteralPath $portFile -ErrorAction SilentlyContinue)
      if ($lines.Count -ge 1 -and $lines[0] -match '^\d+$') { $port = [int]$lines[0] }
    }
  }
  if (-not $port) { throw 'The browser did not start.' }

  $page = $null
  for ($i = 0; $i -lt 25 -and -not $page; $i++) {
    try { $page = @((Invoke-RestMethod -Uri "http://127.0.0.1:$port/json/list" -TimeoutSec 5) | Where-Object { $_.type -eq 'page' })[0] } catch { Start-Sleep -Milliseconds 200 }
  }
  if (-not $page) { throw 'The browser started but could not be controlled.' }

  $script:socket = New-Object System.Net.WebSockets.ClientWebSocket
  $script:socket.Options.KeepAliveInterval = [TimeSpan]::FromSeconds(20)
  [void]$script:socket.ConnectAsync([Uri]$page.webSocketDebuggerUrl, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
  $script:nextId = 0
  $script:waiting = $null
  $script:replies = @{}
  $script:assembled.SetLength(0)
  return $process
}

function Stop-TestBrowser($process) {
  try { [void](Send-Cdp 'Browser.close' $null) } catch { }
  try { [void]$process.WaitForExit(4000) } catch { }
  try { if ($script:socket) { $script:socket.Dispose() } } catch { }
  $script:socket = $null
  Stop-One $process
}

function Send-Cdp([string]$method, $parameters) {
  $script:nextId++
  $message = @{ id = $script:nextId; method = $method }
  if ($parameters) { $message.params = $parameters }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $message -Depth 8 -Compress))
  $segment = New-Object 'System.ArraySegment[byte]' -ArgumentList @(, $bytes)
  [void]$script:socket.SendAsync($segment, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [System.Threading.CancellationToken]::None).GetAwaiter().GetResult()
  return $script:nextId
}

# Waits up to the given time for one message from the browser. Returns $null if none came.
function Read-CdpMessage([int]$timeoutMs) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
  while ($true) {
    if (-not $script:waiting) {
      $segment = New-Object 'System.ArraySegment[byte]' -ArgumentList @(, $script:buffer)
      $script:waiting = $script:socket.ReceiveAsync($segment, [System.Threading.CancellationToken]::None)
    }
    $left = [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds
    if ($left -le 0) { return $null }
    if (-not $script:waiting.Wait([Math]::Min($left, 200))) { continue }
    $result = $script:waiting.Result
    $script:waiting = $null
    if ($result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { throw 'The browser closed the connection.' }
    $script:assembled.Write($script:buffer, 0, $result.Count)
    if ($result.EndOfMessage) {
      $text = [System.Text.Encoding]::UTF8.GetString($script:assembled.ToArray())
      $script:assembled.SetLength(0)
      return $text
    }
  }
}

function ConvertFrom-JsonText([string]$escaped) {
  try { return [string]$json.DeserializeObject('"' + $escaped + '"') } catch { return $escaped }
}

# Reads one message and files it. Returns $false when nothing arrived in time.
function Step-Cdp([int]$timeoutMs) {
  $text = Read-CdpMessage $timeoutMs
  if ($null -eq $text) { return $false }

  if ($text.StartsWith('{"id":')) {
    $script:replies[[int][regex]::Match($text, '^\{"id":(\d+)').Groups[1].Value] = $text
    return $true
  }
  if ($text.Contains('"Network.requestWillBeSent"')) {
    $url = [regex]::Match($text, '"request":\{"url":"((?:[^"\\]|\\.)*)"').Groups[1].Value
    if ($url -and $url -notmatch '^(http://localhost[:/]|data:|blob:|about:|chrome)') {
      $document = [regex]::Match($text, '"documentURL":"((?:[^"\\]|\\.)*)"').Groups[1].Value
      $run = [regex]::Match($document, '[?&]__run=([^&"#\\]+)').Groups[1].Value
      if (-not $run) { $run = $script:currentJob }
      [void]$script:outside.Add(@{ Job = $run; Url = (ConvertFrom-JsonText $url) })
    }
    return $true
  }
  if ($text.Contains('"Network.loadingFinished"')) {
    $size = [regex]::Match($text, '"encodedDataLength":(\d+)').Groups[1].Value
    if ($size) { $script:transferred += [long]$size }
    return $true
  }
  if ($text.Contains('"Page.loadEventFired"')) { $script:loadFired = $true; return $true }
  if ($text.Contains('"Runtime.consoleAPICalled"')) {
    $marker = [regex]::Match($text, '"value":"__JOB__ ([^"]+)"')
    if ($marker.Success) { $script:currentJob = $marker.Groups[1].Value; return $true }
    if ($text.Contains('"value":"__RUNNER_DONE__"')) { $script:runnerDone = $true; return $true }
    $kind = [regex]::Match($text, '"params":\{"type":"(\w+)"').Groups[1].Value
    if ($kind -eq 'error' -or $kind -eq 'warning' -or $kind -eq 'assert') {
      $value = [regex]::Match($text, '"args":\[\{"type":"\w+","value":"((?:[^"\\]|\\.)*)"').Groups[1].Value
      [void]$script:console.Add(@{ Job = $script:currentJob; Level = $kind; Text = (ConvertFrom-JsonText $value); Url = '' })
    }
    return $true
  }
  if ($text.Contains('"Log.entryAdded"')) {
    $entry = [regex]::Match($text, '"level":"(\w+)","text":"((?:[^"\\]|\\.)*)"')
    $level = $entry.Groups[1].Value
    if ($level -eq 'error' -or $level -eq 'warning') {
      $url = [regex]::Match($text, '"url":"((?:[^"\\]|\\.)*)"').Groups[1].Value
      [void]$script:console.Add(@{ Job = $script:currentJob; Level = $level; Text = (ConvertFrom-JsonText $entry.Groups[2].Value); Url = (ConvertFrom-JsonText $url) })
    }
    return $true
  }
  if ($text.Contains('"Runtime.exceptionThrown"')) {
    $description = [regex]::Match($text, '"description":"((?:[^"\\]|\\.)*)"').Groups[1].Value
    if (-not $description) { $description = [regex]::Match($text, '"text":"((?:[^"\\]|\\.)*)"').Groups[1].Value }
    $url = [regex]::Match($text, '"url":"((?:[^"\\]|\\.)*)"').Groups[1].Value
    [void]$script:console.Add(@{ Job = $script:currentJob; Level = 'exception'; Text = (ConvertFrom-JsonText $description); Url = (ConvertFrom-JsonText $url) })
    return $true
  }
  return $true
}

function Invoke-Cdp([string]$method, $parameters = $null, [int]$timeoutMs = 30000) {
  $id = Send-Cdp $method $parameters
  $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
  while (-not $script:replies.ContainsKey($id)) {
    [void](Step-Cdp 250)
    if ([DateTime]::UtcNow -gt $deadline) { throw "The browser did not answer '$method' in time." }
  }
  $text = $script:replies[$id]
  $script:replies.Remove($id)
  $reply = $json.DeserializeObject($text)
  if ($reply.ContainsKey('error')) { throw "The browser refused '$method': $($reply['error']['message'])" }
  return $reply['result']
}

function Wait-Cdp([int]$milliseconds) {
  $deadline = [DateTime]::UtcNow.AddMilliseconds($milliseconds)
  while ([DateTime]::UtcNow -lt $deadline) { [void](Step-Cdp 100) }
}

function Get-PageValue([string]$expression) {
  $answer = Invoke-Cdp 'Runtime.evaluate' @{ expression = $expression; returnByValue = $true } 60000
  return $answer['result']['value']
}

# ------------------------------------------------------------------ the list of tests for each copy

$DESKTOP = @{ w = 1280; h = 900 }
$TABLET = @{ w = 820; h = 900 }
$PHONE = @{ w = 390; h = 844 }
$SMALL = @{ w = 360; h = 640 }

function Add-Job($plan, [hashtable]$variant, [string]$test, [string]$path, [hashtable]$size, [hashtable]$more = @{}) {
  $job = @{ id = "$($variant.Name)-$($plan.Count + 1)"; t = $test; path = $path; w = $size.w; h = $size.h; v = $variant.Flags; seed = ''; x = ''; google = $false; missing = $false }
  foreach ($key in $more.Keys) { $job[$key] = $more[$key] }
  [void]$plan.Add($job)
}

function New-Plan([hashtable]$variant, [string[]]$pages, [hashtable]$designs) {
  $plan = New-Object System.Collections.ArrayList
  $flags = $variant.Flags -split '-'
  $name = $variant.Name
  $products = @($pages | Where-Object { $_ -match '^/shop/.+' })
  $articles = @($pages | Where-Object { $_ -match '^/blog/.+' })
  $policies = @('/privacy-policy/', '/cookie-policy/', '/terms/', '/disclaimer/')
  $missing = '/a-page-that-is-not-there/deeper/'
  $yes = @{ google = $true }

  $attack = [uri]::EscapeDataString('"><img src=x onerror=window.__xss=1><script>window.__xss=2</script>')
  $hostile = @(
    "/contact/?name=$attack&design=$attack&size=$attack&quantity=$attack&message=$attack&text=$attack&phone=1234567890#$attack",
    "/shop/?size=$attack&design=design-1047%27%3Bwindow.__xss%3D3%2F%2F#$attack",
    "/?q=$attack&utm_source=$attack&ref=javascript:window.__xss=4",
    "$($products[0])?size=king$attack&wa=15550001111&whatsapp=15550001111"
  )

  if ($name -eq 'plain') {
    foreach ($page in ($pages + $missing)) {
      foreach ($size in $DESKTOP, $TABLET, $PHONE) { Add-Job $plan $variant 'facts' $page $size @{ missing = ($page -eq $missing) } }
    }
    foreach ($page in '/', '/shop/', '/contact/') { Add-Job $plan $variant 'content' $page $DESKTOP }
    Add-Job $plan $variant 'menu' '/' $DESKTOP
    Add-Job $plan $variant 'menu' '/contact/' $DESKTOP
    Add-Job $plan $variant 'menu' '/' $PHONE
    Add-Job $plan $variant 'menu' '/' $SMALL
    Add-Job $plan $variant 'menu' '/shop/' $TABLET
    Add-Job $plan $variant 'menu' $products[0] $PHONE
    Add-Job $plan $variant 'shop-order' '/shop/' $DESKTOP
    Add-Job $plan $variant 'shop-order' '/shop/' $PHONE
    foreach ($page in $products) { Add-Job $plan $variant 'product-page' $page $PHONE }
    Add-Job $plan $variant 'product-page' $designs.Sized $DESKTOP
    Add-Job $plan $variant 'product-page' $designs.Fixed $DESKTOP
    Add-Job $plan $variant 'product-page' $designs.Sized $SMALL
    Add-Job $plan $variant 'share-photo' $designs.Fixed $PHONE @{ x = 'share' }
    Add-Job $plan $variant 'share-photo' $designs.Sized $PHONE @{ x = 'share' }
    Add-Job $plan $variant 'share-photo' $designs.Sized $SMALL @{ x = 'share-caption-refused' }
    Add-Job $plan $variant 'form' '/contact/' $DESKTOP
    Add-Job $plan $variant 'form' '/contact/' $PHONE
    Add-Job $plan $variant 'form-popup-blocked' '/contact/' $PHONE @{ x = 'popup-blocked' }
    foreach ($page in $hostile) { Add-Job $plan $variant 'hostile-address' $page $PHONE }
    Add-Job $plan $variant 'hostile-address' "/$attack/" $PHONE @{ missing = $true }
    Add-Job $plan $variant 'hostile-address' "/shop/$attack/index.html" $PHONE @{ missing = $true }
    Add-Job $plan $variant 'not-found' $missing $PHONE @{ missing = $true }
    Add-Job $plan $variant 'privacy-off' '/' $DESKTOP
    Add-Job $plan $variant 'privacy-off' '/privacy-policy/' $PHONE
    Add-Job $plan $variant 'stale-choice' '/' $PHONE @{ seed = 'accept' }
    Add-Job $plan $variant 'tracking' $designs.Fixed $PHONE
    Add-Job $plan $variant 'tracking' $designs.Sized $PHONE
    Add-Job $plan $variant 'tracking' '/contact/' $PHONE
    Add-Job $plan $variant 'policy' '/' $DESKTOP
    foreach ($page in '/', '/shop/', $designs.Fixed, $designs.Sized, '/contact/', $articles[0], '/blog/') {
      Add-Job $plan $variant 'nojs' $page $PHONE
      Add-Job $plan $variant 'nojs' $page $DESKTOP
    }
    Add-Job $plan $variant 'framing' '/' $PHONE @{ x = 'allowed' }
  }

  if ($name -eq 'ga') {
    foreach ($page in (@('/', '/contact/', $products[0]) + $policies)) {
      Add-Job $plan $variant 'facts' $page $DESKTOP
      Add-Job $plan $variant 'facts' $page $PHONE
    }
    foreach ($size in $DESKTOP, $TABLET, $PHONE, $SMALL) { Add-Job $plan $variant 'consent-first' '/' $size }
    Add-Job $plan $variant 'consent-first' '/contact/' $PHONE
    Add-Job $plan $variant 'consent-first' $articles[0] $PHONE
    foreach ($way in 'accept', 'manage-analytics', 'manage-accept') { Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = $way; google = $true } }
    foreach ($way in 'reject', 'manage-none', 'manage-reject') { Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = $way } }
    Add-Job $plan $variant 'consent-choose' '/shop/' $DESKTOP @{ x = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-choose' '/shop/' $DESKTOP @{ x = 'reject' }
    foreach ($seed in 'accept', 'analytics') { Add-Job $plan $variant 'consent-saved' '/shop/' $PHONE @{ seed = $seed; google = $true } }
    foreach ($seed in 'reject', 'expired', 'future', 'old-version', 'broken', 'not-boolean') { Add-Job $plan $variant 'consent-saved' '/shop/' $PHONE @{ seed = $seed } }
    Add-Job $plan $variant 'consent-remembered' '/' $PHONE @{ x = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-remembered' '/' $PHONE @{ x = 'reject' }
    Add-Job $plan $variant 'consent-withdraw' $products[0] $PHONE @{ seed = 'accept'; google = $true }
    foreach ($page in $designs.Fixed, $designs.Sized, '/contact/', '/') { Add-Job $plan $variant 'tracking' $page $PHONE @{ seed = 'accept'; google = $true } }
    Add-Job $plan $variant 'tracking' $products[0] $PHONE @{ seed = 'reject' }
    Add-Job $plan $variant 'tracking' '/contact/' $PHONE @{ seed = 'reject' }
    Add-Job $plan $variant 'tracking' $products[0] $PHONE @{ x = 'then-accept'; google = $true }
    Add-Job $plan $variant 'tracking' '/contact/' $PHONE @{ x = 'then-reject' }
    Add-Job $plan $variant 'menu' '/' $SMALL
    Add-Job $plan $variant 'menu' '/' $PHONE
    Add-Job $plan $variant 'form' '/contact/' $PHONE
    Add-Job $plan $variant 'policy' '/' $DESKTOP
    Add-Job $plan $variant 'nojs' '/' $PHONE
  }

  if ($name -eq 'gtm') {
    Add-Job $plan $variant 'facts' '/' $PHONE
    Add-Job $plan $variant 'facts' '/cookie-policy/' $PHONE
    Add-Job $plan $variant 'consent-first' '/' $PHONE
    Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = 'manage-analytics'; google = $true }
    Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = 'reject' }
    Add-Job $plan $variant 'consent-saved' '/shop/' $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-saved' '/shop/' $PHONE @{ seed = 'reject' }
    Add-Job $plan $variant 'consent-withdraw' '/' $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' $designs.Fixed $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' $designs.Sized $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' '/contact/' $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' $products[0] $PHONE @{ x = 'then-accept'; google = $true }
    Add-Job $plan $variant 'tracking' $products[0] $PHONE @{ seed = 'reject' }
    Add-Job $plan $variant 'policy' '/' $DESKTOP
  }

  if ($name -eq 'ads') {
    foreach ($page in (@('/', '/shop/', $articles[0]) + $policies)) {
      Add-Job $plan $variant 'facts' $page $DESKTOP
      Add-Job $plan $variant 'facts' $page $PHONE
    }
    Add-Job $plan $variant 'consent-first' '/' $PHONE
    Add-Job $plan $variant 'consent-first' '/' $DESKTOP
    foreach ($way in 'accept', 'manage-ads', 'manage-accept') { Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = $way; google = $true } }
    foreach ($way in 'reject', 'manage-none') { Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = $way } }
    Add-Job $plan $variant 'consent-choose' '/shop/' $DESKTOP @{ x = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-choose' $articles[0] $PHONE @{ x = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-choose' '/contact/' $PHONE @{ x = 'accept' }      # no placement on this page, so no Google request either
    Add-Job $plan $variant 'consent-choose' $products[0] $PHONE @{ x = 'accept' }
    Add-Job $plan $variant 'consent-saved' '/' $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-saved' '/' $PHONE @{ seed = 'reject' }
    Add-Job $plan $variant 'consent-saved' '/' $PHONE @{ seed = 'analytics' }
    Add-Job $plan $variant 'consent-saved' '/blog/' $PHONE @{ seed = 'accept' }
    foreach ($page in @('/', '/shop/') + $articles) {
      foreach ($size in $PHONE, $TABLET, $DESKTOP) { Add-Job $plan $variant 'ads-layout' $page $size @{ seed = 'accept'; google = $true } }
    }
    Add-Job $plan $variant 'ads-layout' '/contact/' $PHONE @{ seed = 'accept' }
    Add-Job $plan $variant 'ads-layout' '/privacy-policy/' $PHONE @{ seed = 'accept' }
    Add-Job $plan $variant 'consent-withdraw' '/' $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-remembered' '/' $PHONE @{ x = 'accept'; google = $true }
    Add-Job $plan $variant 'menu' '/' $SMALL
    Add-Job $plan $variant 'policy' '/' $DESKTOP
    Add-Job $plan $variant 'nojs' '/' $PHONE
  }

  if ($name -eq 'account') {
    Add-Job $plan $variant 'facts' '/' $PHONE
    Add-Job $plan $variant 'facts' '/shop/' $DESKTOP
    Add-Job $plan $variant 'facts' '/privacy-policy/' $PHONE
    Add-Job $plan $variant 'privacy-off' '/' $PHONE
    Add-Job $plan $variant 'stale-choice' '/' $PHONE @{ seed = 'accept' }
    Add-Job $plan $variant 'policy' '/' $DESKTOP
  }

  if ($name -eq 'full') {
    foreach ($page in ($pages + $missing)) {
      Add-Job $plan $variant 'facts' $page $DESKTOP @{ missing = ($page -eq $missing) }
      Add-Job $plan $variant 'facts' $page $PHONE @{ missing = ($page -eq $missing) }
    }
    foreach ($page in '/', '/shop/', '/contact/') { Add-Job $plan $variant 'content' $page $PHONE }
    Add-Job $plan $variant 'shop-order' '/shop/' $PHONE
    foreach ($page in $products) { Add-Job $plan $variant 'product-page' $page $PHONE }
    Add-Job $plan $variant 'product-page' $designs.Sized $DESKTOP
    Add-Job $plan $variant 'product-page' $designs.Fixed $DESKTOP
    Add-Job $plan $variant 'share-photo' $designs.Sized $PHONE @{ x = 'share' }
    Add-Job $plan $variant 'form' '/contact/' $PHONE
    Add-Job $plan $variant 'form-popup-blocked' '/contact/' $PHONE @{ x = 'popup-blocked' }
    Add-Job $plan $variant 'hostile-address' $hostile[0] $PHONE
    Add-Job $plan $variant 'hostile-address' $hostile[3] $PHONE
    Add-Job $plan $variant 'consent-first' '/' $PHONE
    Add-Job $plan $variant 'consent-first' '/' $SMALL
    Add-Job $plan $variant 'consent-first' '/' $DESKTOP
    foreach ($way in 'accept', 'manage-analytics', 'manage-ads', 'manage-accept') { Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = $way; google = $true } }
    foreach ($way in 'reject', 'manage-none', 'manage-reject') { Add-Job $plan $variant 'consent-choose' '/' $PHONE @{ x = $way } }
    foreach ($seed in 'accept', 'analytics') { Add-Job $plan $variant 'consent-saved' '/shop/' $PHONE @{ seed = $seed; google = $true } }
    foreach ($seed in 'reject', 'broken', 'expired') { Add-Job $plan $variant 'consent-saved' '/shop/' $PHONE @{ seed = $seed } }
    Add-Job $plan $variant 'consent-remembered' '/' $PHONE @{ x = 'accept'; google = $true }
    Add-Job $plan $variant 'consent-withdraw' '/' $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' $designs.Fixed $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' $designs.Sized $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' '/contact/' $PHONE @{ seed = 'accept'; google = $true }
    Add-Job $plan $variant 'tracking' $products[0] $PHONE
    foreach ($page in '/', '/shop/', $articles[0]) {
      Add-Job $plan $variant 'ads-layout' $page $PHONE @{ seed = 'accept'; google = $true }
      Add-Job $plan $variant 'ads-layout' $page $DESKTOP @{ seed = 'accept'; google = $true }
    }
    Add-Job $plan $variant 'menu' '/' $SMALL
    Add-Job $plan $variant 'policy' '/' $DESKTOP
  }

  return $plan
}

# ------------------------------------------------------------------ running one copy in the browser

function Invoke-Plan([hashtable]$variant, [string]$base, $plan, [string]$planName) {
  Write-Utf8 (Join-Path $probeDir $planName) (ConvertTo-Json -InputObject @($plan) -Depth 5 -Compress)
  $script:currentJob = ''
  $script:runnerDone = $false
  $script:outside = New-Object System.Collections.ArrayList
  $script:console = New-Object System.Collections.ArrayList

  [void](Invoke-Cdp 'Runtime.enable')
  [void](Invoke-Cdp 'Log.enable')
  [void](Invoke-Cdp 'Network.enable')
  [void](Invoke-Cdp 'Page.enable')
  # A browser with no window never counts as "in front", and then nothing shows keyboard focus.
  [void](Invoke-Cdp 'Emulation.setFocusEmulationEnabled' @{ enabled = $true })
  [void](Invoke-Cdp 'Page.navigate' @{ url = "$base/__test/runner.html?plan=$planName" })

  $deadline = (Get-Date).AddMinutes(30)
  $lastChange = Get-Date
  $seen = 0
  while (-not $script:runnerDone) {
    $before = $script:currentJob
    [void](Step-Cdp 400)
    if ($script:currentJob -ne $before) {
      $lastChange = Get-Date
      $seen++
      if ($seen % 10 -eq 0) { Write-Host '.' -NoNewline }
    }
    if ((Get-Date) -gt $deadline) { throw "The tests for '$($variant.Name)' took too long." }
    if (((Get-Date) - $lastChange).TotalSeconds -gt 180) { throw "The tests for '$($variant.Name)' stopped moving at $($script:currentJob)." }
  }
  Write-Host ''
  $data = $json.DeserializeObject((Get-PageValue 'window.__results'))
  if ($data['error']) { throw "The test page reported: $($data['error'])" }
  return $data['results']
}

function Get-Where($job) {
  $text = "$($job.path) at $($job.w)px"
  if ($text.Length -gt 70) { $text = $text.Substring(0, 34) + '...' + $text.Substring($text.Length - 28) }
  if ($job.seed) { $text += ", saved choice: $($job.seed)" }
  if ($job.x) { $text += ", $($job.x)" }
  return $text
}

function Add-BrowserRows([hashtable]$variant, $plan, $results) {
  $flags = $variant.Flags -split '-'
  $allowed = @()
  foreach ($key in 'ga', 'gtm', 'ads') { if ($flags -contains $key) { $allowed += $GOOGLE_URLS[$key] } }
  $byId = @{}
  foreach ($job in $plan) { $byId[$job.id] = $job }

  foreach ($result in $results) {
    $job = $byId[$result['id']]
    $where = Get-Where $job
    foreach ($check in $result['out']['checks']) {
      Add-Row $variant.Name $job.id $job.t $where ([string]$check['name']) ([bool]$check['ok']) ([string]$check['detail'])
    }
    Add-JobNotes $variant $job $result['out']['info'] $where

    # What the browser itself saw: requests to other computers, and messages in its console.
    $requests = @($script:outside | Where-Object { $_.Job -eq $job.id } | ForEach-Object { $_.Url })
    $errors = @($script:console | Where-Object { $_.Job -eq $job.id })
    if ($job.t -eq 'policy') {
      # This test tries forbidden things on purpose. Its own checks say what was refused.
      continue
    }
    $unexpected = @($requests | Where-Object { -not ($job.google -and $allowed -contains $_) })
    Add-Row $variant.Name $job.id 'browser' $where $(if ($job.google) { 'the browser asked only for the Google scripts that were agreed to' } else { 'the browser asked no other computer for anything' }) ($unexpected.Count -eq 0) ($unexpected -join ' , ')
    if ($job.google) {
      foreach ($url in ($requests | Select-Object -Unique)) { Add-Note 'Google addresses the site asked for after a "yes" (blocked by the test browser)' "[$($variant.Name)] $url" }
    }

    $bad = @($errors | Where-Object {
        $line = $_.Text + ' ' + $_.Url
        if ($job.google -and $line -match 'ERR_NAME_NOT_RESOLVED' -and ($allowed | Where-Object { $line.Contains($_) })) { return $false }
        if ($job.missing -and $line -match 'status of 404') { return $false }
        # The form test types letters into the number box on purpose, and the browser remarks on it.
        if ($job.t -eq 'form' -and $line -match 'cannot be parsed, or is out of range' -and $_.Url -match '/__test/probe\.js') { return $false }
        # When a test switches JavaScript off, the browser says so once for every script on the page.
        if ($job.t -eq 'nojs' -and $line -match 'Blocked script execution in .* because the document.s frame is sandboxed') { return $false }
        return $true
      } | ForEach-Object { "$($_.Level): $($_.Text) $($_.Url)".Trim() })
    Add-Row $variant.Name $job.id 'browser' $where 'the browser console shows no errors or warnings' ($bad.Count -eq 0) (($bad | Select-Object -Unique) -join ' | ')
  }
}

function Add-JobNotes([hashtable]$variant, $job, $info, [string]$where) {
  if (-not $info) { return }
  $tag = "[$($variant.Name)] $where"
  foreach ($line in @($info['softPictures'])) { if ($line) { Add-Note 'Pictures shown larger than their largest copy (they can look soft)' "$($job.w)px: $line" } }
  foreach ($line in @($info['under44'])) { if ($line) { Add-Note 'Tappable things between 24 and 44 pixels (allowed, but smaller than ideal)' "$($job.w)px: $line" } }
  foreach ($line in @($info['wordsToReview'])) { if ($line) { Add-Note 'Wording to read through (words that could be claims)' "$($job.path): ...$line..." } }
  foreach ($line in @($info['policyTable'])) { if ($line) { Add-Note "Security policy, tried out [$($variant.Name)]" $line } }
  foreach ($line in @($info['heldBackOnFirstScreen'])) { if ($line) { Add-Note 'Pictures on the first screen that wait before loading' "$tag : $line" } }
  if ($info.ContainsKey('adSitsBetween')) { Add-Note 'Where the advertisement sits' "$tag : $($info['adSitsBetween']); nearest link or button $($info['nearestButtonToAd']); floating button: $($info['floatStepsAside'])" }
  if ($info.ContainsKey('barHeight')) { Add-Note 'Privacy bar size' "$tag : $($info['barHeight'])px high, $($info['barShareOfScreen']) of the screen" }
  if ($info.ContainsKey('longestLinkLength')) { Add-Note 'Order form' "$tag : longest possible WhatsApp link is $($info['longestLinkLength']) characters" }
  if ($job.t -eq 'facts' -and $info.ContainsKey('cls')) {
    $lcp = $info['lcp']
    $what = if ($lcp) { "$($lcp['what']) $(([string]$lcp['file']).Split('/')[-1])" } else { 'not reported' }
    Add-Note "Largest thing on the first screen, and layout shift, per page [$($variant.Name)]" ("{0,-62} {1,5}px  shift {2,-6} largest: {3}" -f $job.path.Substring(0, [Math]::Min(62, $job.path.Length)), $job.w, $info['cls'], $what)
    $script:textJudged += [int]$info['textJudged']
    $script:textSkipped += [int]$info['textOverPictures']
    $script:focusSamples += [int]$info['focusSamples']
    $script:picturesSeen += [int]$info['images']
  }
}
$script:textJudged = 0; $script:textSkipped = 0; $script:focusSamples = 0; $script:picturesSeen = 0

# ------------------------------------------------------------------ checks made without the browser

function Get-Raw([int]$port, [string]$method, [string]$target, [string]$extraHeaders = '') {
  $client = New-Object System.Net.Sockets.TcpClient
  $client.ReceiveTimeout = 5000
  $client.SendTimeout = 5000
  try {
    $client.Connect('127.0.0.1', $port)
    $stream = $client.GetStream()
    $request = "$method $target HTTP/1.1`r`nHost: localhost:$port`r`nConnection: close`r`n$extraHeaders`r`n"
    $bytes = [System.Text.Encoding]::ASCII.GetBytes($request)
    $stream.Write($bytes, 0, $bytes.Length)
    $buffer = New-Object byte[] 65536
    $all = New-Object System.IO.MemoryStream
    try {
      while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) { $all.Write($buffer, 0, $read) }
    } catch { }
    $text = [System.Text.Encoding]::GetEncoding(28591).GetString($all.ToArray())
  } finally { $client.Close() }
  $split = $text.IndexOf("`r`n`r`n")
  $head = if ($split -ge 0) { $text.Substring(0, $split) } else { $text }
  $body = if ($split -ge 0) { $text.Substring($split + 4) } else { '' }
  $status = 0
  if ($head -match '^HTTP/1\.[01] (\d{3})') { $status = [int]$Matches[1] }
  $headers = @{}
  foreach ($line in ($head -split "`r`n" | Select-Object -Skip 1)) {
    if ($line -match '^([^:]+):\s*(.*)$') { $headers[$Matches[1].Trim().ToLowerInvariant()] = $Matches[2].Trim() }
  }
  return @{ Status = $status; Headers = $headers; Body = $body }
}

function Test-ServerAnswers([hashtable]$variant, [int]$port, [string]$public) {
  $name = $variant.Name
  $row = { param($label, $ok, $detail) Add-Row $name "$name-http" 'server' 'answers from the local server (no browser)' $label ([bool]$ok) ([string]$detail) }

  $front = Get-Raw $port 'GET' '/'
  & $row 'the home page is served' ($front.Status -eq 200 -and $front.Headers['content-type'] -eq 'text/html; charset=utf-8') "$($front.Status) $($front.Headers['content-type'])"
  $expected = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
  & $row 'pages carry the strict security policy, word for word' ($front.Headers['content-security-policy'] -eq $expected) $front.Headers['content-security-policy']
  & $row 'X-Content-Type-Options: nosniff' ($front.Headers['x-content-type-options'] -eq 'nosniff') $front.Headers['x-content-type-options']
  & $row 'X-Frame-Options: DENY' ($front.Headers['x-frame-options'] -eq 'DENY') $front.Headers['x-frame-options']
  & $row 'Referrer-Policy: strict-origin-when-cross-origin' ($front.Headers['referrer-policy'] -eq 'strict-origin-when-cross-origin') $front.Headers['referrer-policy']
  & $row 'Permissions-Policy switches off camera, microphone, location and payment' ($front.Headers['permissions-policy'] -eq 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()') $front.Headers['permissions-policy']

  $cases = @(
    @('/css/site.css', 'text/css; charset=utf-8', 'public, max-age=31536000, immutable'),
    @('/js/site.js', 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable'),
    @('/js/data.js', 'text/javascript; charset=utf-8', 'public, max-age=31536000, immutable'),
    @('/fonts/jost-latin.woff2', 'font/woff2', 'public, max-age=31536000, immutable'),
    @('/images/logo-144.jpg', 'image/jpeg', 'public, max-age=2592000'),
    @('/images/hero-m-480.webp', 'image/webp', 'public, max-age=2592000'),
    @('/robots.txt', 'text/plain; charset=utf-8', ''),
    @('/ads.txt', 'text/plain; charset=utf-8', '')
  )
  foreach ($case in $cases) {
    $answer = Get-Raw $port 'GET' $case[0]
    $cache = [string]$answer.Headers['cache-control']
    & $row "$($case[0]): right type, right caching, and nosniff" ($answer.Status -eq 200 -and $answer.Headers['content-type'] -eq $case[1] -and $cache -eq $case[2] -and $answer.Headers['x-content-type-options'] -eq 'nosniff') "$($answer.Status) | $($answer.Headers['content-type']) | $cache"
  }
  & $row 'pages themselves are not cached for long (no cache rule, so the host decides)' (-not $front.Headers.ContainsKey('cache-control')) $front.Headers['cache-control']

  $packed = Get-Raw $port 'GET' '/css/site.css' "Accept-Encoding: gzip`r`n"
  & $row 'text files are sent compressed when the browser accepts it' ($packed.Headers['content-encoding'] -eq 'gzip') $packed.Headers['content-encoding']

  foreach ($method in 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'TRACE') {
    $answer = Get-Raw $port $method '/' "Content-Length: 0`r`n"
    & $row "$method is refused (the site only ever needs GET)" ($answer.Status -ge 400 -and $answer.Status -ne 404) $answer.Status
  }

  $answer = Get-Raw $port 'GET' '/shop'
  & $row '/shop is sent on to /shop/' ($answer.Status -eq 301 -and $answer.Headers['location'] -eq '/shop/') "$($answer.Status) $($answer.Headers['location'])"
  foreach ($target in '//evil.example/%2e%2e', '/%5cevil.example/..', '//evil.example/..;/shop', '/shop/..//evil.example') {
    $answer = Get-Raw $port 'GET' $target
    $location = [string]$answer.Headers['location']
    & $row "no address can make the server send a visitor to another website: $target" (-not $location -or ($location -match '^/[^/\\]' -or $location -eq '/')) "$($answer.Status) $location"
  }

  $answer = Get-Raw $port 'GET' '/no-such-page/'
  & $row 'an unknown address gets a real "not found" answer (404) with the friendly page' ($answer.Status -eq 404 -and $answer.Body -match 'This page is') $answer.Status

  # Attempts to read files outside the website folder. The settings file and the build fingerprint sit just
  # outside it, and a marked file is planted there too, so a leak cannot go unnoticed.
  $mark = 'MZ-CANARY-' + [guid]::NewGuid().ToString('N')
  Write-Utf8 (Join-Path (Split-Path -Parent $public) 'canary.txt') $mark
  Write-Utf8 (Join-Path $work 'canary.txt') $mark
  $planted = Get-Raw $port 'GET' '/canary.txt'
  & $row 'the marked file planted outside the website folder is not served at its plain address' ($planted.Body -notmatch $mark) $planted.Status
  $secrets = $mark + '|"whatsappDisplay"|"builtAt"|\[fonts\]|for 16-bit app support|"policiesLastUpdated"'
  $attempts = @(
    '/../canary.txt', '/..%2fcanary.txt', '/..%5ccanary.txt', '/%2e%2e/canary.txt', '/%2e%2e%2fcanary.txt', '/..%255ccanary.txt',
    '/css/../../canary.txt', '/css/..%5c..%5ccanary.txt', '/images/..%2f..%2fcanary.txt', '/.../canary.txt', '/....//canary.txt',
    '/..;/canary.txt', '/%2e%2e%5ccanary.txt', '/__test/../canary.txt', '/__test/..%5ccanary.txt', '/__test/%2e%2e/canary.txt',
    '/__test/..%2f..%2fcanary.txt', '/shop/../../canary.txt', '/./../canary.txt', '/%c0%ae%c0%ae/canary.txt',
    '/../site.config.json', '/..%2fsite.config.json', '/..%5csite.config.json', '/%2e%2e/%2e%2e/site.config.json',
    '/....//....//site.config.json', '/images/..%5c..%5c..%5csite.config.json', '/css/../../build-manifest.json',
    '/..%5cbuild-manifest.json', '/..%252fbuild-manifest.json', '/C:%5cWindows%5cwin.ini', '/C:/Windows/win.ini',
    '/%5c%5clocalhost%5cc$%5cWindows%5cwin.ini', '/__test/..%5c..%5csite.config.json', '/__test/../build-manifest.json',
    '/index.html%00.jpg', '/images/logo-144.jpg::$DATA', '/..', '/.%2e/.%2e/.%2e/Windows/win.ini',
    '/%c0%ae%c0%ae/site.config.json', '/images/%2e%2e%5c%2e%2e%5cbuild-manifest.json'
  )
  $leaks = @()
  foreach ($target in $attempts) {
    $answer = Get-Raw $port 'GET' $target
    if ($answer.Body -match $secrets) { $leaks += "$target ($($answer.Status))" }
  }
  & $row "files outside the website folder cannot be read ($($attempts.Count) tricks tried)" ($leaks.Count -eq 0) ($leaks -join ', ')

  $long = '/' + ('a' * 6000)
  $answer = Get-Raw $port 'GET' $long
  & $row 'a very long address is refused or not found, and the server carries on' ($answer.Status -ge 400 -or $answer.Status -eq 0) $answer.Status
  $again = Get-Raw $port 'GET' '/robots.txt'
  & $row 'the server still answers after all of the above' ($again.Status -eq 200) $again.Status
}

# ------------------------------------------------------------------ loading speed

$perfScript = @'
(function () {
  var p = window.__perf = { lcp: null, cls: 0, fcp: null, blocked: 0, taps: [], shifts: [] };
  var box = function (r) { return r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : ''; };
  var name = function (n) { if (n && n.nodeType !== 1) n = n.parentElement; return n ? n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className ? '.' + n.className.split(' ')[0] : '') : '?'; };
  try {
    new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { p.lcp = { ms: Math.round(e.startTime), what: e.element ? e.element.tagName.toLowerCase() : '', file: (e.url || '').split('/').pop() }; }); }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) {
      if (e.hadRecentInput) return;
      p.cls += e.value;
      var s = (e.sources || [])[0];
      if (e.value > 0.005) p.shifts.push((Math.round(e.value * 1000) / 1000) + ' at ' + Math.round(e.startTime) + ' ms: ' + (s ? name(s.node) + ' moved ' + box(s.previousRect) + ' -> ' + box(s.currentRect) : '?'));
    }); }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (e.name === 'first-contentful-paint') p.fcp = Math.round(e.startTime); }); }).observe({ type: 'paint', buffered: true });
    new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { p.blocked += Math.max(0, e.duration - 50); }); }).observe({ type: 'longtask', buffered: true });
    new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (e.interactionId) p.taps.push(Math.round(e.duration)); }); }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch (error) { }
})();
'@

function Invoke-Tap([string]$selector) {
  $point = Get-PageValue ("(function () { var el = document.querySelector('" + $selector + "'); if (!el) return ''; el.scrollIntoView({ block: 'center', behavior: 'instant' }); var b = el.getBoundingClientRect(); return Math.round(b.left + b.width / 2) + ',' + Math.round(b.top + b.height / 2); })()")
  if (-not $point) { return }
  Wait-Cdp 250
  $x = [int]($point -split ',')[0]; $y = [int]($point -split ',')[1]
  [void](Invoke-Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseMoved'; x = $x; y = $y })
  [void](Invoke-Cdp 'Input.dispatchMouseEvent' @{ type = 'mousePressed'; x = $x; y = $y; button = 'left'; clickCount = 1 })
  [void](Invoke-Cdp 'Input.dispatchMouseEvent' @{ type = 'mouseReleased'; x = $x; y = $y; button = 'left'; clickCount = 1 })
  Wait-Cdp 500
}

function Measure-Speed([string]$base, [string[]]$paths) {
  [void](Invoke-Cdp 'Page.enable')
  [void](Invoke-Cdp 'Network.enable')
  [void](Invoke-Cdp 'Runtime.enable')
  [void](Invoke-Cdp 'Network.setCacheDisabled' @{ cacheDisabled = $true })
  [void](Invoke-Cdp 'Emulation.setDeviceMetricsOverride' @{ width = 390; height = 844; deviceScaleFactor = 3; mobile = $true })
  [void](Invoke-Cdp 'Emulation.setTouchEmulationEnabled' @{ enabled = $true })
  # A slow phone connection: 1.6 megabits down, 0.75 up, 150 ms delay, and a processor made four times slower.
  [void](Invoke-Cdp 'Network.emulateNetworkConditions' @{ offline = $false; latency = 150; downloadThroughput = 200000; uploadThroughput = 93750 })
  [void](Invoke-Cdp 'Emulation.setCPUThrottlingRate' @{ rate = 4 })
  [void](Invoke-Cdp 'Page.addScriptToEvaluateOnNewDocument' @{ source = $perfScript })

  $table = @()
  foreach ($path in $paths) {
    $runs = @()
    for ($i = 0; $i -lt 3; $i++) {
      $script:loadFired = $false
      $script:transferred = 0
      [void](Invoke-Cdp 'Page.navigate' @{ url = "$base$path" })
      $deadline = (Get-Date).AddSeconds(60)
      while (-not $script:loadFired -and (Get-Date) -lt $deadline) { [void](Step-Cdp 200) }
      Wait-Cdp 2500
      $value = Get-PageValue 'JSON.stringify({ p: window.__perf, files: performance.getEntriesByType("resource").length + 1, load: Math.round(performance.getEntriesByType("navigation")[0].loadEventEnd) })'
      $run = $json.DeserializeObject($value)
      $run['bytes'] = $script:transferred
      $runs += , $run
    }
    # Taps, on the last load: the menu button, a size, a small picture, the shop's filters and its second page.
    foreach ($selector in '#nav-toggle', '#nav-toggle', '.chip', '.qty__btn[data-step="1"]', '.pd__thumb[data-index="1"]', '#shop-more', '#shop-pages button[data-page="2"]', 'summary') { Invoke-Tap $selector }
    $taps = @($json.DeserializeObject((Get-PageValue 'JSON.stringify(window.__perf.taps)')))
    $sorted = @($runs | Sort-Object { [int]$_['p']['lcp']['ms'] })
    $middle = $sorted[1]
    $table += [pscustomobject]@{
      Page    = $path
      Paint   = [int]$middle['p']['fcp']
      Largest = [int]$middle['p']['lcp']['ms']
      Slowest = [int]$sorted[2]['p']['lcp']['ms']
      What    = "$($middle['p']['lcp']['what']) $($middle['p']['lcp']['file'])".Trim()
      Shift   = [Math]::Round((($runs | ForEach-Object { [double]$_['p']['cls'] } | Measure-Object -Maximum).Maximum), 3)
      Blocked = [int](($runs | ForEach-Object { [double]$_['p']['blocked'] } | Measure-Object -Maximum).Maximum)
      Files   = [int]$middle['files']
      Kilobytes = [Math]::Round([double]$middle['bytes'] / 1024)
      Moved   = @($runs | Sort-Object { [double]$_['p']['cls'] } -Descending)[0]['p']['shifts'] -join ' ; '
      Tap     = $(if ($taps.Count) { ($taps | Measure-Object -Maximum).Maximum } else { 0 })
      Taps    = $taps.Count
    }
  }
  return $table
}

# ================================================================== run

$speed = @()
$browserVersion = ''
$failure = ''
try {
  Write-Host ''
  Write-Host "Testing with $([System.IO.Path]::GetFileName($browser)). Nothing leaves this computer." -ForegroundColor Cyan

  foreach ($variant in $variants) {
    Write-Host ''
    Write-Host "[$($variant.Name)] $($variant.About)" -ForegroundColor Cyan
    $build = New-TestBuild $variant
    $pages = Get-PagePaths $build.Public
    $designs = Get-DesignPages $build.Public
    $plan = @(New-Plan $variant $pages $designs)
    if ($Tests) { $kinds = $Tests -split '\s*,\s*'; $plan = @($plan | Where-Object { $kinds -contains $_.t }) }
    if ($Limit -gt 0) { $plan = @($plan | Select-Object -First $Limit) }

    $checker = Join-Path $tools 'check.ps1'
    if (Test-Path $checker) {
      $output = (& $shell -NoProfile -ExecutionPolicy Bypass -File $checker -Root $build.Public -ConfigFile $build.Config -DataFile $build.Data -Plain | Out-String)
      foreach ($line in ($output -split "`r?`n")) {
        if ($line -match '^(PASS|FAIL)\t([^\t]*)\t?(.*)$') { Add-Row $variant.Name "$($variant.Name)-files" 'files' 'the built files, read from disk' $Matches[2] ($Matches[1] -eq 'PASS') $Matches[3] }
        elseif ($line -match '^NOTE\t([^\t]*)\t(.*)$') {
          $heading = $Matches[1]; $text = $Matches[2]
          if ($heading -match '^(Security policy|Structured data|Sitemap|Settings)') { Add-Note "$heading [$($variant.Name)]" $text }
          elseif ($heading -notmatch '^(Build|File sizes)' -or $variant.Name -eq $variants[0].Name) { Add-Note $heading $text }
        }
      }
      if ($output -notmatch '(?m)^(PASS|FAIL)\t') { Add-Row $variant.Name "$($variant.Name)-files" 'files' 'the built files, read from disk' 'the file checker ran' $false ($output.Trim() -replace '\s+', ' ') }
    }

    $server = Start-TestServer $build.Public $true
    $chrome = Start-TestBrowser $variant.Name
    if (-not $browserVersion) { $browserVersion = [string](Invoke-Cdp 'Browser.getVersion')['product'] }
    Write-Host "  $($pages.Count) pages, $($plan.Count) browser tests " -NoNewline
    $results = Invoke-Plan $variant $server.Base $plan "plan-$($variant.Name).json"
    Add-BrowserRows $variant $plan $results
    Stop-TestBrowser $chrome
    Stop-One $server.Process

    if ($variant.Name -eq 'plain') {
      # The same copy again, served as a host that reads _headers would serve it: no test scripts added, framing refused.
      $strict = Start-TestServer $build.Public $false
      Test-ServerAnswers $variant $strict.Port $build.Public
      $chrome = Start-TestBrowser 'strict'
      $framePlan = New-Object System.Collections.ArrayList
      Add-Job $framePlan @{ Name = 'plain-strict'; Flags = 'plain' } 'framing' '/' $PHONE @{ x = 'refused' }
      $results = Invoke-Plan $variant $strict.Base $framePlan 'plan-strict.json'
      foreach ($result in $results) {
        foreach ($check in $result['out']['checks']) { Add-Row 'plain' 'plain-strict-1' 'framing' 'the site served with its real headers' ([string]$check['name']) ([bool]$check['ok']) ([string]$check['detail']) }
      }
      $refusal = @($script:console | Where-Object { $_.Text -match 'frame' } | ForEach-Object { $_.Text } | Select-Object -First 1)
      if ($refusal) { Add-Note 'What the browser said when another page tried to frame the site' $refusal[0] }
      Stop-TestBrowser $chrome

      if (-not $SkipSpeed) {
        Write-Host '  loading speed on a slow phone connection ' -NoNewline
        $chrome = Start-TestBrowser 'speed'
        $product = $designs.Sized   # this page has the size buttons and the small pictures that are tapped below
        $article = @($pages | Where-Object { $_ -match '^/blog/.+' })[0]
        $speed = Measure-Speed $strict.Base @('/', '/shop/', $product, '/contact/', '/blog/', $article)
        Stop-TestBrowser $chrome
        Write-Host 'done'
      }
      Stop-One $strict.Process
    }

    $mine = @($rows | Where-Object { $_.Variant -eq $variant.Name })
    $failed = @($mine | Where-Object { -not $_.Ok })
    Write-Host ("  {0} checks, {1} failed" -f $mine.Count, $failed.Count) -ForegroundColor $(if ($failed.Count) { 'Yellow' } else { 'Green' })
  }
}
catch {
  $failure = $_.Exception.Message + "`n" + $_.ScriptStackTrace
}
finally {
  Stop-Started
  try { if ($script:socket) { $script:socket.Dispose() } } catch { }
}

# ================================================================== report

$lines = New-Object System.Collections.ArrayList
function Out-Line([string]$text = '') { [void]$lines.Add($text) }

$total = $rows.Count
$failedRows = @($rows | Where-Object { -not $_.Ok })
Out-Line 'MZ BEDDING STORE WEBSITE: BROWSER TEST REPORT'
Out-Line '============================================='
Out-Line "Run on:        $($startedAt.ToString('d MMMM yyyy, HH:mm'))"
Out-Line "Took:          $([Math]::Round(((Get-Date) - $startedAt).TotalMinutes, 1)) minutes"
Out-Line "Browser:       $browserVersion (no window shown)"
Out-Line 'Tested:        temporary copies of the site on this computer. The real site folder was not changed.'
Out-Line 'Not tested:    the live website, WhatsApp itself, and Google''s own code (the test browser cannot reach'
Out-Line '               any other computer, by design). Those are covered by "After publishing" in README.md.'
Out-Line ''
if ($failure) {
  Out-Line 'THE RUN DID NOT FINISH'
  Out-Line $failure
  Out-Line ''
}
Out-Line "RESULT:        $($total - $failedRows.Count) of $total checks passed, $($failedRows.Count) failed"
Out-Line ''
Out-Line 'By copy of the site'
foreach ($variant in $variants) {
  $mine = @($rows | Where-Object { $_.Variant -eq $variant.Name })
  $bad = @($mine | Where-Object { -not $_.Ok })
  $jobs = @($mine | ForEach-Object { $_.Job } | Select-Object -Unique).Count
  Out-Line ("  {0,-8} {1,5} checks in {2,3} tests, {3,3} failed   ({4})" -f $variant.Name, $mine.Count, $jobs, $bad.Count, $variant.About)
}
Out-Line ''
Out-Line 'By kind of test'
foreach ($group in ($rows | Group-Object Test | Sort-Object Name)) {
  $bad = @($group.Group | Where-Object { -not $_.Ok }).Count
  Out-Line ("  {0,-20} {1,5} checks, {2,3} failed" -f $group.Name, $group.Count, $bad)
}
Out-Line ''
Out-Line ("Text colours judged for contrast: {0} pieces of text ({1} more sit over a picture or faded layer and were not judged)." -f $script:textJudged, $script:textSkipped)
Out-Line ("Keyboard focus marks checked on {0} elements. Pictures checked: {1}." -f $script:focusSamples, $script:picturesSeen)

if ($failedRows.Count) {
  Out-Line ''
  Out-Line 'FAILED CHECKS'
  Out-Line '-------------'
  foreach ($group in ($failedRows | Group-Object Name | Sort-Object Count -Descending)) {
    Out-Line ''
    Out-Line "* $($group.Name)   [$($group.Count)x]"
    foreach ($item in ($group.Group | Select-Object -First 6)) {
      Out-Line "    [$($item.Variant)] $($item.Test): $($item.Where)"
      if ($item.Detail) { Out-Line "      $($item.Detail)" }
    }
    if ($group.Count -gt 6) { Out-Line "    ... and $($group.Count - 6) more" }
  }
}

if ($speed.Count) {
  Out-Line ''
  Out-Line 'LOADING SPEED (lab measurement on this computer)'
  Out-Line '------------------------------------------------'
  Out-Line 'Phone-sized screen, connection slowed to 1.6 megabits with 150 ms delay, processor slowed four times,'
  Out-Line 'nothing cached. Each page loaded three times; the middle result is shown. Google''s targets: largest'
  Out-Line 'content within 2500 ms, layout shift 0.1 or less, a tap answered within 200 ms.'
  Out-Line 'These are lab numbers. Real visitors'' numbers appear in Google Search Console after the site is live.'
  Out-Line ''
  Out-Line ("  {0,-52} {1,7} {2,8} {3,8} {4,6} {5,6} {6,5} {7,6} {8,8}" -f 'page', 'first', 'largest', 'slowest', 'shift', 'busy', 'files', 'KB', 'tap')
  foreach ($item in $speed) {
    $tap = if ($item.Taps -eq 0) { '<16 ms' } else { "$($item.Tap) ms" }
    Out-Line ("  {0,-52} {1,5}ms {2,6}ms {3,6}ms {4,6} {5,4}ms {6,5} {7,6} {8,8}" -f $item.Page.Substring(0, [Math]::Min(52, $item.Page.Length)), $item.Paint, $item.Largest, $item.Slowest, $item.Shift, $item.Blocked, $item.Files, $item.Kilobytes, $tap)
    Out-Line ("  {0,-52} largest content: {1}" -f '', $item.What)
    if ($item.Moved) { Out-Line ("  {0,-52} what moved: {1}" -f '', $item.Moved) }
  }
  Out-Line ''
  Out-Line '  first = first text or picture painted; largest = largest content painted (middle of three);'
  Out-Line '  slowest = the slowest of the three; busy = time the page could not respond while loading;'
  Out-Line '  tap = slowest answer to a tap on the menu button, a size, the quantity, a small picture, the shop''s filters, a page of designs or a question.'
}

foreach ($heading in $notes.Keys) {
  Out-Line ''
  Out-Line $heading
  Out-Line ('-' * [Math]::Min(100, $heading.Length))
  foreach ($line in $notes[$heading]) { Out-Line "  $line" }
}

Out-Line ''
Out-Line 'EVERY CHECK THAT WAS MADE (each distinct check, with how many times it ran)'
Out-Line '---------------------------------------------------------------------------'
foreach ($group in ($rows | Group-Object Test | Sort-Object Name)) {
  Out-Line ''
  Out-Line "[$($group.Name)]"
  foreach ($check in ($group.Group | Group-Object Name)) {
    $bad = @($check.Group | Where-Object { -not $_.Ok }).Count
    Out-Line ("  {0}  {1}  ({2}x)" -f $(if ($bad) { 'FAIL' } else { 'ok  ' }), $check.Name, $check.Count)
  }
}

$folder = Split-Path -Parent $Report
if ($folder -and -not (Test-Path $folder)) { New-Item -ItemType Directory -Force $folder | Out-Null }
Write-Utf8 $Report (($lines -join "`r`n") + "`r`n")

if (-not $KeepFiles) {
  for ($i = 0; $i -lt 5; $i++) {
    try { Remove-Item -LiteralPath $work -Recurse -Force -Confirm:$false -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 600 }
  }
}

Write-Host ''
if ($failure) { Write-Host "THE RUN DID NOT FINISH: $failure" -ForegroundColor Red }
Write-Host ("{0} of {1} checks passed, {2} failed." -f ($total - $failedRows.Count), $total, $failedRows.Count) -ForegroundColor $(if ($failedRows.Count -or $failure) { 'Yellow' } else { 'Green' })
foreach ($group in ($failedRows | Group-Object Name | Sort-Object Count -Descending | Select-Object -First 25)) {
  Write-Host ("  FAIL [{0}x] {1}" -f $group.Count, $group.Name) -ForegroundColor Yellow
  $sample = $group.Group[0]
  Write-Host ("        [{0}] {1}" -f $sample.Variant, $sample.Where)
  if ($sample.Detail) { Write-Host ("        " + $sample.Detail.Substring(0, [Math]::Min(300, $sample.Detail.Length))) }
}
Write-Host "Full report: $Report"
if ($KeepFiles) { Write-Host "Temporary files kept in: $work" }
Write-Host ''
if ($failedRows.Count -or $failure) { exit 1 } else { exit 0 }
