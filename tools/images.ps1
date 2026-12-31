<#
  Makes the web copies of every photograph.

  Put original photographs in src\photos, then run tools\images.ps1. For each photo
  this writes lighter copies at several widths into src\static\images, as JPEG
  and (when Chrome or Edge is installed) as WebP, which is smaller. The build
  then picks the right copy for each screen.

  Names it writes:   <photo name>-<width>.jpg   and   <photo name>-<width>.webp
  Photos that already have copies are skipped. Use -Force to make them again.
#>
param([switch]$Force)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$project = Split-Path -Parent $PSScriptRoot
$photos = Join-Path $project 'src\photos'
$out = Join-Path $project 'src\static\images'
New-Item -ItemType Directory -Force $out | Out-Null

$jpegQuality = 80
$webpQuality = 0.78

# Photos that need something other than the standard set of widths.
#   Crop   = left, top, width, height in the original (cuts away an unwanted edge)
#   Widths = the widths to make (never larger than the photo itself)
#   Copy   = publish the file as it is
#   Cuts   = differently shaped copies of one photo, each with its own name. They replace the
#            standard copies, unless AlsoStandard is set, in which case both are made.
$special = @{
  # The home page photo: a 4:3 cut for phones and tablets, a wider cut for large screens.
  # Both leave out the top 30 pixels, where part of a logo badge shows.
  'hero'             = @{ Cuts = @(
      @{ Name = 'hero-m'; Crop = @(553, 30, 941, 706); Widths = @(480, 800, 941) },
      @{ Name = 'hero-d'; Crop = @(419, 30, 1100, 706); Widths = @(1100) }
    ) }
  'story'            = @{ Widths = @(480, 873) }
  # The size list printed on the pack, used as a picture in the bedsheet size guide.
  'design-1051'      = @{ AlsoStandard = $true; Cuts = @(
      @{ Name = 'pack-label-1051'; Crop = @(270, 1196, 684, 350); Widths = @(684) }
    ) }
  'logo'             = @{ Crop = @(1, 0, 197, 197); Widths = @(144); JpegOnly = $true }
  'favicon'          = @{ Copy = $true }
  'apple-touch-icon' = @{ Copy = $true }
  # Design photos with a line of advertising text along the bottom edge: Crop leaves that line out.
  #   Preview = the part used for the link preview (see below): beside and under the shop sign on the wall.
  'pc-03-bed'        = @{ Crop = @(0, 0, 1152, 728); Preview = @(336, 300, 816, 428) }
  'pc-04-bed'        = @{ Crop = @(0, 0, 1152, 728); Preview = @(336, 300, 816, 428) }
  'pc-05-bed'        = @{ Crop = @(0, 0, 1152, 728); Preview = @(336, 300, 816, 428) }
  'pc-06-bed'        = @{ Crop = @(0, 0, 1152, 728); Preview = @(336, 300, 816, 428) }
  'pc-07-bed'        = @{ Preview = @(77, 300, 1075, 564) }
  'pc-08-bed'        = @{ Preview = @(77, 300, 1075, 564) }
  # The sign hangs lower in this photo than in the others.
  'sp-01-bed'        = @{ Preview = @(127, 360, 1345, 706) }
}
$standardWidths = @(400, 600, 800, 1200)

# Wide pictures for link previews (WhatsApp, Facebook, X). Name = file to write.
#   From = photo, Crop = region (about 1.9 times as wide as tall), Width = width to write
$previews = @(
  @{ Name = 'og-home'; From = 'hero'; Crop = @(255, 30, 1344, 706); Width = 1200 }
)

function Get-Photo([string]$path) {
  $image = [System.Drawing.Image]::FromFile($path)
  # Phone photos can be stored sideways with a note saying how to turn them.
  if ($image.PropertyIdList -contains 274) {
    $turn = [int]$image.GetPropertyItem(274).Value[0]
    if ($turn -eq 3) { $image.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone) }
    elseif ($turn -eq 6) { $image.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone) }
    elseif ($turn -eq 8) { $image.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone) }
  }
  return $image
}

function Save-Jpeg($image, [int[]]$crop, [int]$width, [int]$height, [string]$path) {
  $bitmap = New-Object System.Drawing.Bitmap $width, $height
  $bitmap.SetResolution(72, 72)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $attributes = New-Object System.Drawing.Imaging.ImageAttributes
  $attributes.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $target = New-Object System.Drawing.Rectangle 0, 0, $width, $height
  $graphics.DrawImage($image, $target, $crop[0], $crop[1], $crop[2], $crop[3], [System.Drawing.GraphicsUnit]::Pixel, $attributes)
  $graphics.Dispose()

  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $settings = New-Object System.Drawing.Imaging.EncoderParameters 1
  $settings.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$jpegQuality)
  $bitmap.Save($path, $codec, $settings)
  $bitmap.Dispose()
}

$jobs = New-Object System.Collections.ArrayList   # WebP copies for the browser to make
$sources = @{}
$made = 0

function Add-Variant([string]$name, [string]$from, $image, [int[]]$crop, [int]$width, [bool]$jpegOnly) {
  $height = [int][Math]::Round($crop[3] * $width / $crop[2])
  $jpg = Join-Path $out "$name.jpg"
  $webp = Join-Path $out "$name.webp"
  if ($Force -or -not (Test-Path $jpg)) {
    Save-Jpeg $image $crop $width $height $jpg
    $script:made++
  }
  if (-not $jpegOnly -and ($Force -or -not (Test-Path $webp))) {
    [void]$jobs.Add(@{ name = $name; src = $from; crop = $crop; w = $width; h = $height; q = $webpQuality })
    $sources[$from] = $true
  }
}

foreach ($file in Get-ChildItem $photos -File | Where-Object { $_.Extension -match '^\.(jpe?g|png)$' }) {
  $base = $file.BaseName
  $rule = if ($special.ContainsKey($base)) { $special[$base] } else { @{} }

  if ($rule.Copy) {
    Copy-Item $file.FullName (Join-Path $out $file.Name) -Force
    continue
  }

  $image = Get-Photo $file.FullName

  if ($rule.Cuts) {
    foreach ($cut in $rule.Cuts) {
      foreach ($width in @($cut.Widths | Where-Object { $_ -le $cut.Crop[2] })) {
        Add-Variant "$($cut.Name)-$width" $base $image ([int[]]$cut.Crop) $width $false
      }
    }
    if (-not $rule.AlsoStandard) {
      $image.Dispose()
      continue
    }
  }

  $crop = if ($rule.Crop) { [int[]]$rule.Crop } else { [int[]]@(0, 0, $image.Width, $image.Height) }
  # Standard set: each width comfortably smaller than the photo, plus the photo's own width.
  $widths = @($standardWidths | Where-Object { $_ -lt $crop[2] * 0.85 }) + @($crop[2])
  if ($rule.Widths) { $widths = @($rule.Widths | Where-Object { $_ -le $crop[2] }) }

  foreach ($width in $widths) {
    Add-Variant "$base-$width" $base $image $crop $width ([bool]$rule.JpegOnly)
  }
  $image.Dispose()
}

foreach ($preview in $previews) {
  $path = Get-ChildItem $photos -File | Where-Object { $_.BaseName -eq $preview.From } | Select-Object -First 1
  if (-not $path) { continue }
  $image = Get-Photo $path.FullName
  Add-Variant $preview.Name $preview.From $image ([int[]]$preview.Crop) $preview.Width $true
  $image.Dispose()
}

# A link preview for every photo that ends in "-bed". This is the picture WhatsApp shows in the chat
# when a customer sends an order, so it should show the bedsheet and nothing else.
#   An upright photo gives its middle band.
#   A wide photo gives its lower part, where the bed is: the shop sign on the wall is left out.
#   A photo with its own Preview rule (see $special) gives exactly that part.
foreach ($file in Get-ChildItem $photos -File | Where-Object { $_.BaseName -match '-bed$' }) {
  $base = $file.BaseName
  $rule = if ($special.ContainsKey($base)) { $special[$base] } else { @{} }
  $image = Get-Photo $file.FullName
  $area = if ($rule.Crop) { [int[]]$rule.Crop } else { [int[]]@(0, 0, $image.Width, $image.Height) }
  if ($rule.Preview) {
    $part = [int[]]$rule.Preview
  }
  elseif ($area[2] -gt $area[3]) {
    $bandHeight = [int][Math]::Round([Math]::Min($area[3] * 0.72, $area[2] / 1.905))
    $bandWidth = [int][Math]::Round($bandHeight * 1.905)
    $part = [int[]]@(($area[0] + [int][Math]::Floor(($area[2] - $bandWidth) / 2)), ($area[1] + $area[3] - $bandHeight), $bandWidth, $bandHeight)
  }
  else {
    $bandHeight = [int][Math]::Round($area[2] / 1.905)
    $top = [int][Math]::Round(($area[3] - $bandHeight) * 0.42)
    $part = [int[]]@($area[0], ($area[1] + $top), $area[2], $bandHeight)
  }
  # Never wider than 1200: larger files only make the preview slower to appear.
  Add-Variant ('og-' + ($base -replace '-bed$', '')) $base $image $part ([Math]::Min(1200, $part[2])) $true
  $image.Dispose()
}

Write-Host "JPEG copies written: $made"

# ---------- WebP: the browser does the encoding, because Windows cannot on its own ----------

if ($jobs.Count -eq 0) {
  Write-Host 'WebP copies: nothing new to make.'
  exit 0
}

$browser = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if (-not $browser) {
  Write-Host 'WebP copies skipped: Chrome or Edge was not found. The site still works with the JPEG copies.' -ForegroundColor Yellow
  exit 0
}

$work = Join-Path ([System.IO.Path]::GetTempPath()) ('mz-images-' + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $work | Out-Null

$sourceData = @{}
foreach ($name in $sources.Keys) {
  $file = Get-ChildItem $photos -File | Where-Object { $_.BaseName -eq $name } | Select-Object -First 1
  $mime = if ($file.Extension -eq '.png') { 'image/png' } else { 'image/jpeg' }
  $sourceData[$name] = "data:$mime;base64," + [System.Convert]::ToBase64String([System.IO.File]::ReadAllBytes($file.FullName))
}

$page = @'
<!doctype html><meta charset="utf-8"><title>working</title><body><script>
(function () {
  var me = document.currentScript;
  var sources = __SOURCES__;
  var jobs = __JOBS__;
  me.parentNode.removeChild(me);

  function load(src) {
    return new Promise(function (resolve, reject) {
      var image = new Image();
      image.onload = function () { resolve(image); };
      image.onerror = reject;
      image.src = src;
    });
  }

  function canvas(width, height) {
    var c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    var g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    return { c: c, g: g };
  }

  var loaded = {};
  var chain = Promise.resolve();
  jobs.forEach(function (job) {
    chain = chain.then(function () {
      return loaded[job.src] || (loaded[job.src] = load(sources[job.src]));
    }).then(function (image) {
      var step = canvas(job.crop[2], job.crop[3]);
      step.g.drawImage(image, job.crop[0], job.crop[1], job.crop[2], job.crop[3], 0, 0, job.crop[2], job.crop[3]);
      // Halve repeatedly before the last resize: it keeps fine patterns clean.
      while (step.c.width / 2 >= job.w) {
        var half = canvas(Math.round(step.c.width / 2), Math.round(step.c.height / 2));
        half.g.drawImage(step.c, 0, 0, half.c.width, half.c.height);
        step = half;
      }
      var last = canvas(job.w, job.h);
      last.g.drawImage(step.c, 0, 0, job.w, job.h);
      var pre = document.createElement('pre');
      pre.setAttribute('data-name', job.name);
      pre.textContent = last.c.toDataURL('image/webp', job.q).split(',')[1];
      document.body.appendChild(pre);
    });
  });
  chain.then(function () { document.title = 'done'; }, function () { document.title = 'failed'; });
})();
</script>
'@

$page = $page.Replace('__SOURCES__', (ConvertTo-Json $sourceData -Compress)).Replace('__JOBS__', (ConvertTo-Json @($jobs) -Compress -Depth 5))
$pageFile = Join-Path $work 'convert.html'
[System.IO.File]::WriteAllText($pageFile, $page, (New-Object System.Text.UTF8Encoding $false))

$dump = Join-Path $work 'out.txt'
$arguments = @('--headless=new', '--disable-gpu', '--no-first-run', "--user-data-dir=`"$work\profile`"", '--virtual-time-budget=120000', '--dump-dom', ('file:///' + ($pageFile -replace '\\', '/' -replace ' ', '%20')))
$process = Start-Process -FilePath $browser -ArgumentList $arguments -RedirectStandardOutput $dump -RedirectStandardError (Join-Path $work 'err.txt') -WindowStyle Hidden -PassThru
if (-not $process.WaitForExit(180000)) { $process.Kill() }

# The browser's helper processes can hold the file open for a moment after it finishes,
# so read it without asking for exclusive access, and try again if it is not ready.
$text = ''
for ($try = 0; $try -lt 40 -and -not $text; $try++) {
  Start-Sleep -Milliseconds 300
  try {
    $stream = [System.IO.File]::Open($dump, 'Open', 'Read', 'ReadWrite')
    try { $text = (New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)).ReadToEnd() }
    finally { $stream.Dispose() }
  } catch { }
}
$written = 0
foreach ($match in [regex]::Matches($text, '<pre data-name="([^"]+)">([^<]+)</pre>')) {
  $bytes = [System.Convert]::FromBase64String($match.Groups[2].Value)
  # A real WebP file starts with RIFF....WEBP
  if ($bytes.Length -gt 12 -and [System.Text.Encoding]::ASCII.GetString($bytes, 8, 4) -eq 'WEBP') {
    [System.IO.File]::WriteAllBytes((Join-Path $out ($match.Groups[1].Value + '.webp')), $bytes)
    $written++
  }
}

Start-Sleep -Milliseconds 500
try { Remove-Item $work -Recurse -Force -Confirm:$false -ErrorAction Stop } catch { }

if ($written -eq $jobs.Count) { Write-Host "WebP copies written: $written" }
else { Write-Host "WebP copies written: $written of $($jobs.Count). The site still works with the JPEG copies." -ForegroundColor Yellow }
