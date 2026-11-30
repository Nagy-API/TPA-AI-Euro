# Windows-only authoring tool. Render into a separate directory to preserve the frozen corpus.
param([Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$manifest = Join-Path $PSScriptRoot '../evals/document-scanner/cases.json'
$cases = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$null = New-Item -ItemType Directory -Path $OutputDir -Force

function Draw-PenWord($Graphics, $Pen, [float]$StartX, [float]$StartY) {
    # Original pen strokes for D E M O - C. The source glyphs are vector paths.
    $strokes = @(
        @{ Shift = 0; Points = @(5,41, 10,2, 24,4, 35,12, 37,23, 30,35, 5,41) },
        @{ Shift = 43; Points = @(31,1, 9,4, 5,43, 30,39) },
        @{ Shift = 43; Points = @(8,23, 27,20) },
        @{ Shift = 78; Points = @(4,42, 9,3, 23,25, 43,1, 44,40) },
        @{ Shift = 131; Points = @(34,5, 19,2, 8,13, 4,29, 12,40, 27,40, 38,29, 40,14, 34,5) },
        @{ Shift = 177; Points = @(1,23, 19,22) },
        @{ Shift = 205; Points = @(38,10, 32,5, 17,5, 8,14, 5,28, 10,39, 24,42, 36,34) }
    )
    foreach ($stroke in $strokes) {
        [Drawing.PointF[]]$points = for ($i = 0; $i -lt $stroke.Points.Count; $i += 2) {
            [Drawing.PointF]::new($StartX + $stroke.Shift + $stroke.Points[$i], $StartY + $stroke.Points[$i + 1])
        }
        $Graphics.DrawLines($Pen, $points)
    }
}

$headFont = [Drawing.Font]::new('Arial', 30, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Pixel)
$bodyFont = [Drawing.Font]::new('Arial', 34, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
$smallFont = [Drawing.Font]::new('Arial', 20, [Drawing.FontStyle]::Regular, [Drawing.GraphicsUnit]::Pixel)
$plain = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(22, 26, 30))
$muted = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(126, 130, 133))
$poorInk = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(154, 154, 147))
$rule = [Drawing.Pen]::new([Drawing.Color]::FromArgb(186, 190, 190), 2)
$pen = [Drawing.Pen]::new([Drawing.Color]::FromArgb(39, 58, 98), 3)
$pen.LineJoin = [Drawing.Drawing2D.LineJoin]::Round
$rtl = [Drawing.StringFormat]::new([Drawing.StringFormatFlags]::DirectionRightToLeft)
try {
    foreach ($case in $cases) {
        $poor = $case.id -eq 'en-poor-image-report'
        $penCase = $case.id -eq 'en-stroke-prescription'
        $bitmap = [Drawing.Bitmap]::new(1000, 740, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        try {
            $background = if ($poor) { [Drawing.Color]::FromArgb(204, 204, 197) } else { [Drawing.Color]::White }
            $graphics.Clear($background)
            $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
            $graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
            $title = if ($case.documentType -eq 'PRESCRIPTION') { 'SYNTHETIC PRESCRIPTION' } else { 'SYNTHETIC MEDICAL REPORT' }
            $graphics.DrawString($title, $headFont, $plain, 60, 40)
            $graphics.DrawLine($rule, 62, 99, 938, 99)
            $y = 124
            foreach ($line in ($case.fixtureTranscript -split "\r?\n")) {
                if ($penCase -and $line -like 'Medication:*') {
                    $graphics.DrawString('Medication:', $bodyFont, $plain, 62, $y)
                    Draw-PenWord $graphics $pen 264 ($y - 2)
                } elseif ($poor -and $line -like 'Requested service:*') {
                    $graphics.DrawString('Requested service:', $bodyFont, $poorInk, 62, $y)
                    $smudge = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(159, 159, 153))
                    try {
                        $random = [Random]::new(138)
                        for ($i = 0; $i -lt 230; $i++) {
                            $graphics.FillEllipse($smudge, 366 + $random.Next(0, 141), $y + $random.Next(8, 39), $random.Next(2, 12), 5)
                        }
                    } finally { $smudge.Dispose() }
                } elseif ($line -match '^[\u0600-\u06ff]') {
                    $box = [Drawing.RectangleF]::new(60, $y, 880, 51)
                    $graphics.DrawString($line, $bodyFont, $plain, $box, $rtl)
                } elseif ($line) {
                    $ink = if ($poor) { $poorInk } else { $plain }
                    $graphics.DrawString($line, $bodyFont, $ink, 62, $y)
                }
                $y += 56
            }
            $graphics.DrawLine($rule, 62, 668, 938, 668)
            $graphics.DrawString('FICTIONAL TEST FIXTURE', $smallFont, $muted, 62, 682)
            $path = Join-Path $OutputDir ($case.id + '.png')
            if ($poor) {
                $reduced = [Drawing.Bitmap]::new(400, 296, [Drawing.Imaging.PixelFormat]::Format24bppRgb)
                $resample = [Drawing.Graphics]::FromImage($reduced)
                try {
                    $resample.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
                    $resample.DrawImage($bitmap, 0, 0, 400, 296)
                    $reduced.Save($path, [Drawing.Imaging.ImageFormat]::Png)
                } finally { $resample.Dispose(); $reduced.Dispose() }
            } else {
                $bitmap.Save($path, [Drawing.Imaging.ImageFormat]::Png)
            }
        } finally { $graphics.Dispose(); $bitmap.Dispose() }
    }
} finally {
    foreach ($object in @($headFont, $bodyFont, $smallFont, $plain, $muted, $poorInk, $rule, $pen, $rtl)) {
        $object.Dispose()
    }
}
