# Starts the helper that lets the agent see and control other apps' windows (see PulpoControl.cs).
# The app runs it with the built-in Windows PowerShell:
#   powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File host.ps1
# It only compiles the C# beside it and hands over; standard output belongs to the protocol, so
# nothing here may write to it.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
try {
  $sources = [System.IO.Directory]::GetFiles($PSScriptRoot, '*.cs')
  [Array]::Sort($sources, [System.StringComparer]::OrdinalIgnoreCase)
  $refs = @(
    'System.Drawing', 'System.Web.Extensions', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'
  )
  $loaded = $false
  if ($env:LOCALAPPDATA) {
    try {
      $sha = [System.Security.Cryptography.SHA256]::Create()
      try {
        $utf8 = [System.Text.Encoding]::UTF8
        foreach ($source in $sources) {
          $nameBytes = $utf8.GetBytes([System.IO.Path]::GetFileName($source) + "`n")
          [void]$sha.TransformBlock($nameBytes, 0, $nameBytes.Length, $null, 0)
          $fileBytes = [System.IO.File]::ReadAllBytes($source)
          [void]$sha.TransformBlock($fileBytes, 0, $fileBytes.Length, $null, 0)
        }
        [void]$sha.TransformFinalBlock([byte[]]@(), 0, 0)
        $hash = ([System.BitConverter]::ToString($sha.Hash) -replace '-', '').ToLowerInvariant()
      } finally {
        $sha.Dispose()
      }
      $cacheDir = [System.IO.Path]::Combine($env:LOCALAPPDATA, 'Pulpo')
      $cachedDll = [System.IO.Path]::Combine($cacheDir, "pulpo-control-$hash.dll")
      if ([System.IO.File]::Exists($cachedDll)) {
        try {
          [void][System.Reflection.Assembly]::LoadFrom($cachedDll)
          $loaded = $true
        } catch {
          $loaded = $false
        }
      }
      if (-not $loaded) {
        [void][System.IO.Directory]::CreateDirectory($cacheDir)
        $tempDll = [System.IO.Path]::Combine($cacheDir, "pulpo-control-$hash.$PID.tmp.dll")
        try {
          Add-Type -Path $sources -IgnoreWarnings -ReferencedAssemblies $refs -OutputAssembly $tempDll | Out-Null
          if (-not [System.IO.File]::Exists($cachedDll)) {
            try {
              [System.IO.File]::Move($tempDll, $cachedDll)
            } catch {
              if (-not [System.IO.File]::Exists($cachedDll)) { throw }
            }
          }
          [void][System.Reflection.Assembly]::LoadFrom($cachedDll)
          $loaded = $true
        } finally {
          if ([System.IO.File]::Exists($tempDll)) {
            try { [System.IO.File]::Delete($tempDll) } catch {}
          }
        }
      }
    } catch {
      $loaded = $false
    }
  }
  if (-not $loaded) {
    Add-Type -Path $sources -IgnoreWarnings -ReferencedAssemblies $refs | Out-Null
  }
} catch {
  [Console]::Error.WriteLine("pulpo-control: the helper did not compile: $_")
  exit 2
}
exit [Pulpo.Control.Host]::Run()
