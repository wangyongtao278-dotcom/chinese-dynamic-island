param([uint32]$SelfPid = 0)

# 强制标准输出为 UTF-8，彻底解决中文歌名/歌手乱码
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FgWatcher {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
}
"@

# 初始化 Windows SMTC 媒体会话监听（真实感知 QQ音乐 / 浏览器 / VLC 播放状态与歌名）
$smtcReady = $false
$mediaMgr = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  function AwaitWinRT($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(1200) | Out-Null
    if ($netTask.IsCompleted) { return $netTask.Result }
    return $null
  }
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
  $mediaMgr = AwaitWinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  if ($mediaMgr) { $smtcReady = $true }
} catch {
  $smtcReady = $false
}

$desktopClasses = @(
  "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
  "NotifyIconOverflowWindow", "Windows.UI.Core.CoreWindow", "ForegroundStaging"
)

$lastFg = ""
$lastMedia = ""
$tick = 0
$sw = [FgWatcher]::GetSystemMetrics(0)
$sh = [FgWatcher]::GetSystemMetrics(1)

while ($true) {
  # 1. 前台全屏/最大化检测
  $h = [FgWatcher]::GetForegroundWindow()
  $fgState = "NORMAL"
  if ($h -ne [IntPtr]::Zero -and [FgWatcher]::IsWindowVisible($h) -and (-not [FgWatcher]::IsIconic($h))) {
    $sb = New-Object System.Text.StringBuilder 256
    [FgWatcher]::GetClassName($h, $sb, 256) | Out-Null
    $cls = $sb.ToString()
    [uint32]$winPid = 0
    [FgWatcher]::GetWindowThreadProcessId($h, [ref]$winPid) | Out-Null

    if ($winPid -eq $SelfPid) {
      $fgState = "SELF"
    } elseif ($desktopClasses -notcontains $cls) {
      $r = New-Object FgWatcher+RECT
      if ([FgWatcher]::GetWindowRect($h, [ref]$r)) {
        $rw = $r.Right - $r.Left
        $rh = $r.Bottom - $r.Top
        $zoomed = [FgWatcher]::IsZoomed($h)
        if ($zoomed -or ($rw -ge ($sw - 24) -and $rh -ge ($sh - 80))) {
          $fgState = "FULL"
        }
      }
    }
  }

  if ($fgState -ne $lastFg) {
    $lastFg = $fgState
    [Console]::Out.WriteLine("FG|" + $fgState)
    [Console]::Out.Flush()
  }

  # 2. 每 3 轮（约 1.2 秒）检测一次系统真实媒体播放状态与播放进度秒数
  if ($smtcReady -and ($tick % 3 -eq 0)) {
    $mediaLine = "MEDIA|Stopped|||0|0"
    try {
      # 定期刷新 SessionManager，避免 WinRT 长运行缓存旧状态
      if ($tick % 15 -eq 0) {
        $freshMgr = AwaitWinRT ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
        if ($freshMgr) { $mediaMgr = $freshMgr }
      }
      # 优先取正在 Playing 的会话，其次取 CurrentSession
      $sess = $null
      foreach ($s in $mediaMgr.GetSessions()) {
        if ($s.GetPlaybackInfo().PlaybackStatus.ToString() -eq "Playing") { $sess = $s; break }
      }
      if (-not $sess) { $sess = $mediaMgr.GetCurrentSession() }

      if ($sess) {
        $pb = $sess.GetPlaybackInfo().PlaybackStatus.ToString()
        $props = AwaitWinRT ($sess.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $tl = $sess.GetTimelineProperties()
        $pos = 0
        $dur = 0
        if ($tl) {
          $basePos = $tl.Position.TotalSeconds
          $dur = [Math]::Round($tl.EndTime.TotalSeconds, 1)
          if ($pb -eq "Playing" -and $tl.LastUpdatedTime.Year -gt 2000) {
            $delta = ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds
            if ($delta -ge 0 -and $delta -lt 600) { $basePos += $delta }
          }
          $pos = [Math]::Round($basePos, 2)
        }
        $t = ""
        $a = ""
        if ($props) {
          $t = ($props.Title -replace "[\r\n\|]", " ").Trim()
          $a = ($props.Artist -replace "[\r\n\|]", " ").Trim()
        }
        $mediaLine = "MEDIA|$pb|$t|$a|$pos|$dur"
      }
    } catch {}

    if ($mediaLine -ne $lastMedia) {
      $lastMedia = $mediaLine
      [Console]::Out.WriteLine($mediaLine)
      [Console]::Out.Flush()
    }
  }

  $tick++
  Start-Sleep -Milliseconds 400
}
