<#
  Checks the finished website folder ("public") file by file. No browser is needed.

  It reads every page and every other file the build produced and looks for the mistakes
  that are easy to make and hard to see:
    - a link to a page, picture or place that does not exist
    - a WhatsApp link that does not go to the shop's own number
    - a page without its own title or description, or with a wrong address for Google
    - anything loaded from another company's server, or any code written into a page
    - a Google ID that is not the one in the settings
    - a file that should not be public, or something that looks like a password or key
    - a sitemap, robots.txt, ads.txt or security-header file that does not match the site

  Run it after the build, with:  powershell -NoProfile -ExecutionPolicy Bypass -File tools\check.ps1
  It changes nothing.
#>
param(
  [string]$Root = '',        # the folder to check (default: public)
  [string]$ConfigFile = '',  # the settings it was built from (default: site.config.json)
  [string]$DataFile = '',    # the shop data it was built from (default: src\data\shop.json)
  [switch]$Plain             # one line per check, for tools\test.ps1
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web.Extensions

$tools = $PSScriptRoot
$project = Split-Path -Parent $tools
if (-not $Root) { $Root = Join-Path $project 'public' }
if (-not (Test-Path $Root -PathType Container)) {
  Write-Host "Nothing to check yet: the folder $Root does not exist. Run tools\build.ps1 first." -ForegroundColor Yellow
  exit 1
}
$Root = (Resolve-Path $Root).Path.TrimEnd('\')
$utf8 = New-Object System.Text.UTF8Encoding $false
$json = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$json.MaxJsonLength = [int]::MaxValue
$json.RecursionLimit = 200

$rows = New-Object System.Collections.ArrayList
$notes = New-Object System.Collections.ArrayList

function Read-Text([string]$path) { return [System.IO.File]::ReadAllText($path, $utf8) }

function Add-Check([string]$name, $ok, $detail = '') {
  [void]$rows.Add([pscustomobject]@{ Name = $name; Ok = [bool]$ok; Detail = ([string]$detail -replace '\s+', ' ').Trim() })
}

# A check that passes when the list of problems is empty.
function Add-ListCheck([string]$name, $problems) {
  $list = @($problems | Where-Object { $_ } | Select-Object -Unique)
  $detail = (($list | Select-Object -First 8) -join ' | ')
  if ($list.Count -gt 8) { $detail += " | ... and $($list.Count - 8) more" }
  Add-Check $name ($list.Count -eq 0) $detail
}

function Add-Note([string]$heading, [string]$text) { [void]$notes.Add([pscustomobject]@{ Heading = $heading; Text = $text }) }

# ---------------------------------------------------------------- what the site was built from

$configPath = if ($ConfigFile) { $ConfigFile } else { Join-Path $project 'site.config.json' }
$config = (Read-Text $configPath) | ConvertFrom-Json
$dataPath = if ($DataFile) { $DataFile } else { Join-Path $project 'src\data\shop.json' }
$data = (Read-Text $dataPath) | ConvertFrom-Json

$dataJs = Join-Path $Root 'js\data.js'
if (-not (Test-Path $dataJs)) {
  Write-Host "The folder $Root does not look like the built website (js\data.js is missing). Run tools\build.ps1 first." -ForegroundColor Yellow
  exit 1
}
$found = [regex]::Match((Read-Text $dataJs), '(?s)^\s*window\.MZ\s*=\s*(\{.*\})\s*;\s*$')
if (-not $found.Success) { Write-Host 'js\data.js is not in the form the build writes. Run tools\build.ps1 again.' -ForegroundColor Yellow; exit 1 }
$built = $json.DeserializeObject($found.Groups[1].Value)

$siteUrl = [string]$built['siteUrl']
$live = [bool]$siteUrl
# '/mz-site' when the site is kept in a folder of its host (https://name.github.io/mz-site). Otherwise empty.
$siteFolder = if ($siteUrl -match '^https://[^/]+(/.+)$') { $Matches[1] } else { '' }
$ga4 = [string]$built['config']['ga4']
$gtm = [string]$built['config']['gtm']
$adsClient = [string]$built['config']['adsClient']      # filled only while ads are switched on
$adsOn = [bool]$adsClient
$analyticsOn = [bool]($ga4 -or $gtm)
$whatsapp = ([string]$config.business.whatsapp).Trim()

# The same optional overrides the build reads (a .env file, or MZ_... environment variables).
$overrides = @{}
if (-not $ConfigFile) {
  $envFile = Join-Path $project '.env'
  if (Test-Path $envFile) {
    foreach ($line in [System.IO.File]::ReadAllLines($envFile)) {
      if ($line -match '^\s*(MZ_[A-Z0-9_]+)\s*=\s*(.*?)\s*$') { $overrides[$Matches[1]] = $Matches[2].Trim('"').Trim("'") }
    }
  }
  foreach ($name in 'MZ_SITE_URL', 'MZ_GA4_ID', 'MZ_GTM_ID', 'MZ_ADSENSE_PUBLISHER_ID', 'MZ_ADSENSE_SHOW_ADS') {
    $value = [System.Environment]::GetEnvironmentVariable($name)
    if ($value) { $overrides[$name] = $value }
  }
}
function Get-Setting($fromFile, [string]$name) {
  if ($overrides.ContainsKey($name)) { return [string]$overrides[$name] }
  return [string]$fromFile
}
$wantSite = (Get-Setting $config.siteUrl 'MZ_SITE_URL').Trim().TrimEnd('/')
# The same tidying as tools\build.ps1: the host in small letters, a folder after it as typed.
if ($wantSite -match '^(https://[^/]+)(/.*)?$') { $wantSite = $Matches[1].ToLowerInvariant() + [string]$Matches[2] }
$wantGa4 = (Get-Setting $config.analytics.ga4MeasurementId 'MZ_GA4_ID').Trim()
$wantGtm = (Get-Setting $config.analytics.gtmContainerId 'MZ_GTM_ID').Trim()
$account = (Get-Setting $config.adsense.publisherId 'MZ_ADSENSE_PUBLISHER_ID').Trim()
if ($account -eq 'ca-pub-XXXXXXXXXXXXXXXX') { $account = '' }
$wantShow = (Get-Setting $config.adsense.showAds 'MZ_ADSENSE_SHOW_ADS') -match '^(true|1|yes)$'
$slotCount = @($config.adsense.slots.PSObject.Properties | Where-Object { ([string]$_.Value).Trim() }).Count
$wantAdsOn = $wantShow -and $account -and $slotCount -gt 0
$googleCheck = ([string]$config.verification.googleSearchConsole).Trim()
$mapsUrl = ([string]$config.business.mapsUrl).Trim()

$stale = @()
if ($siteUrl -ne $wantSite) { $stale += "web address: built with '$siteUrl', settings say '$wantSite'" }
if ($ga4 -ne $wantGa4) { $stale += "Google Analytics ID: built with '$ga4', settings say '$wantGa4'" }
if ($gtm -ne $wantGtm) { $stale += "Tag Manager ID: built with '$gtm', settings say '$wantGtm'" }
if ($adsClient -ne $(if ($wantAdsOn) { $account } else { '' })) { $stale += "advertising: built with '$adsClient', settings say '$(if ($wantAdsOn) { $account } else { '' })'" }
if ([string]$built['whatsapp'] -ne $whatsapp) { $stale += "WhatsApp number: built with '$($built['whatsapp'])', settings say '$whatsapp'" }
Add-ListCheck 'the folder was built from the settings as they are now (if not: run tools\build.ps1 again)' $stale

# ---------------------------------------------------------------- reading the pages

$tagPattern = New-Object regex '<([a-zA-Z][a-zA-Z0-9\-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|''[^'']*''|[^\s>]+))?)*)\s*/?>'
$attrPattern = New-Object regex '([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|''([^'']*)''|([^\s>]+)))?'

function Get-Attrs([string]$text) {
  $attrs = @{}
  foreach ($m in $attrPattern.Matches($text)) {
    $value = if ($m.Groups[2].Success) { $m.Groups[2].Value } elseif ($m.Groups[3].Success) { $m.Groups[3].Value } else { $m.Groups[4].Value }
    $name = $m.Groups[1].Value.ToLowerInvariant()
    if (-not $attrs.ContainsKey($name)) { $attrs[$name] = [System.Net.WebUtility]::HtmlDecode($value) }
  }
  return $attrs
}

function Get-PlainText([string]$html) {
  $text = [regex]::Replace($html, '(?is)<(script|style|svg|head)\b.*?</\1>', ' ')
  $text = [regex]::Replace($text, '(?s)<[^>]+>', ' ')
  return ([System.Net.WebUtility]::HtmlDecode($text) -replace '\s+', ' ').Trim()
}

$files = @(Get-ChildItem $Root -Recurse -File)
function Get-WebPath($file) { return $file.FullName.Substring($Root.Length).Replace('\', '/') }

$pages = [ordered]@{}
foreach ($file in ($files | Where-Object { $_.Extension -eq '.html' } | Sort-Object FullName)) {
  $relative = Get-WebPath $file
  $path = if ($relative -match '/index\.html$') { $relative.Substring(0, $relative.Length - 10) } else { $relative }
  $html = Read-Text $file.FullName
  $scripts = @([regex]::Matches($html, '(?is)<script\b([^>]*)>(.*?)</script>') | ForEach-Object { @{ Attrs = (Get-Attrs $_.Groups[1].Value); Body = $_.Groups[2].Value } })
  $clean = [regex]::Replace($html, '(?s)<!--.*?-->', '')
  $clean = [regex]::Replace($clean, '(?is)(<script\b[^>]*>).*?(</script>)', '$1$2')
  $tags = @($tagPattern.Matches($clean) | ForEach-Object { @{ Name = $_.Groups[1].Value.ToLowerInvariant(); Attrs = (Get-Attrs $_.Groups[2].Value) } })
  $pages[$path] = @{
    Path = $path; Html = $html; Clean = $clean; Scripts = $scripts; Tags = $tags
    Ids = @($tags | Where-Object { $_.Attrs.ContainsKey('id') } | ForEach-Object { $_.Attrs['id'] })
    Text = Get-PlainText $clean
    Dir = $(if ($path.EndsWith('/')) { $path } else { $path.Substring(0, $path.LastIndexOf('/') + 1) })
  }
}
$indexable = @($pages.Keys | Where-Object { $_ -ne '/404.html' })

function Get-Meta($page, [string]$key) {
  return @($page.Tags | Where-Object { $_.Name -eq 'meta' -and ($_.Attrs['name'] -eq $key -or $_.Attrs['property'] -eq $key) } | ForEach-Object { [string]$_.Attrs['content'] })
}

# Works out where a link leads. Kind is: inside, outside, mail, tel or bad.
$fakeHost = 'site.invalid'
function Resolve-Link($page, [string]$href) {
  $href = $href.Trim()
  if ($href -match '^(mailto|tel):') { return @{ Kind = $Matches[1] -replace 'mailto', 'mail' } }
  if ($live -and ($href -eq $siteUrl -or $href.StartsWith("$siteUrl/"))) { $href = $href.Substring($siteUrl.Length); if (-not $href) { $href = '/' } }
  elseif ($siteFolder -and $href.StartsWith('/') -and -not $href.StartsWith('//')) {
    # The site is kept in a folder of its host, so a link from the top of the host must name that folder.
    if ($href -ne $siteFolder -and -not $href.StartsWith("$siteFolder/")) { return @{ Kind = 'bad'; Why = "leaves the site's folder $siteFolder" } }
    $href = $href.Substring($siteFolder.Length); if (-not $href) { $href = '/' }
  }
  if ($href -match '^[a-zA-Z][a-zA-Z0-9+.\-]*:' -and $href -notmatch '^https?:') { return @{ Kind = 'bad' } }
  try { $uri = New-Object System.Uri((New-Object System.Uri("https://$fakeHost$($page.Dir)")), $href) } catch { return @{ Kind = 'bad' } }
  if ($uri.Host -ne $fakeHost) { return @{ Kind = 'outside'; Url = $uri.AbsoluteUri; Host = $uri.Host; Scheme = $uri.Scheme } }
  return @{ Kind = 'inside'; Path = [System.Uri]::UnescapeDataString($uri.AbsolutePath); Fragment = [System.Uri]::UnescapeDataString($uri.Fragment.TrimStart('#')); Query = $uri.Query }
}

function Test-InsideTarget([string]$path) {
  # Returns '' when the address leads to a file of the site, otherwise what is wrong with it.
  $local = Join-Path $Root ($path.TrimStart('/') -replace '/', '\')
  if ($path.EndsWith('/')) {
    if (Test-Path -LiteralPath (Join-Path $local 'index.html') -PathType Leaf) { return '' }
    return 'no such page'
  }
  if (Test-Path -LiteralPath $local -PathType Leaf) { return '' }
  if (Test-Path -LiteralPath $local -PathType Container) { return 'should end with /' }
  return 'no such file'
}

# ---------------------------------------------------------------- 1. files that may be public

$allowedTypes = '.html', '.css', '.js', '.txt', '.xml', '.jpg', '.png', '.webp', '.woff2', '.ico', '.svg'
$strangers = @($files | Where-Object { $allowedTypes -notcontains $_.Extension.ToLowerInvariant() -and $_.Name -notin '_headers', '_redirects' } | ForEach-Object { Get-WebPath $_ })
Add-ListCheck 'the folder holds only website files (pages, styles, scripts, pictures, fonts, text)' $strangers
$private = @($files | Where-Object { $_.Name -match '^(\.env.*|site\.config\.json|build-manifest\.json|.*\.(map|ps1|bat|md|log|bak|zip|psd|csv)|Thumbs\.db|\.DS_Store|desktop\.ini)$' } | ForEach-Object { Get-WebPath $_ })
Add-ListCheck 'no settings file, script, backup or working file has slipped into the public folder' $private
foreach ($must in 'index.html', '404.html', 'robots.txt', 'ads.txt', '_headers', 'css\site.css', 'css\nojs.css', 'js\site.js', 'js\privacy.js', 'js\data.js', 'images\favicon.png') {
  Add-Check "the file $($must.Replace('\', '/')) is there" (Test-Path -LiteralPath (Join-Path $Root $must) -PathType Leaf)
}
$leftovers = @($pages.Values | Where-Object { $_.Html -match '\{\{' -or $_.Clean -match '\}\}' } | ForEach-Object { $_.Path })
Add-ListCheck 'no page has an unfilled {{...}} placeholder left in it' $leftovers

# ---------------------------------------------------------------- 2. what search engines read

$noTitle = @(); $noDescription = @(); $badLength = @(); $noLang = @(); $noViewport = @(); $wrongCanonical = @(); $wrongOg = @(); $noH1 = @(); $badHeadings = @()
$titles = @{}; $descriptions = @{}; $canonicals = @{}
foreach ($page in $pages.Values) {
  $path = $page.Path
  $title = @([regex]::Matches($page.Html, '(?is)<title>(.*?)</title>') | ForEach-Object { [System.Net.WebUtility]::HtmlDecode($_.Groups[1].Value).Trim() })
  $description = @(Get-Meta $page 'description')
  if ($title.Count -ne 1 -or -not $title[0]) { $noTitle += $path }
  if ($description.Count -ne 1 -or -not $description[0]) { $noDescription += $path }
  if ($title.Count -eq 1 -and ($title[0].Length -lt 10 -or $title[0].Length -gt 70)) { $badLength += "$path title is $($title[0].Length) characters" }
  if ($description.Count -eq 1 -and ($description[0].Length -lt 70 -or $description[0].Length -gt 170)) { $badLength += "$path description is $($description[0].Length) characters" }
  if ($path -ne '/404.html') {
    if ($title.Count -eq 1) { if ($titles.ContainsKey($title[0])) { $titles[$title[0]] += $path } else { $titles[$title[0]] = @($path) } }
    if ($description.Count -eq 1) { if ($descriptions.ContainsKey($description[0])) { $descriptions[$description[0]] += $path } else { $descriptions[$description[0]] = @($path) } }
  }
  if (@($page.Tags | Where-Object { $_.Name -eq 'html' -and $_.Attrs['lang'] -eq 'en' }).Count -ne 1) { $noLang += $path }
  if (@(Get-Meta $page 'viewport').Count -ne 1) { $noViewport += $path }

  $canonical = @($page.Tags | Where-Object { $_.Name -eq 'link' -and $_.Attrs['rel'] -eq 'canonical' } | ForEach-Object { [string]$_.Attrs['href'] })
  $robots = @(Get-Meta $page 'robots')
  if ($path -eq '/404.html') {
    if ($canonical.Count -ne 0 -or $robots -notcontains 'noindex') { $wrongCanonical += "$path should say noindex and give no canonical address" }
  }
  else {
    $want = if ($live) { $siteUrl + $path } else { $path }
    if ($canonical.Count -ne 1 -or $canonical[0] -cne $want) { $wrongCanonical += "$path says '$($canonical -join ', ')', should be '$want'" }
    if ($robots.Count) { $wrongCanonical += "$path carries a robots tag ($($robots -join ', ')) and would be kept out of Google" }
    if ($canonical.Count -eq 1) { if ($canonicals.ContainsKey($canonical[0])) { $canonicals[$canonical[0]] += $path } else { $canonicals[$canonical[0]] = @($path) } }
  }

  if ($title.Count -eq 1 -and (@(Get-Meta $page 'og:title') -join '|') -cne $title[0]) { $wrongOg += "$path og:title" }
  if ($description.Count -eq 1 -and (@(Get-Meta $page 'og:description') -join '|') -cne $description[0]) { $wrongOg += "$path og:description" }
  if ((@(Get-Meta $page 'og:site_name') -join '|') -cne [string]$config.siteName) { $wrongOg += "$path og:site_name" }
  if (@(Get-Meta $page 'og:type').Count -ne 1) { $wrongOg += "$path og:type" }
  $card = @(Get-Meta $page 'twitter:card') -join '|'
  $ogUrl = @(Get-Meta $page 'og:url')
  $ogImage = @(Get-Meta $page 'og:image')
  if ($live -and $path -ne '/404.html') {
    if (($ogUrl -join '|') -cne ($siteUrl + $path)) { $wrongOg += "$path og:url is '$($ogUrl -join '|')'" }
    if ($ogImage.Count -eq 1) {
      if (-not $ogImage[0].StartsWith("$siteUrl/images/") -or (Test-InsideTarget $ogImage[0].Substring($siteUrl.Length))) { $wrongOg += "$path og:image '$($ogImage[0])' is not a picture of this site" }
      if ($card -ne 'summary_large_image') { $wrongOg += "$path twitter:card should be summary_large_image" }
      if (@(Get-Meta $page 'og:image:width').Count -ne 1 -or @(Get-Meta $page 'og:image:alt').Count -ne 1) { $wrongOg += "$path og:image has no size or description" }
    }
    elseif ($card -ne 'summary') { $wrongOg += "$path twitter:card" }
  }
  elseif (-not $live) {
    if ($ogUrl.Count -or $ogImage.Count) { $wrongOg += "$path gives a preview address before the web address is known" }
    if ($card -ne 'summary') { $wrongOg += "$path twitter:card" }
  }

  $headings = @($page.Tags | Where-Object { $_.Name -match '^h[1-6]$' } | ForEach-Object { [int]$_.Name.Substring(1) })
  if (@($headings | Where-Object { $_ -eq 1 }).Count -ne 1 -or $headings[0] -ne 1) { $noH1 += $path }
  for ($i = 1; $i -lt $headings.Count; $i++) {
    if ($headings[$i] -gt $headings[$i - 1] + 1) { $badHeadings += "$path jumps from h$($headings[$i - 1]) to h$($headings[$i])"; break }
  }
}
Add-ListCheck 'every page has exactly one title' $noTitle
Add-ListCheck 'every page has exactly one description' $noDescription
Add-ListCheck 'titles are 10 to 70 characters, descriptions 70 to 170' $badLength
Add-ListCheck 'no two pages share a title' @($titles.Keys | Where-Object { $titles[$_].Count -gt 1 } | ForEach-Object { "'$_' on " + ($titles[$_] -join ' and ') })
Add-ListCheck 'no two pages share a description' @($descriptions.Keys | Where-Object { $descriptions[$_].Count -gt 1 } | ForEach-Object { ($descriptions[$_] -join ' and ') })
Add-ListCheck 'every page says it is in English' $noLang
Add-ListCheck 'every page tells phones how wide it is' $noViewport
Add-ListCheck $(if ($live) { 'every page names its own full address as the one for Google (canonical)' } else { 'every page names its own address as the one for Google (canonical; the full address is added once the web address is set)' }) $wrongCanonical
Add-ListCheck 'no two pages claim the same address' @($canonicals.Keys | Where-Object { $canonicals[$_].Count -gt 1 } | ForEach-Object { "$_ : " + ($canonicals[$_] -join ' and ') })
Add-ListCheck 'link previews (Open Graph and X/Twitter tags) match each page' $wrongOg
Add-ListCheck 'every page has one main heading, and it comes first' $noH1
Add-ListCheck 'headings go down one level at a time' $badHeadings

$verifyTags = @($pages.Values | ForEach-Object { $p = $_; Get-Meta $p 'google-site-verification' | ForEach-Object { "$($p.Path)=$_" } })
$wantVerify = if ($googleCheck) { @("/=$googleCheck") } else { @() }
Add-Check 'the Search Console code is the one in the settings, on the home page only (none when none is set)' (($verifyTags -join ' ') -ceq ($wantVerify -join ' ')) ($verifyTags -join ' ')
$accountTags = @($pages.Values | ForEach-Object { $p = $_; $t = @(Get-Meta $p 'google-adsense-account'); if ($t.Count -ne $(if ($account) { 1 } else { 0 }) -or ($account -and $t[0] -cne $account)) { "$($p.Path): '$($t -join ', ')'" } })
Add-ListCheck $(if ($account) { 'every page carries the AdSense account tag from the settings' } else { 'no page carries an AdSense account tag, because no publisher ID is set' }) $accountTags

# ---------------------------------------------------------------- 3. code and outside resources in the pages

$inlineCode = @(); $outsideLoads = @(); $badTags = @(); $notDeferred = @(); $wrongScripts = @(); $insecure = @(); $dupIds = @(); $badImages = @(); $badForms = @()
foreach ($page in $pages.Values) {
  $path = $page.Path
  foreach ($script in $page.Scripts) {
    $type = [string]$script.Attrs['type']
    if ($type -eq 'application/ld+json') { continue }
    if (-not $script.Attrs.ContainsKey('src')) { if ($script.Body.Trim()) { $inlineCode += "$path has a script written into the page" }; continue }
    $target = Resolve-Link $page $script.Attrs['src']
    if ($target.Kind -ne 'inside') { $outsideLoads += "$path loads a script from $($script.Attrs['src'])" }
    if (-not $script.Attrs.ContainsKey('defer')) { $notDeferred += "$path $($script.Attrs['src'])" }
  }
  $names = @($page.Scripts | Where-Object { $_.Attrs.ContainsKey('src') } | ForEach-Object { ([string]$_.Attrs['src'] -replace '\?.*$', '') -replace '^.*/', '' }) -join ' '
  if ($names -ne 'data.js privacy.js site.js') { $wrongScripts += "$path loads: $names" }

  foreach ($tag in $page.Tags) {
    if ($tag.Name -eq 'style') { $inlineCode += "$path has a style block" }
    if ($tag.Name -in 'iframe', 'frame', 'object', 'embed', 'applet', 'base') { $badTags += "$path uses <$($tag.Name)>" }
    if ($tag.Name -eq 'meta' -and $tag.Attrs['http-equiv'] -eq 'refresh') { $badTags += "$path redirects by itself (meta refresh)" }
    foreach ($name in $tag.Attrs.Keys) {
      $value = [string]$tag.Attrs[$name]
      if ($name -eq 'style') { $inlineCode += "$path <$($tag.Name)> carries its own style attribute" }
      if ($name -match '^on[a-z]+$') { $inlineCode += "$path <$($tag.Name)> carries $name" }
      if ($name -in 'href', 'src', 'action', 'formaction', 'poster', 'data' -and $value -match '^\s*(javascript|vbscript|data):') { $inlineCode += "$path <$($tag.Name) $name> uses $($Matches[1]):" }
      if ($value -match 'http://' -and $name -notmatch '^xmlns') { $insecure += "$path <$($tag.Name) $name>: $value" }
    }
    if ($tag.Name -eq 'link' -and $tag.Attrs['rel'] -in 'stylesheet', 'preload', 'icon', 'apple-touch-icon', 'manifest', 'preconnect', 'dns-prefetch', 'prefetch', 'modulepreload') {
      if ((Resolve-Link $page ([string]$tag.Attrs['href'])).Kind -ne 'inside') { $outsideLoads += "$path <link rel=$($tag.Attrs['rel'])> points to $($tag.Attrs['href'])" }
    }
    if ($tag.Name -in 'img', 'source', 'video', 'audio', 'track') {
      $sources = @()
      if ($tag.Attrs.ContainsKey('src')) { $sources += $tag.Attrs['src'] }
      if ($tag.Attrs.ContainsKey('srcset')) { $sources += @($tag.Attrs['srcset'] -split ',' | ForEach-Object { ($_.Trim() -split '\s+')[0] } | Where-Object { $_ }) }
      foreach ($source in $sources) { if ((Resolve-Link $page $source).Kind -ne 'inside') { $outsideLoads += "$path shows a picture from $source" } }
    }
    if ($tag.Name -eq 'img') {
      foreach ($need in 'alt', 'width', 'height') { if (-not $tag.Attrs.ContainsKey($need)) { $badImages += "$path $($tag.Attrs['src']) has no $need" } }
    }
    if ($tag.Name -eq 'form') {
      if ($tag.Attrs.ContainsKey('action') -and (Resolve-Link $page $tag.Attrs['action']).Kind -ne 'inside') { $badForms += "$path sends a form to $($tag.Attrs['action'])" }
      if ([string]$tag.Attrs['method'] -match '^post$') { $badForms += "$path has a form that posts to a server, and this site has no server" }
    }
    if ($tag.Name -eq 'input' -and [string]$tag.Attrs['type'] -in 'password', 'file') { $badForms += "$path asks for a $($tag.Attrs['type'])" }
    if ($tag.Name -in 'input', 'textarea', 'select' -and ([string]$tag.Attrs['name'] + ' ' + [string]$tag.Attrs['autocomplete']) -match 'card|cvv|cvc|iban|cc-|password') { $badForms += "$path has a field that asks for payment or password details" }
  }
  $seen = @{}
  foreach ($id in $page.Ids) { if ($seen.ContainsKey($id)) { $dupIds += "$path #$id" } else { $seen[$id] = $true } }
}
Add-ListCheck 'no page has code or styling written into it (which is what lets the strict security policy work)' $inlineCode
Add-ListCheck 'no page loads a script, style, font or picture from another website' $outsideLoads
Add-ListCheck 'no page uses frames, plugins, a changed base address or a self-redirect' $badTags
Add-ListCheck 'every page loads exactly its three scripts: data.js, privacy.js, site.js' $wrongScripts
Add-ListCheck 'scripts never hold up the page (defer)' $notDeferred
Add-ListCheck 'nothing is addressed with plain http://' $insecure
Add-ListCheck 'no id is used twice on a page' $dupIds
Add-ListCheck 'every picture has alt text, a width and a height' $badImages
Add-ListCheck 'no form is sent to a server, and none asks for a password, file or payment details' $badForms

# ---------------------------------------------------------------- 4. links

$allowedHosts = @(
  'wa.me',                     # the shop's WhatsApp
  'www.whatsapp.com',          # WhatsApp's own privacy policy, linked from ours
  'www.google.com',            # Google Maps, and Google's ad settings
  'maps.app.goo.gl', 'goo.gl', 'maps.google.com',
  'policies.google.com', 'support.google.com', 'adssettings.google.com', 'myadcenter.google.com', 'tools.google.com',
  'www.aboutads.info', 'optout.aboutads.info', 'www.youronlinechoices.eu', 'optout.networkadvertising.org'
)
$dead = @(); $badOutside = @(); $badWa = @(); $unsafeTabs = @(); $fewWa = @(); $notRooted = @(); $outside = @{}; $waMessages = @{}
$graph = @{}
foreach ($page in $pages.Values) {
  $path = $page.Path
  $graph[$path] = @()
  $waCount = 0
  foreach ($tag in $page.Tags) {
    $targets = @()
    foreach ($name in 'href', 'src', 'poster', 'action') { if ($tag.Attrs.ContainsKey($name)) { $targets += , @($name, [string]$tag.Attrs[$name]) } }
    if ($tag.Attrs.ContainsKey('srcset')) { foreach ($part in ($tag.Attrs['srcset'] -split ',')) { $one = ($part.Trim() -split '\s+')[0]; if ($one) { $targets += , @('srcset', $one) } } }
    foreach ($pair in $targets) {
      $href = $pair[1]
      if ($tag.Name -eq 'link' -and $tag.Attrs['rel'] -eq 'canonical') { continue }
      $target = Resolve-Link $page $href
      if ($target.Kind -eq 'bad') { $dead += "$path -> $href ($(if ($target.Why) { $target.Why } else { 'not an ordinary web address' }))"; continue }
      if ($target.Kind -in 'mail', 'tel') { continue }
      if ($target.Kind -eq 'inside') {
        if ($path -eq '/404.html' -and -not $href.StartsWith('/') -and -not $href.StartsWith('#')) { $notRooted += "$href" }
        $problem = Test-InsideTarget $target.Path
        if ($problem) { $dead += "$path -> $href ($problem)"; continue }
        if ($tag.Name -eq 'a' -and $pages.Contains($target.Path)) { $graph[$path] += $target.Path }
        if ($target.Fragment) {
          $where = if ($pages.Contains($target.Path)) { $pages[$target.Path] } else { $null }
          if ($where -and $where.Ids -cnotcontains $target.Fragment) { $dead += "$path -> $href (no place called #$($target.Fragment) on that page)" }
        }
        continue
      }
      # A link to another website.
      if ($tag.Name -ne 'a') { continue }   # anything else from outside is reported by the section above
      if ($target.Scheme -ne 'https') { $badOutside += "$path -> $href (not https)" }
      if ($allowedHosts -notcontains $target.Host) { $badOutside += "$path -> $href (a website that is not on the list in tools\check.ps1)" }
      if ($tag.Attrs['target'] -eq '_blank' -and [string]$tag.Attrs['rel'] -notmatch '\bnoopener\b') { $unsafeTabs += "$path -> $href" }
      if ($target.Host -eq 'wa.me' -or $target.Host -match 'whatsapp' -and $target.Url -notmatch '^https://www\.whatsapp\.com/legal/') {
        $waCount++
        $shape = [regex]::Match($href, '^https://wa\.me/(\d+)\?text=([^&#\s]+)$')
        if (-not $shape.Success) { $badWa += "$path -> $href (not in the form https://wa.me/number?text=message)"; continue }
        if ($shape.Groups[1].Value -ne $whatsapp) { $badWa += "$path -> a WhatsApp link to $($shape.Groups[1].Value), not the shop's $whatsapp"; continue }
        $message = ''
        try { $message = [System.Uri]::UnescapeDataString($shape.Groups[2].Value) } catch { $badWa += "$path -> a WhatsApp message that cannot be read back"; continue }
        if (-not $message.Trim() -or $message -match '[\x00-\x09\x0B-\x1F\x7F<>]') { $badWa += "$path -> a WhatsApp message that is empty or has odd characters" }
        if ($tag.Attrs['target'] -ne '_blank' -or -not $tag.Attrs['data-wa']) { $badWa += "$path -> a WhatsApp link that does not open in a new tab or has no data-wa label" }
        $waMessages[$message] = $true
      }
      else { $outside[$target.Url] = $true }
    }
  }
  if ($waCount -lt 2) { $fewWa += "$path has $waCount" }
}
Add-ListCheck 'every link, picture, style and script address inside the site leads to something that exists' $dead
Add-ListCheck 'the "page not found" page uses full paths, so it works whatever address was typed' $notRooted
Add-ListCheck 'links to other websites use https and only go to the websites on the approved list' $badOutside
Add-ListCheck 'every link that opens a new tab is cut off from the page it came from (noopener)' $unsafeTabs
Add-ListCheck "every WhatsApp link goes to the shop's own number ($whatsapp) and carries only a message" $badWa
Add-ListCheck 'every page offers at least two ways to reach WhatsApp' $fewWa

# Can every page be reached by following links from the home page?
$reached = @{ '/' = $true }
$queue = New-Object System.Collections.Queue
$queue.Enqueue('/')
while ($queue.Count) { foreach ($next in $graph[$queue.Dequeue()]) { if (-not $reached.ContainsKey($next)) { $reached[$next] = $true; $queue.Enqueue($next) } } }
Add-ListCheck 'every page can be reached by following links from the home page' @($indexable | Where-Object { -not $reached.ContainsKey($_) })

foreach ($url in ($outside.Keys | Sort-Object)) { Add-Note 'Links to other websites' $url }
foreach ($message in ($waMessages.Keys | Sort-Object)) { Add-Note 'Ready-made WhatsApp messages' ($message -replace "`n", ' / ') }

# ---------------------------------------------------------------- 5. structured data

$banned = 'aggregateRating', 'review', 'reviews', 'ratingValue', 'reviewCount', 'ratingCount', 'openingHours', 'openingHoursSpecification', 'geo', 'priceRange', 'award', 'awards', 'availability', 'brand', 'material', 'hasCertification', 'founder', 'foundingDate', 'numberOfEmployees', 'sameAs'
$script:ldKeys = @(); $script:ldUrls = @(); $script:ldTypes = @()
function Read-Node($node) {
  if ($node -is [System.Collections.IDictionary]) {
    foreach ($key in @($node.Keys)) {
      $script:ldKeys += $key
      if ($key -eq '@type') { $script:ldTypes += @($node[$key]) }
      if ($node[$key] -is [string]) { if ($node[$key] -match '^https?://' -and $key -ne '@context') { $script:ldUrls += , @($key, $node[$key]) } }
      else { Read-Node $node[$key] }
    }
  }
  elseif ($node -is [System.Collections.IEnumerable] -and $node -isnot [string]) { foreach ($item in $node) { if ($item -is [string]) { if ($item -match '^https?://') { $script:ldUrls += , @('list', $item) } } else { Read-Node $item } } }
}
function Find-Nodes($node, [string]$type) {
  $hits = @()
  if ($node -is [System.Collections.IDictionary]) {
    if (@($node['@type']) -contains $type) { $hits += , $node }
    foreach ($key in @($node.Keys)) { if ($node[$key] -isnot [string]) { $hits += @(Find-Nodes $node[$key] $type) } }
  }
  elseif ($node -is [System.Collections.IEnumerable] -and $node -isnot [string]) { foreach ($item in $node) { $hits += @(Find-Nodes $item $type) } }
  return $hits
}

$ldProblems = @(); $ldFacts = @(); $typesByPage = @{}
foreach ($page in $pages.Values) {
  $path = $page.Path
  $blocks = @($page.Scripts | Where-Object { [string]$_.Attrs['type'] -eq 'application/ld+json' })
  if (-not $live -or $path -eq '/404.html') {
    if ($blocks.Count) { $ldProblems += "$path has structured data although " + $(if ($live) { 'it is the not-found page' } else { 'the web address is not set yet' }) }
    continue
  }
  $parsed = @()
  foreach ($block in $blocks) {
    try { $parsed += , $json.DeserializeObject($block.Body) } catch { $ldProblems += "$path has structured data that cannot be read: $($_.Exception.Message)"; continue }
    if ($block.Body -match '</|<!--') { $ldProblems += "$path has structured data containing HTML" }
  }
  $script:ldKeys = @(); $script:ldUrls = @(); $script:ldTypes = @()
  foreach ($node in $parsed) {
    if ($node['@context'] -ne 'https://schema.org') { $ldProblems += "$path structured data does not name schema.org" }
    Read-Node $node
  }
  $typesByPage[$path] = @($script:ldTypes | Sort-Object -Unique)
  foreach ($key in ($script:ldKeys | Select-Object -Unique)) { if ($banned -contains $key) { $ldProblems += "$path structured data makes a claim nobody confirmed: $key" } }
  foreach ($pair in $script:ldUrls) {
    $url = $pair[1]
    if ($pair[0] -eq 'hasMap' -and $url -eq $mapsUrl) { continue }
    if (-not ($url -eq $siteUrl -or $url.StartsWith("$siteUrl/"))) { $ldProblems += "$path structured data points to another website: $url"; continue }
    $inside = ($url.Substring($siteUrl.Length) -replace '#.*$', '')
    if ($inside -and (Test-InsideTarget ([System.Uri]::UnescapeDataString($inside)))) { $ldProblems += "$path structured data points to something that does not exist: $url" }
  }

  $types = $typesByPage[$path]
  $isProduct = $path -match '^/shop/.+'
  $isArticle = $path -match '^/blog/.+'
  $want = @()
  if ($path -eq '/') { $want = 'ContactPoint', 'Country', 'OnlineStore', 'PostalAddress', 'WebSite' }
  elseif ($path -eq '/contact/') { $want = 'ContactPoint', 'Country', 'OnlineStore', 'PostalAddress' }
  elseif ($path -eq '/shop/') { $want = 'ItemList', 'ListItem' }
  elseif ($isArticle) { $want = 'BlogPosting', 'BreadcrumbList', 'ImageObject', 'ListItem', 'Organization' }
  $shown = $page.Clean -match 'class="crumbs"'
  if (-not $isProduct -and -not $isArticle -and $shown) { $want = @($want) + 'BreadcrumbList', 'ListItem' }
  if ($isProduct) {
    # The page's address says which design it is. Its prices are read from the shop data, not from the built
    # site: one price per size for a printed set, otherwise the design's own price or the price of its range.
    $entry = @($built['products'] | Where-Object { $path -eq "/$($_['path'])" })[0]
    $product = @($data.products | Where-Object { $entry -and $_.id -eq $entry['id'] })[0]
    $range = @($data.ranges | Where-Object { $product -and $_.id -eq $product.range })[0]
    if (-not $product -or -not $range) { $ldProblems += "$path is a design page, but the shop data has no design for it"; continue }
    $candidates = if ($range.sized) { @($data.sizes | ForEach-Object { $product.prices.($_.id) }) } elseif ($null -ne $product.price) { @($product.price) } else { @($range.price) }
    $prices = @($candidates | Where-Object { $null -ne $_ -and "$_" -match '^\d+(\.\d+)?$' -and [double]$_ -gt 0 })
    $want = 'BreadcrumbList', 'ListItem'
    if ($prices.Count -eq 1) { $want += 'Offer', 'Product' } elseif ($prices.Count -gt 1) { $want += 'AggregateOffer', 'Product' }
    $nodes = @($parsed | ForEach-Object { Find-Nodes $_ 'Product' })
    if ($prices.Count -and $nodes.Count -eq 1) {
      $offer = $nodes[0]['offers']
      $low = ($prices | Measure-Object -Minimum).Minimum; $high = ($prices | Measure-Object -Maximum).Maximum
      $said = if ($prices.Count -eq 1) { "$($offer['price'])" } else { "$($offer['lowPrice'])-$($offer['highPrice'])-$($offer['offerCount'])" }
      $real = if ($prices.Count -eq 1) { "$low" } else { "$low-$high-$($prices.Count)" }
      if ($said -ne $real -or $offer['priceCurrency'] -ne 'PKR') { $ldProblems += "$path structured data gives prices '$said $($offer['priceCurrency'])' but the shop data says '$real PKR'" }
      if (-not ([string]$nodes[0]['name']).StartsWith([string]$product.name)) { $ldProblems += "$path structured data names another product" }
    }
  }
  if ((@($types | Sort-Object) -join ' ') -ne (@($want | Sort-Object -Unique) -join ' ')) { $ldProblems += "$path has structured data of kinds '$($types -join ' ')' but should have '$(@($want | Sort-Object -Unique) -join ' ')'" }

  foreach ($node in @($parsed | ForEach-Object { Find-Nodes $_ 'OnlineStore' })) {
    $address = $node['address']
    $facts = [ordered]@{
      name = @($node['name'], [string]$config.siteName); telephone = @($node['telephone'], "+$whatsapp")
      street = @($address['streetAddress'], [string]$config.business.streetAddress); locality = @($address['addressLocality'], [string]$config.business.locality)
      region = @($address['addressRegion'], [string]$config.business.region); country = @($address['addressCountry'], [string]$config.business.countryCode)
    }
    $facts.area = @([string]$node['areaServed']['name'], [string]$config.business.country)
    foreach ($key in $facts.Keys) { if ([string]$facts[$key][0] -cne $facts[$key][1]) { $ldFacts += "$path says $key is '$($facts[$key][0])', settings say '$($facts[$key][1])'" } }
    if ($node.ContainsKey('hasMap') -and $config.business.mapsIsExactShopPin -ne $true) { $ldFacts += "$path gives a map pin although the settings say the exact pin is not confirmed" }
  }
  foreach ($node in @($parsed | ForEach-Object { Find-Nodes $_ 'BreadcrumbList' })) {
    $items = @($node['itemListElement'])
    if ([string]$items[-1]['item'] -ne ($siteUrl + $path)) { $ldProblems += "$path breadcrumb data does not end at the page itself" }
    if (-not $shown) { $ldProblems += "$path has breadcrumb data but shows no breadcrumb trail" }
    foreach ($item in $items) { if ($page.Text -notmatch [regex]::Escape([string]$item['name'])) { $ldProblems += "$path breadcrumb data names '$($item['name'])', which the page does not show" } }
  }
  foreach ($node in @($parsed | ForEach-Object { Find-Nodes $_ 'BlogPosting' })) {
    if ($page.Text -notmatch [regex]::Escape([string]$node['headline'])) { $ldProblems += "$path article data has a headline the page does not show" }
    if ([string]$node['datePublished'] -notmatch '^\d{4}-\d{2}-\d{2}' -or [string]$node['dateModified'] -lt [string]$node['datePublished']) { $ldProblems += "$path article data has odd dates" }
    if ([string]$node['mainEntityOfPage'] -ne ($siteUrl + $path)) { $ldProblems += "$path article data names another page" }
  }
}
Add-ListCheck $(if ($live) { 'structured data: readable, about this site only, the right kind for each page, and free of ratings, reviews, opening hours and other unconfirmed claims' } else { 'no structured data is published until the web address is set' }) $ldProblems
if ($live) {
  Add-ListCheck 'structured data: the shop name, phone and address are exactly those in the settings' $ldFacts
  foreach ($path in ($typesByPage.Keys | Sort-Object)) { if ($typesByPage[$path].Count) { Add-Note 'Structured data on each page' ("{0,-62} {1}" -f $path, ($typesByPage[$path] -join ', ')) } }
}

# ---------------------------------------------------------------- 6. sitemap, robots.txt, ads.txt

$robots = (Read-Text (Join-Path $Root 'robots.txt')) -split "`r?`n"
$rules = @($robots | Where-Object { $_.Trim() -and -not $_.Trim().StartsWith('#') })
$blocked = @($rules | Where-Object { $_ -match '^\s*Disallow\s*:\s*\S' })
Add-Check 'robots.txt lets search engines read every page, picture, style and script' ($rules -contains 'User-agent: *' -and $blocked.Count -eq 0) ($blocked -join ' | ')
$sitemapLines = @($rules | Where-Object { $_ -match '^\s*Sitemap\s*:' })
$sitemapFile = Join-Path $Root 'sitemap.xml'
if ($live) {
  Add-Check 'robots.txt points to the sitemap' ($sitemapLines.Count -eq 1 -and $sitemapLines[0] -ceq "Sitemap: $siteUrl/sitemap.xml") ($sitemapLines -join ' | ')
  $sitemapProblems = @()
  if (-not (Test-Path $sitemapFile)) { $sitemapProblems += 'sitemap.xml is missing' }
  else {
    try {
      $xml = [xml](Read-Text $sitemapFile)
      if ($xml.DocumentElement.LocalName -ne 'urlset' -or $xml.DocumentElement.NamespaceURI -ne 'http://www.sitemaps.org/schemas/sitemap/0.9') { $sitemapProblems += 'not a sitemap' }
      $entries = @($xml.DocumentElement.ChildNodes | Where-Object { $_.LocalName -eq 'url' })
      $locs = @($entries | ForEach-Object { [string]$_.loc })
      $want = @($indexable | ForEach-Object { $siteUrl + $_ })
      foreach ($loc in $locs) {
        if ($want -cnotcontains $loc) { $sitemapProblems += "lists $loc, which is not a page of the site" }
        if ($loc -match '[?#]' -or -not $loc.EndsWith('/')) { $sitemapProblems += "lists $loc, which is not a clean page address" }
      }
      foreach ($page in $want) { if ($locs -cnotcontains $page) { $sitemapProblems += "leaves out $page" } }
      if (@($locs | Select-Object -Unique).Count -ne $locs.Count) { $sitemapProblems += 'lists a page twice' }
      $today = (Get-Date).ToString('yyyy-MM-dd')
      foreach ($entry in $entries) { $when = [string]$entry.lastmod; if ($when -notmatch '^\d{4}-\d{2}-\d{2}$' -or $when -gt $today) { $sitemapProblems += "$($entry.loc) has the date '$when'" } }
      Add-Note 'Sitemap' "$($locs.Count) pages listed in sitemap.xml"
    } catch { $sitemapProblems += "cannot be read: $($_.Exception.Message)" }
  }
  Add-ListCheck 'sitemap.xml lists every page once, with its full address, and nothing else' $sitemapProblems
}
else {
  Add-Check 'no sitemap is published until the web address is set (robots.txt does not mention one either)' ($sitemapLines.Count -eq 0 -and -not (Test-Path $sitemapFile)) ''
}

$adsLines = @((Read-Text (Join-Path $Root 'ads.txt')) -split "`r?`n" | Where-Object { $_.Trim() -and -not $_.Trim().StartsWith('#') })
if ($account) {
  $wantLine = 'google.com, ' + ($account -replace '^ca-', '') + ', DIRECT, f08c47fec0942fa0'
  Add-Check 'ads.txt names the AdSense account from the settings, and nobody else' ($adsLines.Count -eq 1 -and $adsLines[0] -ceq $wantLine) ($adsLines -join ' | ')
}
else {
  Add-Check 'ads.txt names no seller, because no publisher ID is set (nothing is made up)' ($adsLines.Count -eq 0) ($adsLines -join ' | ')
}

# ---------------------------------------------------------------- 7. Google IDs, secrets, script and style files

$textFiles = @($files | Where-Object { $_.Extension -in '.html', '.css', '.js', '.txt', '.xml', '.svg' -or $_.Name -eq '_headers' })
$strayIds = @(); $secrets = @()
$idPatterns = @(
  @('\bG-[A-Z0-9]{6,}\b', $ga4), @('\bGTM-[A-Z0-9]{4,}\b', $gtm), @('\bca-pub-[0-9X]{6,}\b', $account), @('\bUA-\d{4,}-\d+\b', ''), @('\bAW-\d{6,}\b', '')
)
$secretPatterns = @(
  '-----BEGIN [A-Z ]*PRIVATE KEY-----', '\bAKIA[0-9A-Z]{16}\b', '\bAIza[0-9A-Za-z_\-]{35}\b', '\bsk_(live|test)_[0-9a-zA-Z]{16,}', '\bxox[baprs]-[0-9A-Za-z\-]{10,}',
  '\bgh[pousr]_[A-Za-z0-9]{30,}', '\beyJ[A-Za-z0-9_\-]{20,}\.[A-Za-z0-9_\-]{20,}\.', '(?i)\b(password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\b\s*[:=]\s*["''][^"'']{4,}'
)
foreach ($file in $textFiles) {
  $text = Read-Text $file.FullName
  $name = Get-WebPath $file
  foreach ($pattern in $idPatterns) {
    foreach ($hit in [regex]::Matches($text, $pattern[0])) { if ($hit.Value -cne $pattern[1]) { $strayIds += "$name contains $($hit.Value)" } }
  }
  foreach ($pattern in $secretPatterns) { if ($text -match $pattern) { $secrets += "$name matches $pattern" } }
}
Add-ListCheck 'the only Google IDs anywhere in the site are the ones in the settings (none are made up)' $strayIds
Add-ListCheck 'nothing in the site looks like a password, private key or access token' $secrets

$cssProblems = @(); $jsProblems = @()
foreach ($file in ($files | Where-Object { $_.Extension -eq '.css' })) {
  $text = [regex]::Replace((Read-Text $file.FullName), '(?s)/\*.*?\*/', '')
  $name = Get-WebPath $file
  if ($text -match '@import') { $cssProblems += "$name uses @import" }
  if ($text -match 'expression\s*\(|(?<![a-z\-])behavior\s*:|-moz-binding') { $cssProblems += "$name uses an unsafe old browser feature" }
  foreach ($hit in [regex]::Matches($text, 'url\(\s*["'']?([^"'')]+)["'']?\s*\)')) {
    $target = $hit.Groups[1].Value
    if ($target -match '^(https?:)?//') { $cssProblems += "$name loads $target from another website"; continue }
    if ($target -match '^data:') { $cssProblems += "$name embeds a data: file, which the security policy refuses"; continue }
    $dir = $name.Substring(0, $name.LastIndexOf('/') + 1)
    $resolved = (New-Object System.Uri((New-Object System.Uri("https://$fakeHost$dir")), ($target -replace '[?#].*$', ''))).AbsolutePath
    if (Test-InsideTarget ([System.Uri]::UnescapeDataString($resolved))) { $cssProblems += "$name points to $target, which does not exist" }
  }
}
$knownScriptUrls = 'https://wa.me/', 'https://www.googletagmanager.com/gtm.js?id=', 'https://www.googletagmanager.com/gtag/js?id=', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client='
foreach ($file in ($files | Where-Object { $_.Extension -eq '.js' })) {
  $text = Read-Text $file.FullName
  $name = Get-WebPath $file
  foreach ($risky in '\beval\s*\(', '\bnew\s+Function\b', 'document\.write', '\.innerHTML\b', '\.outerHTML\b', 'insertAdjacentHTML', 'set(Timeout|Interval)\s*\(\s*["'']', '\.srcdoc\b', 'javascript:') {
    if ($text -match $risky) { $jsProblems += "$name uses $($Matches[0]) (text could be run as code)" }
  }
  foreach ($hit in [regex]::Matches($text, 'https?://[^\s"''<>\\)]+')) {
    $url = $hit.Value
    if (-not ($knownScriptUrls | Where-Object { $url.StartsWith($_) }) -and -not ($live -and $url.StartsWith($siteUrl))) { $jsProblems += "$name mentions $url" }
  }
}
Add-ListCheck 'style files load nothing from outside, and every file they name exists' $cssProblems
Add-ListCheck 'script files never turn text into code, and name no address except WhatsApp and the three Google scripts' $jsProblems

# ---------------------------------------------------------------- 8. the security headers file

$headerText = Read-Text (Join-Path $Root '_headers')
$policy = [regex]::Match($headerText, '(?m)^\s+Content-Security-Policy:\s*(.+)$').Groups[1].Value.Trim()
$directives = [ordered]@{}
foreach ($part in ($policy -split ';')) {
  $words = @($part.Trim() -split '\s+' | Where-Object { $_ })
  if ($words.Count) { $directives[$words[0]] = @($words | Select-Object -Skip 1) }
}
function Get-Sources([string]$key) { if ($directives.Contains($key)) { return ($directives[$key] -join ' ') }; return '(missing)' }

Add-Check 'security policy: by default everything must come from the site itself' ((Get-Sources 'default-src') -eq "'self'") (Get-Sources 'default-src')
Add-Check 'security policy: code written into a page can never run (no unsafe-inline for scripts)' ($directives.Contains('script-src') -and $directives['script-src'] -notcontains "'unsafe-inline'" -and $directives['script-src'] -contains "'self'") (Get-Sources 'script-src')
$evals = @($directives.Keys | Where-Object { $directives[$_] -contains "'unsafe-eval'" -or $directives[$_] -contains "'wasm-unsafe-eval'" })
Add-Check 'security policy: text can never be turned into code (no unsafe-eval)' ($evals.Count -eq 0) ($evals -join ', ')
$inlineAllowed = @($directives.Keys | Where-Object { $directives[$_] -contains "'unsafe-inline'" }) -join ','
Add-Check $(if ($adsOn) { 'security policy: inline styling is allowed only because AdSense needs it, and for styles only' } else { 'security policy: no unsafe-inline anywhere' }) ($inlineAllowed -eq $(if ($adsOn) { 'style-src' } else { '' })) $inlineAllowed
$loose = @()
foreach ($key in $directives.Keys) {
  foreach ($source in $directives[$key]) {
    if ($source -in '*', 'https:', 'http:', 'https://*', 'http://*', 'blob:', 'filesystem:', 'ws:', 'wss:') { $loose += "$key $source" }
    elseif ($source -eq 'data:') { if ($key -ne 'img-src' -or -not $adsOn) { $loose += "$key $source" } }
    elseif ($source -notmatch "^'" -and $source -notmatch '^https://(\*\.)?[a-z0-9\-]+(\.[a-z0-9\-]+)+$') { $loose += "$key $source" }
  }
}
Add-ListCheck 'security policy: no catch-all sources; every outside address is a named https host' $loose
$hosts = @($directives.Values | ForEach-Object { $_ } | Where-Object { $_ -match '^https://' } | Select-Object -Unique)
$notGoogle = @($hosts | Where-Object { $_ -notmatch '(^https://|[./])(google\.com|google-analytics\.com|googletagmanager\.com|googlesyndication\.com|doubleclick\.net|googletagservices\.com|gstatic\.com|adtrafficquality\.google)$' })
Add-Check 'security policy: outside hosts are named only for the Google services that are switched on' ($notGoogle.Count -eq 0 -and ($hosts.Count -eq 0 -or $adsOn -or $analyticsOn)) ($(if ($notGoogle.Count) { $notGoogle } else { $hosts }) -join ', ')
Add-Check 'security policy: plugins are never allowed' ((Get-Sources 'object-src') -eq "'none'") (Get-Sources 'object-src')
Add-Check 'security policy: the base address of a page cannot be changed' ((Get-Sources 'base-uri') -eq "'self'") (Get-Sources 'base-uri')
Add-Check 'security policy: forms can only be sent to the site itself' ((Get-Sources 'form-action') -eq "'self'") (Get-Sources 'form-action')
Add-Check 'security policy: no other website may show this site inside a frame' ((Get-Sources 'frame-ancestors') -eq "'none'") (Get-Sources 'frame-ancestors')
Add-Check 'security policy: frames are off unless advertising is on' ($adsOn -or (Get-Sources 'frame-src') -eq "'none'") (Get-Sources 'frame-src')
Add-Check 'security policy: any http request is upgraded to https' ($directives.Contains('upgrade-insecure-requests')) ''
function Get-Header([string]$name) { return [regex]::Match($headerText, "(?m)^\s+$([regex]::Escape($name)):\s*(.+)$").Groups[1].Value.Trim() }
Add-Check 'headers: browsers are told to use https for a year, with no "preload" and no subdomains until those are confirmed' ((Get-Header 'Strict-Transport-Security') -eq 'max-age=31536000') (Get-Header 'Strict-Transport-Security')
Add-Check 'headers: files are never guessed to be another type (nosniff)' ((Get-Header 'X-Content-Type-Options') -eq 'nosniff') ''
Add-Check 'headers: framing is refused for older browsers too (X-Frame-Options: DENY)' ((Get-Header 'X-Frame-Options') -eq 'DENY') ''
Add-Check 'headers: other websites are told only the site name a visitor came from, never the page' ((Get-Header 'Referrer-Policy') -eq 'strict-origin-when-cross-origin') ''
$permissions = Get-Header 'Permissions-Policy'
$stillOn = @('camera=()', 'microphone=()', 'geolocation=()', 'payment=()' | Where-Object { $permissions -notmatch [regex]::Escape($_) })
Add-Check 'headers: camera, microphone, location and payment are switched off' ($stillOn.Count -eq 0) $permissions
Add-Check 'headers: the rules apply to every address, and styles, scripts, fonts and pictures may be kept by browsers' ($headerText -match '(?m)^/\*\s*$' -and $headerText -match '(?m)^/css/\*\s*$' -and $headerText -match '(?m)^/js/\*\s*$' -and $headerText -match '(?m)^/fonts/\*\s*$' -and $headerText -match '(?m)^/images/\*\s*$') ''
Add-Note 'Security policy sent with every page' $policy

# ---------------------------------------------------------------- 9. wording, and the build fingerprint

$beauty = @($pages.Values | Where-Object { $_.Text -match '(?i)\b(beauty|cosmetics?|make-?up|skin ?care|perfumes?|lipsticks?)\b' } | ForEach-Object { "$($_.Path): '$($Matches[0])'" })
Add-ListCheck 'the store is bedding only: no beauty or cosmetics wording on any page' $beauty
$claims = '(?i)(\d+\s*%\s*cotton|pure cotton|egyptian cotton|thread[- ]count|\bGSM\b|oeko|\bGOTS\b|certified|certificate|award|best[- ]sell|best in (pakistan|punjab|town|the (city|country|market|world))|number one|#1|guarantee|warranty|money[- ]back|free delivery|free shipping|cash on delivery|same[- ]day|next[- ]day|\d+\s*(day|hour)s? delivery|refund|\d[\d,]*\+? (happy )?customers|since \d{4}|years of experience|fade[- ]proof|colou?r[- ]fast|shrink|hypoallergenic|anti[- ]?bacterial)'
foreach ($page in $pages.Values) {
  foreach ($hit in [regex]::Matches($page.Text, $claims)) {
    $from = [Math]::Max(0, $hit.Index - 70); $length = [Math]::Min($page.Text.Length - $from, $hit.Length + 140)
    Add-Note 'Wording to read through (a script cannot judge these; each should be something the shop has confirmed)' "$($page.Path): ...$($page.Text.Substring($from, $length))..."
  }
}

$manifestFile = Join-Path (Split-Path -Parent $Root) 'build-manifest.json'
if (Test-Path $manifestFile) {
  $manifest = $json.DeserializeObject((Read-Text $manifestFile))
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $changed = @()
  $listed = $manifest['files']
  foreach ($file in $files) {
    $name = (Get-WebPath $file).TrimStart('/')
    if (-not $listed.ContainsKey($name)) { $changed += "$name was not written by the build"; continue }
    $stream = [System.IO.File]::OpenRead($file.FullName)
    try { $hash = ([System.BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() } finally { $stream.Dispose() }
    if ($hash -ne $listed[$name]) { $changed += "$name was changed after the build" }
  }
  foreach ($name in $listed.Keys) { if (-not (Test-Path -LiteralPath (Join-Path $Root ($name -replace '/', '\')))) { $changed += "$name is missing" } }
  $sha.Dispose()
  Add-ListCheck 'the folder is exactly what the build wrote (nothing added, removed or edited by hand since)' $changed
  Add-Note 'Build' "built $($manifest['builtAt']); $($files.Count) files; $($pages.Count) pages"
}
else { Add-Note 'Build' 'no build-manifest.json beside the folder, so the files could not be compared with what the build wrote' }

# ---------------------------------------------------------------- 10. sizes

function Get-Kb($bytes) { return [Math]::Round($bytes / 1024, 1) }
function Get-GzipSize([string]$path) {
  $bytes = [System.IO.File]::ReadAllBytes($path)
  $packed = New-Object System.IO.MemoryStream
  $gzip = New-Object System.IO.Compression.GZipStream($packed, [System.IO.Compression.CompressionMode]::Compress, $true)
  $gzip.Write($bytes, 0, $bytes.Length); $gzip.Close()
  $size = $packed.Length; $packed.Dispose()
  return $size
}
foreach ($name in 'css\site.css', 'js\data.js', 'js\privacy.js', 'js\site.js', 'index.html', 'shop\index.html', 'contact\index.html') {
  $path = Join-Path $Root $name
  if (Test-Path $path) { Add-Note 'File sizes' ("{0,-22} {1,7} KB, {2,6} KB when sent compressed" -f $name.Replace('\', '/'), (Get-Kb (Get-Item $path).Length), (Get-Kb (Get-GzipSize $path))) }
}
$fonts = @($files | Where-Object { $_.Extension -eq '.woff2' })
Add-Note 'File sizes' ("{0,-22} {1,7} KB in {2} files" -f 'fonts', (Get-Kb ($fonts | Measure-Object Length -Sum).Sum), $fonts.Count)
$pictures = @($files | Where-Object { $_.Extension -in '.jpg', '.webp', '.png' })
Add-Note 'File sizes' ("{0,-22} {1,7} KB in {2} files; the largest is {3} at {4} KB" -f 'pictures', (Get-Kb ($pictures | Measure-Object Length -Sum).Sum), $pictures.Count, ($pictures | Sort-Object Length -Descending)[0].Name, (Get-Kb ($pictures | Sort-Object Length -Descending)[0].Length))
Add-Note 'Settings this folder was built with' ("web address: " + $(if ($live) { $siteUrl } else { 'not set yet (preview build)' }))
Add-Note 'Settings this folder was built with' ("Google Analytics: " + $(if ($gtm) { "through Tag Manager $gtm, only after a visitor agrees" } elseif ($ga4) { "$ga4, only after a visitor agrees" } else { 'off' }))
Add-Note 'Settings this folder was built with' ("Advertising: " + $(if ($adsOn) { "on ($adsClient), only after a visitor agrees" } elseif ($account) { "account $account connected, ads not shown" } else { 'off' }))

# ---------------------------------------------------------------- result

$failed = @($rows | Where-Object { -not $_.Ok })
if ($Plain) {
  foreach ($row in $rows) { Write-Output ("{0}`t{1}`t{2}" -f $(if ($row.Ok) { 'PASS' } else { 'FAIL' }), $row.Name, $row.Detail) }
  foreach ($note in $notes) { Write-Output ("NOTE`t{0}`t{1}" -f $note.Heading, $note.Text) }
}
else {
  Write-Host ''
  Write-Host "Checked $($pages.Count) pages and $($files.Count) files in $Root" -ForegroundColor Cyan
  Write-Host ''
  foreach ($row in $rows) {
    if ($row.Ok) { Write-Host "  ok    $($row.Name)" }
    else {
      Write-Host "  FAIL  $($row.Name)" -ForegroundColor Yellow
      if ($row.Detail) { Write-Host "        $($row.Detail)" -ForegroundColor Yellow }
    }
  }
  foreach ($group in ($notes | Group-Object Heading)) {
    Write-Host ''
    Write-Host $group.Name -ForegroundColor Cyan
    foreach ($note in $group.Group) { Write-Host "  $($note.Text)" }
  }
  Write-Host ''
  Write-Host ("{0} of {1} checks passed, {2} failed." -f ($rows.Count - $failed.Count), $rows.Count, $failed.Count) -ForegroundColor $(if ($failed.Count) { 'Yellow' } else { 'Green' })
  Write-Host ''
}
if ($failed.Count) { exit 1 } else { exit 0 }
