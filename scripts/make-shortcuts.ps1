# Draws necmi.ico and creates the Desktop and Start Menu shortcuts.
$ErrorActionPreference = 'Stop'
$dir = Split-Path $PSScriptRoot
$ico = Join-Path $dir 'necmi.ico'
Add-Type -AssemblyName System.Drawing

$size = 256
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAlias'
$cyan = [System.Drawing.Color]::FromArgb(255, 60, 220, 255)
$g.FillEllipse((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 4, 16, 28))), 4, 4, 248, 248)
$g.DrawEllipse((New-Object System.Drawing.Pen $cyan, 16), 22, 22, 212, 212)
$font = New-Object System.Drawing.Font 'Segoe UI', 120, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = 'Center'
$fmt.LineAlignment = 'Center'
$g.DrawString('N', $font, (New-Object System.Drawing.SolidBrush $cyan), (New-Object System.Drawing.RectangleF 0, 0, $size, $size), $fmt)
$g.Dispose()

$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$png = $ms.ToArray()
$bmp.Dispose()

# ICO container around one 256x256 PNG.
$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
$w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
$w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$png.Length); $w.Write([uint32]22)
$w.Write($png)
$w.Flush()
[System.IO.File]::WriteAllBytes($ico, $out.ToArray())

$shell = New-Object -ComObject WScript.Shell
foreach ($place in 'Desktop', 'Programs') {
  $path = Join-Path ([Environment]::GetFolderPath($place)) 'Necmi.lnk'
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
  $lnk.Arguments = '"' + (Join-Path $dir 'Necmi.vbs') + '"'
  $lnk.WorkingDirectory = $dir
  $lnk.IconLocation = "$ico,0"
  $lnk.Description = 'Necmi'
  $lnk.Save()
  Write-Output $path
}
