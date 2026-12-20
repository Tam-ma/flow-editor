# Pictures of the Windows installer's pages, as a person sees them: it is run with its windows,
# each page is pictured, and Enter takes the default button to the next. Then the uninstaller,
# the same way. Writes release-windows-*.png into $Out.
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

function Find-Window([string] $Title, [int] $Seconds = 60) {
  for ($i = 0; $i -lt $Seconds * 4; $i++) {
    $h = [Win]::FindWindow($null, $Title)
    if ($h -ne [IntPtr]::Zero) { return $h }
    Start-Sleep -Milliseconds 250
  }
  throw "no window '$Title'"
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

$title = 'Tamma Flow Editor Setup'
$p = Start-Process $Setup -PassThru
$w = Find-Window $title
Save-Window $w 'installer-welcome'
Next-Page $w
Save-Window $w 'installer-folder'
Next-Page $w
Save-Window $w 'installer-shortcuts'
Next-Page $w
# The files go fast: the page while they do is pictured at once.
Save-Window $w 'installer-progress'
for ($i = 0; $i -lt 120 -and -not (Test-Path (Join-Path $env:LOCALAPPDATA 'Tamma Flow Editor\uninstall.exe')); $i++) {
  Start-Sleep -Milliseconds 500
}
Start-Sleep -Seconds 2
Save-Window $w 'installer-finish'
# Finish, without starting the editor: Run is the first box, ticked.
[Win]::SetForegroundWindow($w) | Out-Null
[System.Windows.Forms.SendKeys]::SendWait(' ')
Start-Sleep -Milliseconds 300
Save-Window $w 'installer-finish-choices'
Next-Page $w
$p.WaitForExit(30000) | Out-Null

$uninstall = Join-Path $env:LOCALAPPDATA 'Tamma Flow Editor\uninstall.exe'
Start-Process $uninstall | Out-Null
$u = Find-Window 'Tamma Flow Editor Uninstall'
Save-Window $u 'uninstaller-confirm'
Next-Page $u
Save-Window $u 'uninstaller-progress'
Start-Sleep -Seconds 4
Save-Window $u 'uninstaller-finish'
Next-Page $u
