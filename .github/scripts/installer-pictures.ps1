# Pictures of the Windows installer's pages, as a person sees them: it is run with its windows,
# each page is pictured, and Enter takes the default button to the next. Then the uninstaller,
# the same way. Writes release-windows-*.png into $Out. However it ends, it leaves nothing installed.
param(
  [Parameter(Mandatory)] [string] $Setup,
  [Parameter(Mandatory)] [string] $Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
}
'@
New-Item -ItemType Directory -Force $Out | Out-Null

# The first window whose title is like $Like, of any process: the uninstaller runs again from a
# copy of itself, under another name.
function Find-Window([string] $Like, [int] $Seconds = 60) {
  for ($i = 0; $i -lt $Seconds * 4; $i++) {
    $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like $Like } | Select-Object -First 1
    if ($p) { Write-Host "found '$($p.MainWindowTitle)' ($($p.ProcessName))"; return $p.MainWindowHandle }
    Start-Sleep -Milliseconds 250
  }
  $seen = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { "$($_.ProcessName): $($_.MainWindowTitle)" }
  throw "no window like '$Like'; there are: $($seen -join '; ')"
}

# The whole screen, to see what went wrong.
function Save-Screen([string] $Name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save((Join-Path $Out "$Name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

# The window as drawn, frame and all, whatever is in front of it.
function Save-Window([IntPtr] $Window, [string] $Name) {
  Start-Sleep -Milliseconds 700
  $r = New-Object Win+RECT
  [Win]::GetWindowRect($Window, [ref] $r) | Out-Null
  $bmp = New-Object System.Drawing.Bitmap ($r.Right - $r.Left), ($r.Bottom - $r.Top)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $dc = $g.GetHdc()
  [Win]::PrintWindow($Window, $dc, 2) | Out-Null
  $g.ReleaseHdc($dc)
  $bmp.Save((Join-Path $Out "release-windows-$Name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  Write-Host "pictured $Name"
}

function Next-Page([IntPtr] $Window) {
  [Win]::SetForegroundWindow($Window) | Out-Null
  Start-Sleep -Milliseconds 300
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
}

try {
  $p = Start-Process $Setup -PassThru
  $w = Find-Window '*Tamma Flow Editor*Setup*'
  Save-Window $w 'installer-welcome'
  Next-Page $w
  Save-Window $w 'installer-folder'
  Next-Page $w
  Save-Window $w 'installer-shortcuts'
  # The files go in faster than a picture is taken: no picture of the page while they do.
  Next-Page $w
  for ($i = 0; $i -lt 120 -and -not (Test-Path (Join-Path $env:LOCALAPPDATA 'Tamma Flow Editor\uninstall.exe')); $i++) {
    Start-Sleep -Milliseconds 500
  }
  Start-Sleep -Seconds 2
  Save-Window $w 'installer-done'
  Next-Page $w
  Save-Window $w 'installer-finish'
  # Finish starts the editor (its box is ticked): it is stopped before the uninstall.
  Next-Page $w
  $p.WaitForExit(30000) | Out-Null
  Start-Sleep -Seconds 5
  Get-Process tamma-flow-editor -ErrorAction SilentlyContinue | Stop-Process -Force

  $uninstall = Join-Path $env:LOCALAPPDATA 'Tamma Flow Editor\uninstall.exe'
  Start-Process $uninstall | Out-Null
  $u = Find-Window '*Tamma Flow Editor*Uninstall*'
  Save-Window $u 'uninstaller-confirm'
  Next-Page $u
  for ($i = 0; $i -lt 120 -and (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Tamma Flow Editor'); $i++) {
    Start-Sleep -Milliseconds 500
  }
  Start-Sleep -Seconds 2
  Save-Window $u 'uninstaller-finish'
  Next-Page $u
  Start-Sleep -Seconds 2
} catch {
  Set-Content (Join-Path $Out 'debug.txt') ($_ | Out-String)
  Save-Screen 'debug-screen'
  throw
} finally {
  # Whatever happened above, nothing of it is left for the checks after: no editor, no installer
  # or uninstaller window, and nothing installed.
  Get-Process tamma-flow-editor -ErrorAction SilentlyContinue | Stop-Process -Force
  Get-Process | Where-Object { $_.MainWindowTitle -like '*Tamma Flow Editor*' } | Stop-Process -Force -ErrorAction SilentlyContinue
  # One that ends between the two commands is an error that SilentlyContinue does not catch.
  try { Get-Process msedgewebview2 -ErrorAction SilentlyContinue | Wait-Process -Timeout 20 -ErrorAction SilentlyContinue } catch { }
  $left = Join-Path $env:LOCALAPPDATA 'Tamma Flow Editor\uninstall.exe'
  if (Test-Path $left) {
    Start-Process $left -ArgumentList '/S', '/DELETEAPPDATA' -Wait
    # The uninstaller runs again from a copy of itself: its files go after it returns.
    for ($i = 0; $i -lt 60 -and (Test-Path $left); $i++) { Start-Sleep -Seconds 1 }
  }
}
