<#
  Builds the website.

  Reads:   site.config.json        (web address, Google IDs, switches)
           src\data\shop.json      (products, sizes, prices, WhatsApp messages)
           src\pages, src\blog     (the text of each page and article)
           src\partials, src\layout.html, src\static
  Writes:  public\                 (the finished site: upload this folder)
           build-manifest.json     (a fingerprint of every file, used by tools\verify-live.ps1)

  Run it with build.bat. It never changes anything outside "public" and the manifest.

  The three settings below are only used by the automated checks.
#>
param(
  [string]$SiteUrl,
  [string]$Out = '',
  [string]$ConfigFile = '',
  [string]$DataFile = '',
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$project = Split-Path -Parent $PSScriptRoot
$src = Join-Path $project 'src'
$static = Join-Path $src 'static'
$imagesDir = Join-Path $static 'images'
if (-not $Out) { $Out = Join-Path $project 'public' }
$Out = [System.IO.Path]::GetFullPath($Out)
$manifestPath = Join-Path (Split-Path -Parent $Out) 'build-manifest.json'
$utf8 = New-Object System.Text.UTF8Encoding $false
$invariant = [System.Globalization.CultureInfo]::InvariantCulture
$warnings = New-Object System.Collections.ArrayList

$NO_PRICE = 'Price on WhatsApp'
$NO_SIZE = 'Choose a size to see what is in the pack.'

# ---------------------------------------------------------------- helpers

function Stop-Build([string]$message) {
  Write-Host ''
  Write-Host "BUILD STOPPED: $message" -ForegroundColor Red
  exit 1
}

function Add-Warning([string]$message) { [void]$warnings.Add($message) }

function Read-Text([string]$path) {
  return ([System.IO.File]::ReadAllText($path, $utf8) -replace "`r`n", "`n")
}

function Write-Text([string]$path, [string]$text) {
  $folder = Split-Path -Parent $path
  if (-not (Test-Path $folder)) { New-Item -ItemType Directory -Force $folder | Out-Null }
  [System.IO.File]::WriteAllText($path, $text, $utf8)
}

function ConvertTo-HtmlText($value) {
  return ([string]$value).Replace('&', '&amp;').Replace('<', '&lt;').Replace('>', '&gt;').Replace('"', '&quot;').Replace("'", '&#39;')
}

function Get-ShortHash([string]$path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $bytes = $sha.ComputeHash([System.IO.File]::ReadAllBytes($path)) } finally { $sha.Dispose() }
  return (-join ($bytes[0..4] | ForEach-Object { $_.ToString('x2') }))
}

function Get-FullHash([string]$path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { $bytes = $sha.ComputeHash([System.IO.File]::ReadAllBytes($path)) } finally { $sha.Dispose() }
  return (-join ($bytes | ForEach-Object { $_.ToString('x2') }))
}

function Format-Rupees($amount) {
  return 'Rs. ' + ([double]$amount).ToString('N0', $invariant)
}

function Test-Price($value) {
  return ($value -is [int] -or $value -is [long] -or $value -is [double] -or $value -is [decimal]) -and $value -gt 0
}

function Format-LongDate([string]$iso) {
  if (-not $iso) { return '' }
  $date = [datetime]::ParseExact($iso, 'yyyy-MM-dd', $invariant)
  return $date.ToString('d MMMM yyyy', $invariant)
}

# Reads the note at the top of a page:   <!--  key: value  ...  -->
function Split-Page([string]$text, [string]$where) {
  $meta = @{}
  $body = $text
  $match = [regex]::Match($text, '(?s)\A\s*<!--(.*?)-->\s*\n?')
  if ($match.Success) {
    foreach ($line in ($match.Groups[1].Value -split "`n")) {
      if ($line -match '^\s*([a-z_]+)\s*:\s*(.*?)\s*$') { $meta[$Matches[1]] = $Matches[2] }
    }
    $body = $text.Substring($match.Length)
  }
  return @{ Meta = $meta; Body = $body.TrimEnd() }
}

$partials = @{}
function Get-Partial([string]$name) {
  if (-not $partials.ContainsKey($name)) {
    $file = Join-Path $src "partials\$name.html"
    if (-not (Test-Path $file)) { Stop-Build "A page asks for the partial '$name', but src\partials\$name.html does not exist." }
    $partials[$name] = (Read-Text $file).TrimEnd()
  }
  return $partials[$name]
}

# Fills a template.  {{> name}} includes a partial,  {{#if key}}..{{else}}..{{/if}} keeps one branch,
# {{key}} writes a value as text,  {{{key}}} writes ready-made HTML.
function Expand-Template([string]$text, [hashtable]$vars, [string]$where) {
  for ($guard = 0; $guard -lt 60; $guard++) {
    $include = [regex]::Match($text, '\{\{>\s*([\w\-]+)\s*\}\}')
    if (-not $include.Success) { break }
    $text = $text.Substring(0, $include.Index) + (Get-Partial $include.Groups[1].Value) + $text.Substring($include.Index + $include.Length)
  }

  while ($true) {
    $block = [regex]::Match($text, '(?s)\{\{#if\s+([\w\-]+)\s*\}\}(.*?)\{\{/if\}\}')
    if (-not $block.Success) { break }
    $key = $block.Groups[1].Value
    if (-not $vars.ContainsKey($key)) { Stop-Build "$where uses {{#if $key}}, but there is no value called '$key'." }
    $branches = $block.Groups[2].Value -split '\{\{else\}\}', 2
    $chosen = if ($vars[$key]) { $branches[0] } elseif ($branches.Count -gt 1) { $branches[1] } else { '' }
    $text = $text.Substring(0, $block.Index) + $chosen + $text.Substring($block.Index + $block.Length)
  }

  $seen = @{}
  foreach ($raw in [regex]::Matches($text, '\{\{\{\s*([\w\-]+)\s*\}\}\}')) {
    if ($seen.ContainsKey($raw.Value)) { continue }
    $seen[$raw.Value] = $true
    $key = $raw.Groups[1].Value
    if (-not $vars.ContainsKey($key)) { Stop-Build "$where uses {{{$key}}}, but there is no value called '$key'." }
    $text = $text.Replace($raw.Value, [string]$vars[$key])
  }
  $seen = @{}
  foreach ($plain in [regex]::Matches($text, '\{\{\s*([\w\-]+)\s*\}\}')) {
    if ($seen.ContainsKey($plain.Value)) { continue }
    $seen[$plain.Value] = $true
    $key = $plain.Groups[1].Value
    if (-not $vars.ContainsKey($key)) { Stop-Build "$where uses {{$key}}, but there is no value called '$key'." }
    $text = $text.Replace($plain.Value, (ConvertTo-HtmlText $vars[$key]))
  }
  return $text
}

# ---------------------------------------------------------------- settings

$configPath = if ($ConfigFile) { $ConfigFile } else { Join-Path $project 'site.config.json' }
try { $config = (Read-Text $configPath) | ConvertFrom-Json }
catch { Stop-Build "site.config.json could not be read. Check for a missing comma or quote. ($($_.Exception.Message))" }

# Optional overrides: a .env file beside site.config.json, or environment variables (see .env.example).
$overrides = @{}
$envFile = Join-Path $project '.env'
if (-not $ConfigFile -and (Test-Path $envFile)) {
  foreach ($line in [System.IO.File]::ReadAllLines($envFile)) {
    if ($line -match '^\s*(MZ_[A-Z0-9_]+)\s*=\s*(.*?)\s*$') { $overrides[$Matches[1]] = $Matches[2].Trim('"').Trim("'") }
  }
}
foreach ($name in 'MZ_SITE_URL', 'MZ_GA4_ID', 'MZ_GTM_ID', 'MZ_ADSENSE_PUBLISHER_ID', 'MZ_ADSENSE_SHOW_ADS') {
  $value = [System.Environment]::GetEnvironmentVariable($name)
  if ($value -and -not $ConfigFile) { $overrides[$name] = $value }
}

function Get-Setting($fromFile, [string]$overrideName) {
  if ($overrides.ContainsKey($overrideName)) { return [string]$overrides[$overrideName] }
  return [string]$fromFile
}

$siteUrl = if ($PSBoundParameters.ContainsKey('SiteUrl')) { $SiteUrl } else { Get-Setting $config.siteUrl 'MZ_SITE_URL' }
$siteUrl = $siteUrl.Trim().TrimEnd('/').ToLowerInvariant()
if ($siteUrl -and $siteUrl -notmatch '^https://[a-z0-9]([a-z0-9\-\.]*[a-z0-9])?$') {
  Stop-Build "The web address in site.config.json must look like https://www.example.com (https, no page name, no slash at the end). It is: $siteUrl"
}
$live = [bool]$siteUrl

$ga4 = (Get-Setting $config.analytics.ga4MeasurementId 'MZ_GA4_ID').Trim()
if ($ga4 -and $ga4 -cnotmatch '^G-[A-Z0-9]{4,}$') { Stop-Build "The Google Analytics ID should look like G-AB12CD34EF. It is: $ga4" }
$gtm = (Get-Setting $config.analytics.gtmContainerId 'MZ_GTM_ID').Trim()
if ($gtm -and $gtm -cnotmatch '^GTM-[A-Z0-9]{4,}$') { Stop-Build "The Google Tag Manager ID should look like GTM-AB12CD3. It is: $gtm" }
if ($ga4 -and $gtm) { Add-Warning 'Both a Google Analytics ID and a Tag Manager ID are set. Tag Manager is used; set up Analytics inside Tag Manager.' }

$adsClient = (Get-Setting $config.adsense.publisherId 'MZ_ADSENSE_PUBLISHER_ID').Trim()
if ($adsClient -eq 'ca-pub-XXXXXXXXXXXXXXXX') { $adsClient = '' }
if ($adsClient -and $adsClient -notmatch '^ca-pub-\d{16}$') { Stop-Build "The AdSense publisher ID should be ca-pub- followed by 16 digits. It is: $adsClient" }
$showAdsSetting = Get-Setting $config.adsense.showAds 'MZ_ADSENSE_SHOW_ADS'
$showAds = $showAdsSetting -match '^(true|1|yes)$'
$adSlots = [ordered]@{}
foreach ($slot in $config.adsense.slots.PSObject.Properties) {
  $id = ([string]$slot.Value).Trim()
  if (-not $id) { continue }
  if ($id -notmatch '^\d{6,}$') { Stop-Build "The ad slot '$($slot.Name)' should be the number AdSense gives the ad unit. It is: $id" }
  $adSlots[$slot.Name] = $id
}
$adsOn = $showAds -and $adsClient -and $adSlots.Count -gt 0
if ($showAds -and -not $adsOn) { Add-Warning 'Ads are switched on, but the publisher ID or the ad slot numbers are missing, so no ads will show.' }

$business = $config.business
$whatsapp = ([string]$business.whatsapp).Trim()
if ($whatsapp -notmatch '^\d{10,15}$') { Stop-Build "The WhatsApp number must be digits only, with the country code and no + or spaces. It is: $whatsapp" }
$mapsUrl = ([string]$business.mapsUrl).Trim()
if ($mapsUrl -and $mapsUrl -notmatch '^https://(www\.google\.com/maps|maps\.app\.goo\.gl|goo\.gl/maps|maps\.google\.com)') {
  Stop-Build "The map link must be a Google Maps link starting with https://. It is: $mapsUrl"
}
$consentDays = [int]$config.consent.askAgainAfterDays
if ($consentDays -lt 1 -or $consentDays -gt 395) { $consentDays = 180 }

$hostingCompany = ([string]$config.legal.hostingCompany).Trim()
$policiesUpdated = ([string]$config.legal.policiesLastUpdated).Trim()
if ($policiesUpdated -notmatch '^\d{4}-\d{2}-\d{2}$') { Stop-Build "In site.config.json, policiesLastUpdated must be a date like 2026-12-26. It is: $policiesUpdated" }

$googleCheck = ([string]$config.verification.googleSearchConsole).Trim()
$bingCheck = ([string]$config.verification.bingWebmaster).Trim()
foreach ($token in $googleCheck, $bingCheck) {
  if ($token -and $token -notmatch '^[A-Za-z0-9_\-]{10,120}$') { Stop-Build "A verification code should be only the code itself (letters, digits, - and _), not the whole tag. It is: $token" }
}

# ---------------------------------------------------------------- shop data

$dataFile = if ($DataFile) { $DataFile } else { Join-Path $src 'data\shop.json' }
try { $data = (Read-Text $dataFile) | ConvertFrom-Json }
catch { Stop-Build "src\data\shop.json could not be read. Check for a missing comma or quote. ($($_.Exception.Message))" }

$sizes = @($data.sizes)
$products = @($data.products)
$seenIds = @{}
foreach ($product in $products) {
  foreach ($field in 'id', 'number', 'slug', 'name', 'title', 'metaDescription') {
    if (-not $product.$field) { Stop-Build "A product in shop.json is missing '$field'." }
  }
  if ($product.slug -cnotmatch '^[a-z0-9]+(-[a-z0-9]+)*$') { Stop-Build "The slug '$($product.slug)' may only use small letters, digits and single dashes." }
  foreach ($key in $product.id, $product.slug) {
    if ($seenIds.ContainsKey($key)) { Stop-Build "Two products share the id or slug '$key'. Each must be different." }
    $seenIds[$key] = $true
  }
  foreach ($size in $sizes) {
    $price = $product.prices.($size.id)
    if ($null -ne $price -and -not (Test-Price $price)) { Stop-Build "The $($size.name) price of design $($product.number) must be a plain number or null. It is: $price" }
  }
}

function New-WaLink([string]$message) {
  return 'https://wa.me/' + $whatsapp + '?text=' + [System.Uri]::EscapeDataString($message)
}

function Get-PriceLabel($product) {
  $set = @($sizes | ForEach-Object { $product.prices.($_.id) } | Where-Object { Test-Price $_ })
  if ($set.Count -eq 0) { return $NO_PRICE }
  $low = ($set | Measure-Object -Minimum).Minimum
  $high = ($set | Measure-Object -Maximum).Maximum
  $prefix = if ($set.Count -eq $sizes.Count -and $low -eq $high) { '' } else { 'From ' }
  return $prefix + (Format-Rupees $low)
}

function Get-OrderMessage($product) {
  $lines = @($data.messages.orderIntro, '', "Design: $($product.number) ($($product.name))", 'Size: not sure yet')
  if ($live) { $lines += @('', "$siteUrl/shop/$($product.slug)/") }
  return ($lines -join "`n")
}

# ---------------------------------------------------------------- images

$imageIndex = @{}
foreach ($file in Get-ChildItem $imagesDir -File) {
  if ($file.Name -match '^(.+)-(\d+)\.(jpg|webp)$') {
    $base = $Matches[1]; $width = [int]$Matches[2]; $kind = $Matches[3]
    if (-not $imageIndex.ContainsKey($base)) { $imageIndex[$base] = @{ jpg = @(); webp = @() } }
    $imageIndex[$base][$kind] += $width
  }
}

$imageSets = @{}
function Get-ImageSet([string]$base) {
  if ($imageSets.ContainsKey($base)) { return $imageSets[$base] }
  if (-not $imageIndex.ContainsKey($base) -or $imageIndex[$base].jpg.Count -eq 0) {
    Stop-Build "The photo '$base' has no web copies in src\static\images. Put the original in src\photos and run images.bat."
  }
  $widths = @($imageIndex[$base].jpg | Sort-Object)
  $largest = $widths[-1]
  $image = [System.Drawing.Image]::FromFile((Join-Path $imagesDir "$base-$largest.jpg"))
  $height = $image.Height
  $image.Dispose()
  $hasWebp = (@($widths | Where-Object { $imageIndex[$base].webp -notcontains $_ }).Count -eq 0)
  $imageSets[$base] = @{ Widths = $widths; Width = $largest; Height = $height; Webp = $hasWebp }
  return $imageSets[$base]
}

# One <picture>: WebP for browsers that read it, JPEG for the rest, the right width for the screen.
function New-Picture([string]$base, [string]$alt, [string]$sizes, [string]$root, [hashtable]$options = @{}) {
  $set = Get-ImageSet $base
  $many = $set.Widths.Count -gt 1
  $sizesAttr = if ($many) { ' sizes="' + $sizes + '"' } else { '' }

  $list = { param($kind) (($set.Widths | ForEach-Object { '{0}images/{1}-{2}.{3}{4}' -f $root, $base, $_, $kind, $(if ($many) { " ${_}w" } else { '' }) }) -join ', ') }

  $img = '<img src="{0}images/{1}-{2}.jpg"' -f $root, $base, $set.Width
  if ($many) { $img += ' srcset="' + (& $list 'jpg') + '"' + $sizesAttr }
  $img += ' alt="' + (ConvertTo-HtmlText $alt) + '" width="' + $set.Width + '" height="' + $set.Height + '"'
  if ($options.Class) { $img += ' class="' + $options.Class + '"' }
  # Eager: the main picture of a page, fetched first. Soon: near the top, so not held back. Others wait until they are scrolled near.
  if ($options.Eager) { $img += ' fetchpriority="high"' } elseif (-not $options.Soon) { $img += ' loading="lazy"' }
  $img += '>'

  $attrs = ''
  if ($options.ContainsKey('Slide')) { $attrs += ' data-slide="' + $options.Slide + '"' }
  if ($options.Hidden) { $attrs += ' hidden' }
  $source = if ($set.Webp) { '<source type="image/webp" srcset="' + (& $list 'webp') + '"' + $sizesAttr + '>' } else { '' }
  return "<picture$attrs>$source$img</picture>"
}

# The home page photograph: a 4:3 cut for phones and tablets, a wider cut beside the text on large screens.
function New-HeroPicture([string]$alt, [string]$root) {
  $mobile = Get-ImageSet 'hero-m'
  $desktop = Get-ImageSet 'hero-d'
  $set = { param($base, $widths, $kind) (($widths | ForEach-Object { '{0}images/{1}-{2}.{3} {2}w' -f $root, $base, $_, $kind }) -join ', ') }
  $html = '<picture>'
  if ($desktop.Webp) { $html += '<source media="(min-width: 960px)" type="image/webp" srcset="{0}images/hero-d-{1}.webp" width="{1}" height="{2}">' -f $root, $desktop.Width, $desktop.Height }
  $html += '<source media="(min-width: 960px)" srcset="{0}images/hero-d-{1}.jpg" width="{1}" height="{2}">' -f $root, $desktop.Width, $desktop.Height
  if ($mobile.Webp) { $html += '<source type="image/webp" srcset="' + (& $set 'hero-m' $mobile.Widths 'webp') + '" sizes="100vw">' }
  $html += '<img src="{0}images/hero-m-{1}.jpg" srcset="{2}" sizes="100vw" alt="{3}" width="{1}" height="{4}" fetchpriority="high">' -f $root, $mobile.Width, (& $set 'hero-m' $mobile.Widths 'jpg'), (ConvertTo-HtmlText $alt), $mobile.Height
  return $html + '</picture>'
}

# In an article or page,  {{picture file-name | what the picture shows}}  becomes a full <picture>.
function Expand-Pictures([string]$text, [string]$root, [string]$where) {
  while ($true) {
    $match = [regex]::Match($text, '\{\{picture\s+([\w\-]+)\s*\|\s*([^{}]*?)\s*\}\}')
    if (-not $match.Success) { break }
    if (-not $match.Groups[2].Value) { Stop-Build "${where}: the picture '$($match.Groups[1].Value)' needs a description after the | sign." }
    $picture = New-Picture $match.Groups[1].Value $match.Groups[2].Value '(min-width: 860px) 760px, 92vw' $root
    $text = $text.Substring(0, $match.Index) + $picture + $text.Substring($match.Index + $match.Length)
  }
  return $text
}

# ---------------------------------------------------------------- pieces of pages

$CARD_SIZES = @{
  featured = '(min-width: 1000px) 290px, 46vw'
  others   = '(min-width: 1000px) 390px, 46vw'
  shop     = '(min-width: 1100px) 290px, (min-width: 640px) 46vw, 92vw'
}
$ICON_WA = '<svg class="icon" aria-hidden="true"><use href="#i-wa"/></svg>'
$ICON_ARROW = '<svg class="icon" aria-hidden="true"><use href="#i-arrow"/></svg>'
# Keep this file in plain English letters and symbols only. Windows PowerShell misreads
# other characters in a script file, so the two used here are written by their numbers.
$DOT = [string][char]0x00B7      # the raised dot between size names
$TIMES = [string][char]0x00D7    # the multiplication sign in "150 x 240 cm"
$sizeNames = ($sizes | ForEach-Object { $_.name }) -join " $DOT "

function Format-Times([string]$text) { return $text.Replace(' x ', " $TIMES ") }

function New-Chips($product) {
  return (($sizes | ForEach-Object {
        '                <label class="chip"><input type="radio" name="size-{0}" value="{1}"><span>{2}</span></label>' -f (ConvertTo-HtmlText $product.id), $_.id, (ConvertTo-HtmlText $_.name)
      }) -join "`n")
}

# $loading says how soon the photo is fetched: @{ Eager = $true } for the first card of a page that
# opens with cards, @{ Soon = $true } for a card beside it, nothing for cards further down.
function New-Card($product, [string]$kind, [string]$root, [hashtable]$loading = @{}) {
  $url = "${root}shop/$($product.slug)/"
  $name = ConvertTo-HtmlText $product.name
  $label = ConvertTo-HtmlText "Design $($product.number), $($product.name)"
  $picture = New-Picture $product.images[0].file $product.images[0].alt $CARD_SIZES[$kind] $root $loading
  $html = @"
          <li class="product" data-product="$(ConvertTo-HtmlText $product.id)">
            <a class="product__media" href="$url" tabindex="-1">$picture</a>
            <div class="product__body">
              <p class="product__number">Design $(ConvertTo-HtmlText $product.number)</p>
              <h3 class="product__name"><a href="$url">$name</a></h3>

"@
  if ($kind -eq 'shop') {
    $html += @"
              <p class="product__price" data-price>$(ConvertTo-HtmlText (Get-PriceLabel $product))</p>
              <fieldset class="product__pick">
                <legend>Choose your size</legend>
                <div class="chips">
$(New-Chips $product)
                </div>
              </fieldset>
              <p class="product__pack" data-pack aria-live="polite">$NO_SIZE</p>
              <div class="product__actions">
                <a class="btn btn--block" data-order data-wa="shop-card" target="_blank" rel="noopener" href="$(ConvertTo-HtmlText (New-WaLink (Get-OrderMessage $product)))">$ICON_WA Order on WhatsApp</a>
                <a class="link" href="$url" aria-label="View $label">View Design $ICON_ARROW</a>
              </div>

"@
  }
  else {
    $html += @"
              <p class="product__meta">$(ConvertTo-HtmlText $sizeNames)</p>
              <p class="product__price">$(ConvertTo-HtmlText (Get-PriceLabel $product))</p>
              <div class="product__actions">
                <a class="btn btn--line btn--sm btn--block" href="$url" aria-label="View $label">View Design</a>
              </div>

"@
  }
  return $html + "            </div>`n          </li>"
}

# The four sheets drawn to scale: every drawing shares one scale, so wider sheets look wider.
function New-SizeGrid {
  $widest = ($sizes | Measure-Object -Property width -Maximum).Maximum
  return (($sizes | ForEach-Object {
        $x = ($widest - $_.width) / 2
        @"
          <li class="size">
            <span class="size__draw" aria-hidden="true">
              <svg viewBox="-2 -2 $($widest + 4) 244" focusable="false"><rect class="size__sheet" x="$x" y="0" width="$($_.width)" height="240"/><rect class="size__hem" x="$($x + 7)" y="7" width="$($_.width - 14)" height="226"/></svg>
            </span>
            <span class="size__name">$(ConvertTo-HtmlText $_.name)</span>
            <span class="size__dims">$(ConvertTo-HtmlText (Format-Times $_.sheet))</span>
            <span class="size__pack">$(ConvertTo-HtmlText $_.pack)</span>
          </li>
"@
      }) -join "`n").TrimEnd()
}

function New-SizeTable {
  $rows = ($sizes | ForEach-Object {
      '                  <tr><th scope="row">{0}</th><td>{1}</td><td>{2}</td></tr>' -f (ConvertTo-HtmlText $_.name), (ConvertTo-HtmlText (Format-Times $_.sheet)), (ConvertTo-HtmlText $_.pack)
    }) -join "`n"
  return @"
              <div class="table-scroll" tabindex="0" role="region" aria-label="Sizes and what is in the pack">
                <table class="table">
                  <thead><tr><th scope="col">Size</th><th scope="col">Flat sheet</th><th scope="col">In the pack</th></tr></thead>
                  <tbody>
$rows
                  </tbody>
                </table>
              </div>
"@
}

function New-CoverGrid([string]$root) {
  return ((@($data.mattressCovers) | ForEach-Object {
        $short = $_.name -replace '^Printed Mattress Cover - ', ''
        $line = if (Test-Price $_.price) { Format-Rupees $_.price } else { 'Ask size and price' }
        $href = ConvertTo-HtmlText (New-WaLink ($data.messages.askIntro + ' ' + $_.name))
        @"
          <li>
            <a class="cover" href="$href" target="_blank" rel="noopener" data-wa="mattress-cover" aria-label="$(ConvertTo-HtmlText ($_.name + ': ask on WhatsApp'))">
              $(New-Picture $_.image $_.alt '160px' $root)
              <span class="cover__name">$(ConvertTo-HtmlText $short)</span>
              <span class="cover__ask">$(ConvertTo-HtmlText $line)</span>
            </a>
          </li>
"@
      }) -join "`n").TrimEnd()
}

function ConvertTo-JsonLd($node) {
  return '  <script type="application/ld+json">' + (ConvertTo-Json $node -Depth 12 -Compress) + "</script>`n"
}

function Get-Breadcrumbs($trail) {
  $position = 0
  $items = @($trail | ForEach-Object {
      $position++
      [ordered]@{ '@type' = 'ListItem'; position = $position; name = $_.Name; item = $siteUrl + $_.Path }
    })
  return [ordered]@{ '@context' = 'https://schema.org'; '@type' = 'BreadcrumbList'; itemListElement = $items }
}

function Get-BusinessNode {
  $node = [ordered]@{
    '@type'   = 'OnlineStore'
    '@id'     = "$siteUrl/#business"
    name      = $config.siteName
    url       = "$siteUrl/"
    slogan    = $config.slogan
    description = "A bedsheet shop based in $($business.locality), serving customers all over $($business.country). Printed bedsheet sets in Single, Double, King and Super King. Orders are taken on WhatsApp."
    image     = "$siteUrl/images/og-home.jpg"
    logo      = "$siteUrl/images/logo-144.jpg"
    telephone = "+$whatsapp"
    address   = [ordered]@{
      '@type'         = 'PostalAddress'
      addressLocality = $business.locality
      addressRegion   = $business.region
      addressCountry  = $business.countryCode
    }
    areaServed = [ordered]@{ '@type' = 'Country'; name = $business.country }
    contactPoint = [ordered]@{ '@type' = 'ContactPoint'; telephone = "+$whatsapp"; contactType = 'customer service' }
  }
  # A street address is given only when the settings have one (the shop has no walk-in address at present).
  if (([string]$business.streetAddress).Trim()) { $node.address.streetAddress = ([string]$business.streetAddress).Trim() }
  if ($business.legalName) { $node.legalName = $business.legalName }
  if ($business.email) { $node.email = $business.email }
  if ($business.mapsIsExactShopPin -eq $true -and $mapsUrl) { $node.hasMap = $mapsUrl }
  return $node
}

# ---------------------------------------------------------------- output folder

# Only files this build wrote last time are removed. Anything else in "public" is left alone and reported.
if (Test-Path $Out) {
  if (Test-Path $manifestPath) {
    try {
      $previous = (Read-Text $manifestPath) | ConvertFrom-Json
      foreach ($entry in $previous.files.PSObject.Properties) {
        $target = Join-Path $Out ($entry.Name -replace '/', '\')
        if (Test-Path -LiteralPath $target -PathType Leaf) { Remove-Item -LiteralPath $target -Force -Confirm:$false }
      }
    } catch { }
  }
  Get-ChildItem $Out -Recurse -Directory | Sort-Object { $_.FullName.Length } -Descending | ForEach-Object {
    if (-not (Get-ChildItem -LiteralPath $_.FullName -Force)) { Remove-Item -LiteralPath $_.FullName -Force -Confirm:$false }
  }
}
New-Item -ItemType Directory -Force $Out | Out-Null

# Static files: styles, scripts, fonts, pictures.
foreach ($file in Get-ChildItem $static -Recurse -File) {
  $relative = $file.FullName.Substring($static.Length + 1)
  $target = Join-Path $Out $relative
  $folder = Split-Path -Parent $target
  if (-not (Test-Path $folder)) { New-Item -ItemType Directory -Force $folder | Out-Null }
  Copy-Item -LiteralPath $file.FullName -Destination $target -Force
}

# The facts the page scripts need: shop details, sizes, prices, and which optional services are on.
$runtime = [ordered]@{
  whatsapp        = $whatsapp
  whatsappDisplay = $business.whatsappDisplay
  siteUrl         = $siteUrl
  messages        = $data.messages
  sizes           = $sizes
  products        = @($products | ForEach-Object { [ordered]@{ id = $_.id; number = $_.number; name = $_.name; path = "shop/$($_.slug)/"; prices = $_.prices } })
  config          = [ordered]@{
    ga4         = $ga4
    gtm         = $gtm
    adsClient   = $(if ($adsOn) { $adsClient } else { '' })
    adSlots     = $(if ($adsOn) { $adSlots } else { [ordered]@{} })
    consentDays = $consentDays
  }
}
Write-Text (Join-Path $Out 'js\data.js') ('window.MZ = ' + (ConvertTo-Json $runtime -Depth 8 -Compress) + ";`n")

$versions = @{
  v_css     = Get-ShortHash (Join-Path $Out 'css\site.css')
  v_nojs    = Get-ShortHash (Join-Path $Out 'css\nojs.css')
  v_data    = Get-ShortHash (Join-Path $Out 'js\data.js')
  v_privacy = Get-ShortHash (Join-Path $Out 'js\privacy.js')
  v_site    = Get-ShortHash (Join-Path $Out 'js\site.js')
}

# ---------------------------------------------------------------- articles

$articles = @()
foreach ($file in Get-ChildItem (Join-Path $src 'blog') -Filter '*.html' | Where-Object { $_.Name -notmatch '^_' } | Sort-Object Name) {
  $page = Split-Page (Read-Text $file.FullName) $file.Name
  $meta = $page.Meta
  foreach ($field in 'title', 'description', 'published', 'image', 'image_alt', 'excerpt') {
    if (-not $meta[$field]) { Stop-Build "The article src\blog\$($file.Name) is missing '$field' in the note at the top." }
  }
  foreach ($field in 'published', 'updated') {
    if ($meta[$field] -and $meta[$field] -notmatch '^\d{4}-\d{2}-\d{2}$') { Stop-Build "In src\blog\$($file.Name), '$field' must be a date like 2026-12-26." }
  }
  $slug = $file.BaseName
  if ($slug -cnotmatch '^[a-z0-9]+(-[a-z0-9]+)*$') { Stop-Build "The article file name '$($file.Name)' may only use small letters, digits and single dashes." }
  $articles += @{
    Slug = $slug; Path = "/blog/$slug/"; Meta = $meta; Body = $page.Body; Source = $file.FullName
    Title = $meta.title; Excerpt = $meta.excerpt; Published = $meta.published
    Updated = $(if ($meta.updated) { $meta.updated } else { $meta.published })
    Order = $(if ($meta.order -match '^\d+$') { [int]$meta.order } else { 999 })
  }
}
# Newest first. Articles published on the same day follow their "order" number, then their title.
$articles = @($articles | Sort-Object @{ Expression = { $_.Published }; Descending = $true }, @{ Expression = { $_.Order } }, @{ Expression = { $_.Title } })

function New-GuideItem($article, [string]$root) {
  $url = "${root}blog/$($article.Slug)/"
  return @"
          <li class="guide">
            <h3><a href="$url">$(ConvertTo-HtmlText $article.Title)</a></h3>
            <p>$(ConvertTo-HtmlText $article.Excerpt)</p>
            <a class="link" href="$url" aria-label="$(ConvertTo-HtmlText ('Read: ' + $article.Title))">Read the Guide $ICON_ARROW</a>
          </li>
"@
}

function New-PostCard($article, [string]$root, [bool]$soon) {
  $url = "${root}blog/$($article.Slug)/"
  $picture = New-Picture $article.Meta.image $article.Meta.image_alt '(min-width: 1000px) 390px, (min-width: 640px) 46vw, 92vw' $root @{ Soon = $soon }
  return @"
          <li class="post">
            <a class="post__media" href="$url" tabindex="-1">$picture</a>
            <div class="post__body">
              <p class="post__meta"><time datetime="$($article.Published)">$(Format-LongDate $article.Published)</time></p>
              <h2 class="post__title"><a href="$url">$(ConvertTo-HtmlText $article.Title)</a></h2>
              <p>$(ConvertTo-HtmlText $article.Excerpt)</p>
              <a class="link" href="$url" aria-label="$(ConvertTo-HtmlText ('Read: ' + $article.Title))">Read the Guide $ICON_ARROW</a>
            </div>
          </li>
"@
}

# ---------------------------------------------------------------- values every page can use

function Get-RootPrefix([string]$path) {
  if ($path -eq '/404.html') { return '/' }
  $depth = @($path.Trim('/') -split '/' | Where-Object { $_ }).Count
  return ('../' * $depth)
}

$sharedCache = @{}
function Get-SharedVars([string]$root) {
  if ($sharedCache.ContainsKey($root)) { return $sharedCache[$root] }
  # The first row of the blog list is near the top of the page, so its pictures are not held back.
  $postCards = @(); $position = 0
  foreach ($article in $articles) { $postCards += New-PostCard $article $root ($position -lt 3); $position++ }
  $vars = @{
    root          = $root
    home          = $(if ($root) { $root } else { './' })
    site_name     = $config.siteName
    slogan        = $config.slogan
    year          = (Get-Date).Year
    wa_order      = New-WaLink $data.messages.order
    wa_general    = New-WaLink $data.messages.general
    wa_stock      = New-WaLink $data.messages.stock
    wa_display    = $business.whatsappDisplay
    street        = $business.streetAddress
    locality      = $business.locality
    country       = $business.country
    maps_url      = $mapsUrl
    maps_label    = $business.mapsLabel
    email         = [string]$business.email
    legal_name    = $(if ($business.legalName) { [string]$business.legalName } else { [string]$config.siteName })
    uses_analytics = [bool]($ga4 -or $gtm)
    uses_ads      = [bool]$adsOn
    uses_optional = [bool]($ga4 -or $gtm -or $adsOn)
    hosting_name  = $hostingCompany
    policies_updated = $policiesUpdated
    policies_updated_long = Format-LongDate $policiesUpdated
    consent_days  = $consentDays
    count_designs = $products.Count
    count_sizes   = $sizes.Count
    hero_picture  = New-HeroPicture 'A bed made with a printed floral bedsheet and a matching pillow cover' $root
    story_picture = New-Picture 'story' 'A bed made with a pink check printed bedsheet and pillow cover' '(min-width: 960px) 480px, 92vw' $root
    cards_featured = (($products | ForEach-Object { New-Card $_ 'featured' $root }) -join "`n")
    # On the shop page the first photo is the largest thing on a phone's first screen, so it is fetched first.
    cards_shop    = ((0..($products.Count - 1) | ForEach-Object { New-Card $products[$_] 'shop' $root $(if ($_ -eq 0) { @{ Eager = $true } } elseif ($_ -eq 1) { @{ Soon = $true } } else { @{} }) }) -join "`n")
    size_grid     = New-SizeGrid
    size_table    = New-SizeTable
    cover_grid    = New-CoverGrid $root
    design_options = (($products | ForEach-Object { '              <option value="{0}">Design {1} - {2}</option>' -f (ConvertTo-HtmlText $_.id), (ConvertTo-HtmlText $_.number), (ConvertTo-HtmlText $_.name) }) -join "`n")
    size_options  = (($sizes | ForEach-Object { '                <option value="{0}">{1} - {2}</option>' -f $_.id, (ConvertTo-HtmlText $_.name), (ConvertTo-HtmlText (Format-Times $_.sheet)) }) -join "`n")
    articles_latest = ((@($articles | Select-Object -First 3) | ForEach-Object { New-GuideItem $_ $root }) -join "`n")
    articles_all  = ($postCards -join "`n")
  }
  foreach ($key in $versions.Keys) { $vars[$key] = $versions[$key] }
  $sharedCache[$root] = $vars
  return $vars
}

# ---------------------------------------------------------------- the page list

$pages = New-Object System.Collections.ArrayList
$navPaths = @{ home = '/'; shop = '/shop/'; blog = '/blog/'; contact = '/contact/' }

# Ordinary pages
foreach ($file in Get-ChildItem (Join-Path $src 'pages') -Filter '*.html' | Where-Object { $_.Name -notmatch '^_' } | Sort-Object Name) {
  $page = Split-Page (Read-Text $file.FullName) $file.Name
  $meta = $page.Meta
  foreach ($field in 'path', 'title', 'description') {
    if (-not $meta[$field]) { Stop-Build "The page src\pages\$($file.Name) is missing '$field' in the note at the top." }
  }
  $trail = @(@{ Name = 'Home'; Path = '/' })
  if ($meta.path -ne '/' -and $meta.crumb) { $trail += @{ Name = $meta.crumb; Path = $meta.path } }
  [void]$pages.Add(@{
      Path = $meta.path; Title = $meta.title; Description = $meta.description; Nav = $meta.nav
      Type = 'website'; Image = $meta.image; ImageAlt = $meta.image_alt; Body = $page.Body
      Index = ($meta.index -ne 'false'); Trail = $trail; Source = $file.FullName; Updated = $meta.updated
      Schema = $meta.schema; Vars = @{}; From = "src\pages\$($file.Name)"
    })
}

# One page for each design
$productTemplate = (Split-Page (Read-Text (Join-Path $src 'pages\_product.html')) '_product.html').Body
foreach ($product in $products) {
  $path = "/shop/$($product.slug)/"
  $root = Get-RootPrefix $path
  $slides = @(); $thumbs = @(); $index = 0
  foreach ($image in @($product.images)) {
    $options = @{ Slide = $index; Class = 'pd__image' }
    if ($index -eq 0) { $options.Eager = $true } else { $options.Hidden = $true }
    $slides += '              ' + (New-Picture $image.file $image.alt '(min-width: 900px) 46vw, 92vw' $root $options)
    $small = (Get-ImageSet $image.file).Widths[0]
    $thumbs += '              <button type="button" class="pd__thumb" data-index="{0}" aria-label="Show photo {1} of {2}" aria-current="{3}"><img src="{4}images/{5}-{6}.jpg" alt="" width="76" height="101" loading="lazy"></button>' -f $index, ($index + 1), @($product.images).Count, $(if ($index -eq 0) { 'true' } else { 'false' }), $root, $image.file, $small
    $index++
  }
  $others = @($products | Where-Object { $_.id -ne $product.id })
  $vars = @{
    p_id = $product.id; p_number = $product.number; p_title = $product.title
    p_price = Get-PriceLabel $product
    p_order = New-WaLink (Get-OrderMessage $product)
    p_slides = ($slides -join "`n")
    p_thumbs = ($thumbs -join "`n")
    p_chips = New-Chips $product
    p_description = ((@($product.description) | ForEach-Object { '            <p>' + (ConvertTo-HtmlText $_) + '</p>' }) -join "`n")
    p_others = (($others | ForEach-Object { New-Card $_ 'others' $root }) -join "`n")
  }
  [void]$pages.Add(@{
      Path = $path; Title = "$($product.name) Bedsheet Set, Design $($product.number) | $($config.siteName)"
      Description = $product.metaDescription; Nav = 'shop'; Type = 'product'
      Image = ('og-' + $product.id + '.jpg'); ImageAlt = $product.images[0].alt; Body = $productTemplate
      Index = $true; Source = $dataFile; Product = $product; Vars = $vars; From = 'src\pages\_product.html'
      Trail = @(@{ Name = 'Home'; Path = '/' }, @{ Name = 'Shop'; Path = '/shop/' }, @{ Name = "Design $($product.number)"; Path = $path })
    })
}

# One page for each article
$articleTemplate = Get-Partial 'article'
foreach ($article in $articles) {
  $root = Get-RootPrefix $article.Path
  $meta = $article.Meta
  $wanted = if ($meta.related) { @($meta.related -split '\s*,\s*' | Where-Object { $_ }) } else { @($products | ForEach-Object { $_.id }) }
  $related = @()
  foreach ($id in $wanted) {
    $match = $products | Where-Object { $_.id -eq $id }
    if (-not $match) { Stop-Build "The article '$($article.Slug)' lists the related design '$id', which is not in shop.json." }
    $related += $match
  }
  $more = @($articles | Where-Object { $_.Slug -ne $article.Slug } | Select-Object -First 3)
  $vars = @{
    a_title = $article.Title
    a_crumb = $(if ($meta.crumb) { $meta.crumb } else { $article.Title })
    a_published = $article.Published
    a_published_long = Format-LongDate $article.Published
    a_updated = $article.Updated
    a_updated_long = $(if ($article.Updated -ne $article.Published) { Format-LongDate $article.Updated } else { '' })
    a_picture = New-Picture $meta.image $meta.image_alt '(min-width: 860px) 760px, 92vw' $root @{ Eager = $true }
    a_related = (($related | ForEach-Object { New-Card $_ $(if ($related.Count -eq 3) { 'others' } else { 'featured' }) $root }) -join "`n")
    a_related_class = $(if ($related.Count -eq 3) { 'products products--three' } else { 'products' })
    a_more = (($more | ForEach-Object { New-GuideItem $_ $root }) -join "`n")
    a_body = ''
  }
  [void]$pages.Add(@{
      Path = $article.Path; Title = $(if ($meta.seo_title) { $meta.seo_title } else { "$($article.Title) | $($config.siteName)" })
      Description = $meta.description; Nav = 'blog'; Type = 'article'
      Image = $(if (Test-Path (Join-Path $imagesDir ('og-' + ($meta.image -replace '-bed$', '') + '.jpg'))) { 'og-' + ($meta.image -replace '-bed$', '') + '.jpg' } else { 'og-home.jpg' }); ImageAlt = $meta.image_alt
      Body = $articleTemplate; ArticleBody = $article.Body; Article = $article
      Index = $true; Source = $article.Source; Vars = $vars; From = "src\blog\$($article.Slug).html"
      Trail = @(@{ Name = 'Home'; Path = '/' }, @{ Name = 'Blog'; Path = '/blog/' }, @{ Name = $vars.a_crumb; Path = $article.Path })
    })
}

# ---------------------------------------------------------------- write the pages

$layout = Read-Text (Join-Path $src 'layout.html')
$seenPaths = @{}
$sitemap = New-Object System.Collections.ArrayList

foreach ($page in $pages) {
  if ($seenPaths.ContainsKey($page.Path)) { Stop-Build "Two pages want the same address: $($page.Path)" }
  $seenPaths[$page.Path] = $true
  if ($page.Path -ne '/404.html' -and $page.Path -cnotmatch '^/([a-z0-9\-]+/)*$') { Stop-Build "$($page.From): the path '$($page.Path)' must start and end with / and use small letters, digits and dashes." }

  $root = Get-RootPrefix $page.Path
  $vars = @{}
  $shared = Get-SharedVars $root
  foreach ($key in $shared.Keys) { $vars[$key] = $shared[$key] }
  foreach ($key in $page.Vars.Keys) { $vars[$key] = $page.Vars[$key] }
  $vars.updated = [string]$page.Updated
  $vars.updated_long = Format-LongDate $page.Updated

  foreach ($key in $navPaths.Keys) {
    $vars["nav_$key"] = if ($page.Path -eq $navPaths[$key]) { ' aria-current="page"' } elseif ($page.Nav -eq $key) { ' class="is-section"' } else { '' }
  }

  if ($page.ArticleBody) { $vars.a_body = Expand-Template (Expand-Pictures $page.ArticleBody $root $page.From) $vars $page.From }
  $vars.content = Expand-Template (Expand-Pictures $page.Body $root $page.From) $vars $page.From

  # --- what search engines and link previews read
  $canonical = if ($live) { $siteUrl + $page.Path } else { $page.Path }
  $imageUrl = if ($page.Image) { "$siteUrl/images/$($page.Image)" } else { '' }
  if ($page.Image -and -not (Test-Path (Join-Path $imagesDir $page.Image))) { Stop-Build "$($page.From): the preview picture '$($page.Image)' is not in src\static\images." }

  $head = New-Object System.Collections.ArrayList
  if (-not $page.Index) { [void]$head.Add('<meta name="robots" content="noindex">') }
  else { [void]$head.Add('<link rel="canonical" href="' + (ConvertTo-HtmlText $canonical) + '">') }
  [void]$head.Add('<meta property="og:type" content="' + $(if ($page.Type -eq 'article') { 'article' } else { 'website' }) + '">')
  [void]$head.Add('<meta property="og:site_name" content="' + (ConvertTo-HtmlText $config.siteName) + '">')
  [void]$head.Add('<meta property="og:locale" content="en_GB">')
  [void]$head.Add('<meta property="og:title" content="' + (ConvertTo-HtmlText $page.Title) + '">')
  [void]$head.Add('<meta property="og:description" content="' + (ConvertTo-HtmlText $page.Description) + '">')
  if ($live -and $page.Index) { [void]$head.Add('<meta property="og:url" content="' + (ConvertTo-HtmlText $canonical) + '">') }
  if ($live -and $page.Image) {
    $picture = [System.Drawing.Image]::FromFile((Join-Path $imagesDir $page.Image))
    [void]$head.Add('<meta property="og:image" content="' + (ConvertTo-HtmlText $imageUrl) + '">')
    [void]$head.Add('<meta property="og:image:width" content="' + $picture.Width + '">')
    [void]$head.Add('<meta property="og:image:height" content="' + $picture.Height + '">')
    if ($page.ImageAlt) { [void]$head.Add('<meta property="og:image:alt" content="' + (ConvertTo-HtmlText $page.ImageAlt) + '">') }
    $picture.Dispose()
    [void]$head.Add('<meta name="twitter:card" content="summary_large_image">')
  }
  else { [void]$head.Add('<meta name="twitter:card" content="summary">') }
  if ($page.Type -eq 'article') {
    [void]$head.Add('<meta property="article:published_time" content="' + $page.Article.Published + '">')
    [void]$head.Add('<meta property="article:modified_time" content="' + $page.Article.Updated + '">')
  }
  if ($page.Path -eq '/') {
    if ($googleCheck) { [void]$head.Add('<meta name="google-site-verification" content="' + $googleCheck + '">') }
    if ($bingCheck) { [void]$head.Add('<meta name="msvalidate.01" content="' + $bingCheck + '">') }
  }
  if ($adsClient) { [void]$head.Add('<meta name="google-adsense-account" content="' + $adsClient + '">') }
  $vars.head_seo = (($head | ForEach-Object { '  ' + $_ }) -join "`n")
  $vars.head_preload = ''

  # --- structured data: only once the real web address is known, because every entry needs it
  $jsonld = ''
  if ($live -and $page.Index) {
    if ($page.Path -eq '/') {
      $jsonld += ConvertTo-JsonLd ([ordered]@{
          '@context' = 'https://schema.org'
          '@graph'   = @(
            [ordered]@{ '@type' = 'WebSite'; '@id' = "$siteUrl/#website"; url = "$siteUrl/"; name = $config.siteName; inLanguage = 'en'; publisher = @{ '@id' = "$siteUrl/#business" } },
            (Get-BusinessNode)
          )
        })
    }
    elseif ($page.Schema -eq 'business') {
      $node = Get-BusinessNode
      $withContext = [ordered]@{ '@context' = 'https://schema.org' }
      foreach ($key in $node.Keys) { $withContext[$key] = $node[$key] }
      $jsonld += ConvertTo-JsonLd $withContext
    }
    # A breadcrumb entry is written only for pages that show that breadcrumb trail to the visitor.
    if ($page.Trail.Count -gt 1 -and $vars.content -match 'class="crumbs"') { $jsonld += ConvertTo-JsonLd (Get-Breadcrumbs $page.Trail) }

    if ($page.Path -eq '/shop/') {
      $position = 0
      $jsonld += ConvertTo-JsonLd ([ordered]@{
          '@context' = 'https://schema.org'; '@type' = 'ItemList'; name = 'Printed bedsheet sets'
          itemListElement = @($products | ForEach-Object { $position++; [ordered]@{ '@type' = 'ListItem'; position = $position; name = $_.title; url = "$siteUrl/shop/$($_.slug)/" } })
        })
    }

    if ($page.Type -eq 'product') {
      # Google only accepts a Product entry that has a price, so it is written once a price is set.
      $product = $page.Product
      $priced = @($sizes | ForEach-Object { $product.prices.($_.id) } | Where-Object { Test-Price $_ })
      if ($priced.Count -gt 0) {
        $low = ($priced | Measure-Object -Minimum).Minimum
        $high = ($priced | Measure-Object -Maximum).Maximum
        $offers = if ($priced.Count -eq 1) {
          [ordered]@{ '@type' = 'Offer'; priceCurrency = 'PKR'; price = $low; url = $siteUrl + $page.Path }
        } else {
          [ordered]@{ '@type' = 'AggregateOffer'; priceCurrency = 'PKR'; lowPrice = $low; highPrice = $high; offerCount = $priced.Count }
        }
        $jsonld += ConvertTo-JsonLd ([ordered]@{
            '@context' = 'https://schema.org'; '@type' = 'Product'
            name = $product.title; sku = $product.number; description = (@($product.description) -join ' ')
            image = @(@($product.images) | ForEach-Object { "$siteUrl/images/$($_.file)-$((Get-ImageSet $_.file).Width).jpg" })
            url = $siteUrl + $page.Path; category = 'Bedsheet sets'; offers = $offers
          })
      }
    }

    if ($page.Type -eq 'article') {
      $article = $page.Article
      $jsonld += ConvertTo-JsonLd ([ordered]@{
          '@context' = 'https://schema.org'; '@type' = 'BlogPosting'
          headline = $article.Title; description = $page.Description
          image = @($imageUrl); datePublished = $article.Published; dateModified = $article.Updated
          inLanguage = 'en'; mainEntityOfPage = $siteUrl + $page.Path
          author = [ordered]@{ '@type' = 'Organization'; name = $config.siteName; url = "$siteUrl/" }
          publisher = [ordered]@{ '@type' = 'Organization'; name = $config.siteName; url = "$siteUrl/"; logo = [ordered]@{ '@type' = 'ImageObject'; url = "$siteUrl/images/logo-144.jpg" } }
        })
    }
  }
  $vars.head_jsonld = $jsonld
  $vars.title = $page.Title
  $vars.description = $page.Description

  $html = Expand-Template $layout $vars $page.From
  $leftover = [regex]::Match($html, '\{\{[^}]*\}\}')
  if ($leftover.Success) { Stop-Build "$($page.From): '$($leftover.Value)' was left unfilled in the finished page." }

  $file = if ($page.Path -eq '/404.html') { Join-Path $Out '404.html' } else { Join-Path $Out (($page.Path.Trim('/') -replace '/', '\') + '\index.html').TrimStart('\') }
  Write-Text $file $html

  if ($page.Index) {
    [void]$sitemap.Add(@{ Loc = $siteUrl + $page.Path; LastMod = (Get-Item $page.Source).LastWriteTime.ToString('yyyy-MM-dd', $invariant) })
  }

  $length = $page.Title.Length
  if ($length -gt 70) { Add-Warning "$($page.Path): the title is $length characters; Google usually shows about 60." }
  $length = $page.Description.Length
  if ($length -gt 170 -or $length -lt 70) { Add-Warning "$($page.Path): the description is $length characters; aim for 120 to 160." }
}

# ---------------------------------------------------------------- files for search engines, ads and the host

if ($live) {
  $xml = '<?xml version="1.0" encoding="UTF-8"?>' + "`n" + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + "`n"
  foreach ($entry in ($sitemap | Sort-Object { $_.Loc })) {
    $xml += "  <url><loc>$(ConvertTo-HtmlText $entry.Loc)</loc><lastmod>$($entry.LastMod)</lastmod></url>`n"
  }
  Write-Text (Join-Path $Out 'sitemap.xml') ($xml + "</urlset>`n")
  Write-Text (Join-Path $Out 'robots.txt') "# Every page, picture, style and script may be read by search engines.`nUser-agent: *`nAllow: /`n`nSitemap: $siteUrl/sitemap.xml`n"
}
else {
  Write-Text (Join-Path $Out 'robots.txt') "# Every page, picture, style and script may be read by search engines.`n# The sitemap line is added by the build once the web address is set in site.config.json.`nUser-agent: *`nAllow: /`n"
}

$adsTxt = "# ads.txt for $($config.siteName)`n# This file tells advertising systems who is allowed to sell advertising space on this website.`n#`n"
if ($adsClient) {
  $adsTxt += "# Written by the build from the publisher ID in site.config.json. Do not edit by hand.`n"
  $adsTxt += 'google.com, ' + ($adsClient -replace '^ca-', '') + ", DIRECT, f08c47fec0942fa0`n"
}
else {
  $adsTxt += "# No advertising account is connected yet, so the list is empty on purpose.`n#`n"
  $adsTxt += "# When Google AdSense gives you a publisher ID, do not type it here. Put it in`n"
  $adsTxt += "# site.config.json (""publisherId"") and run build.bat. The build then writes the`n"
  $adsTxt += "# one line Google asks for. In your AdSense account it is shown under Sites > ads.txt`n"
  $adsTxt += "# and has this shape:   google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0`n"
}
Write-Text (Join-Path $Out 'ads.txt') $adsTxt

# Security headers. Netlify and Cloudflare Pages both read this file. The policy only names
# the outside services that are actually switched on, so it is as tight as the settings allow.
$csp = [ordered]@{
  'default-src'     = @("'self'")
  'script-src'      = @("'self'")
  'style-src'       = @("'self'")
  'img-src'         = @("'self'")
  'font-src'        = @("'self'")
  'connect-src'     = @("'self'")
  'frame-src'       = @("'none'")
  'object-src'      = @("'none'")
  'base-uri'        = @("'self'")
  'form-action'     = @("'self'")
  'frame-ancestors' = @("'none'")
}
if ($ga4 -or $gtm) {
  # The addresses Google lists for Google Analytics in its Content Security Policy guide.
  $csp['script-src'] += 'https://*.googletagmanager.com'
  $csp['img-src'] += @('https://*.google-analytics.com', 'https://*.googletagmanager.com')
  $csp['connect-src'] += @('https://*.google-analytics.com', 'https://*.analytics.google.com', 'https://*.googletagmanager.com')
}
if ($adsOn) {
  # Google does not publish a fixed list for AdSense. These are the hosts its ad code is known to use.
  # It also writes styles straight onto its own elements, which is why 'unsafe-inline' is allowed for styles only.
  $csp['script-src'] += @('https://pagead2.googlesyndication.com', 'https://*.googlesyndication.com', 'https://*.doubleclick.net', 'https://www.googletagservices.com', 'https://adservice.google.com', 'https://*.adtrafficquality.google', 'https://fundingchoicesmessages.google.com')
  $csp['style-src'] += "'unsafe-inline'"
  $csp['img-src'] += @('data:', 'https://pagead2.googlesyndication.com', 'https://*.googlesyndication.com', 'https://*.doubleclick.net', 'https://www.google.com', 'https://*.gstatic.com', 'https://*.adtrafficquality.google')
  $csp['connect-src'] += @('https://pagead2.googlesyndication.com', 'https://*.googlesyndication.com', 'https://*.doubleclick.net', 'https://*.adtrafficquality.google', 'https://fundingchoicesmessages.google.com', 'https://csi.gstatic.com')
  $csp['frame-src'] = @('https://googleads.g.doubleclick.net', 'https://tpc.googlesyndication.com', 'https://*.googlesyndication.com', 'https://www.google.com', 'https://*.adtrafficquality.google', 'https://fundingchoicesmessages.google.com')
}
$policy = (($csp.Keys | ForEach-Object { $_ + ' ' + (($csp[$_] | Select-Object -Unique) -join ' ') }) -join '; ') + '; upgrade-insecure-requests'

$headers = @"
# Security and caching rules for the host (Netlify and Cloudflare Pages read this file).
# Written by the build from site.config.json. Do not edit by hand: change the settings and build again.

/*
  Content-Security-Policy: $policy
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()

# Styles, scripts and fonts are requested with a version in the address, so they can be kept for a year.
/css/*
  Cache-Control: public, max-age=31536000, immutable
/js/*
  Cache-Control: public, max-age=31536000, immutable
/fonts/*
  Cache-Control: public, max-age=31536000, immutable

# Pictures are kept for 30 days. If you replace a photo, give the new one a new file name.
/images/*
  Cache-Control: public, max-age=2592000
"@
Write-Text (Join-Path $Out '_headers') (($headers -replace "`r`n", "`n") + "`n")

# ---------------------------------------------------------------- fingerprint of the result

$files = [ordered]@{}
foreach ($file in Get-ChildItem $Out -Recurse -File | Sort-Object FullName) {
  $files[($file.FullName.Substring($Out.Length + 1) -replace '\\', '/')] = Get-FullHash $file.FullName
}
$manifest = [ordered]@{ builtAt = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss', $invariant); siteUrl = $siteUrl; files = $files }
Write-Text $manifestPath ((ConvertTo-Json $manifest -Depth 4) + "`n")

# ---------------------------------------------------------------- report

if (-not $Quiet) {
  Write-Host ''
  Write-Host "Built $($pages.Count) pages and $($files.Count) files into $Out" -ForegroundColor Green
  if ($live) { Write-Host "Web address: $siteUrl" }
  else {
    Write-Host ''
    Write-Host 'PREVIEW BUILD: no web address is set yet.' -ForegroundColor Yellow
    Write-Host '  The site works, but the sitemap, the full page addresses for Google and the'
    Write-Host '  structured data are left out until "siteUrl" is filled in site.config.json.'
  }
  Write-Host ('Google Analytics: ' + $(if ($gtm) { "on through Tag Manager ($gtm), after consent" } elseif ($ga4) { "on ($ga4), after consent" } else { 'off (no ID set)' }))
  Write-Host ('Google AdSense:   ' + $(if ($adsOn) { "on ($adsClient), after consent" } elseif ($adsClient) { "account connected ($adsClient), ads not shown" } else { 'off (no publisher ID set)' }))
  foreach ($warning in $warnings) { Write-Host "Note: $warning" -ForegroundColor Yellow }
  Write-Host ''
}
