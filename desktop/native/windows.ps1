param([string]$Action, [string]$Payload = '')
$ErrorActionPreference = 'Stop'
# Redirected output defaults to the OEM code page, which corrupts titles and can break the JSON.
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class AppleWindows {
  public delegate bool Callback(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Callback c, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder b, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern uint GetConsoleTitle(StringBuilder b, uint n);
  // Reads the title of the console a process runs in; null when it has none or is off limits.
  public static string ConsoleTitle(uint pid) {
    SetConsoleCtrlHandler(IntPtr.Zero, true); // Ctrl+C typed there must not end this helper.
    FreeConsole();
    if (!AttachConsole(pid)) return null;
    var title = new StringBuilder(4096);
    GetConsoleTitle(title, 4096);
    FreeConsole();
    return title.ToString().Trim();
  }
  // Windows ignores focus requests from background processes unless they share the active window's input queue.
  public static void ForceForeground(IntPtr h) {
    uint unused, mine = GetCurrentThreadId(), theirs = GetWindowThreadProcessId(GetForegroundWindow(), out unused);
    bool attached = theirs != 0 && theirs != mine && AttachThreadInput(mine, theirs, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); }
    finally { if (attached) AttachThreadInput(mine, theirs, false); }
  }
  // Consoles do not share that queue. An empty mouse event makes this process the last one with
  // input, which Windows also accepts.
  public static void ClaimForeground(IntPtr h) {
    SendInput(1, new INPUT[1], Marshal.SizeOf(typeof(INPUT)));
    SetForegroundWindow(h);
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEY { public ushort vk, scan; public uint flags, time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSE { public int x,y; public uint data,flags,time; public UIntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public KEY key; [FieldOffset(0)] public MOUSE mouse; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION data; }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  public static void Key(IntPtr target, ushort code, bool unicode) {
    // Checked per keystroke: a window that takes focus mid-message must not receive the rest.
    if (GetForegroundWindow() != target) throw new Exception("Focus changed; stopped typing");
    var inputs = new INPUT[2];
    for (int i=0;i<2;i++) { inputs[i].type=1; inputs[i].data.key.vk=unicode?(ushort)0:code; inputs[i].data.key.scan=unicode?code:(ushort)0; inputs[i].data.key.flags=(unicode?4u:0u)|(i==1?2u:0u); }
    if (SendInput(2,inputs,Marshal.SizeOf(typeof(INPUT))) != 2) throw new Exception("Windows blocked input delivery");
  }
}
'@
$consoles = @('powershell', 'pwsh', 'cmd', 'mintty', 'alacritty', 'wezterm-gui', 'conhost')
$script:processes = $null
$script:agents = $null
function Get-Children([uint32]$ProcessId) { @($script:processes[$ProcessId] | Where-Object { $_ }) }
function Read-Processes {
  if ($null -ne $script:processes) { return }
  $script:processes = @{}
  foreach ($item in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine) {
    $parent = [uint32]$item.ParentProcessId
    if (!$script:processes.ContainsKey($parent)) { $script:processes[$parent] = New-Object Collections.ArrayList }
    [void]$script:processes[$parent].Add($item)
  }
}
function Get-AgentName($Item) {
  $name = ([string]$Item.Name).ToLowerInvariant()
  if ($name -match '^(claude|codex|gemini|agy|antigravity)\.exe$') { return $Matches[1] }
  if ($name -eq 'node.exe' -and [string]$Item.CommandLine -match '[\\/](claude|codex|gemini)(-code|-cli)?[\\/]') { return $Matches[1].ToLowerInvariant() }
  return $null
}
function Get-Descendants([uint32]$ProcessId) {
  $seen = New-Object 'Collections.Generic.HashSet[uint32]'
  $queue = New-Object Collections.Queue
  foreach ($child in Get-Children $ProcessId) { $queue.Enqueue($child) }
  while ($queue.Count) {
    $item = $queue.Dequeue()
    if (!$seen.Add([uint32]$item.ProcessId)) { continue }
    $item
    foreach ($child in Get-Children ([uint32]$item.ProcessId)) { $queue.Enqueue($child) }
  }
}
# Agents animate a status symbol before their title, so compare titles without it.
function Get-StableTitle([string]$Title) { ($Title -replace '^[^\p{L}\p{N}]+', '').Trim() }
# Windows Terminal runs every window and tab in one process, and consoles opened from the Start menu
# are not even its children, so processes cannot be tied to windows directly. A window does show the
# title of its active tab's console, so find the agents whose own console has that title.
function Find-ByConsoleTitle([string]$Title) {
  $all = @($script:processes.Values | ForEach-Object { $_ })
  $byId = @{}
  foreach ($item in $all) { $byId[[uint32]$item.ProcessId] = $item }
  if ($null -eq $script:agents) {
    $script:agents = @(foreach ($item in $all) {
      $name = Get-AgentName $item
      if ($name) { @{ name = $name; item = $item; title = Get-StableTitle ([AppleWindows]::ConsoleTitle([uint32]$item.ProcessId)) } }
    })
  }
  $Title = Get-StableTitle $Title
  if (!$Title) { return $null }
  $names = @($script:agents | Where-Object { $_.title -eq $Title } | ForEach-Object { $_.name } | Select-Object -Unique)
  if ($names.Count -ne 1) { return $null }
  # A plain shell with the same title could be the one on screen, so do not guess.
  $hosts = New-Object 'Collections.Generic.HashSet[uint32]'
  foreach ($agent in $script:agents) {
    $parent = $byId[[uint32]$agent.item.ParentProcessId]
    while ($parent -and $hosts.Add([uint32]$parent.ProcessId)) { $parent = $byId[[uint32]$parent.ParentProcessId] }
  }
  foreach ($item in $all) {
    if ([string]$item.Name -notmatch '^(cmd|powershell|pwsh|bash|wsl|nu)\.exe$' -or $hosts.Contains([uint32]$item.ProcessId)) { continue }
    if ($item.ProcessId -ne $PID -and (Get-StableTitle ([AppleWindows]::ConsoleTitle([uint32]$item.ProcessId))) -eq $Title) { return $null }
  }
  return $names[0]
}
# Agents often replace the window title with a task or folder name, so look for their processes too.
function Get-TerminalAgent([uint32]$ProcessId, [string]$Class, [string]$Title) {
  if ($consoles -contains $Class) {
    Read-Processes
    $names = @(Get-Descendants $ProcessId | ForEach-Object { Get-AgentName $_ } | Where-Object { $_ } | Select-Object -Unique)
    if ($names.Count -eq 1) { return $names[0] }
  } elseif ($Class -eq 'windowsterminal' -and $Title.Trim()) {
    Read-Processes
    return Find-ByConsoleTitle $Title
  }
  return $null
}
function Get-WindowRecord([IntPtr]$Handle) {
  [uint32]$processId = 0
  [void][AppleWindows]::GetWindowThreadProcessId($Handle, [ref]$processId)
  $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
  if (!$process) { return $null }
  $title = New-Object Text.StringBuilder 4096
  [void][AppleWindows]::GetWindowText($Handle, $title, 4096)
  # A process can exit between these lookups, leaving its name empty.
  $class = ([string]$process.ProcessName).ToLowerInvariant()
  if (!$class) { return $null }
  $record = @{ address = $Handle.ToInt64().ToString(); pid = $processId; class = $class; title = $title.ToString(); mapped = $true }
  if ($title.Length) { $record.agent = Get-TerminalAgent $processId $class $title.ToString() }
  return $record
}
function Set-Focus([IntPtr]$Handle) {
  if ([AppleWindows]::IsIconic($Handle)) { [void][AppleWindows]::ShowWindow($Handle, 9) }
  [void][AppleWindows]::SetForegroundWindow($Handle)
  if ([AppleWindows]::GetForegroundWindow() -ne $Handle) { [AppleWindows]::ForceForeground($Handle) }
  # Activation is asynchronous; report success only once Windows agrees.
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    if ([AppleWindows]::GetForegroundWindow() -eq $Handle) { return }
    if ($attempt -eq 5) { [AppleWindows]::ClaimForeground($Handle) }
    Start-Sleep -Milliseconds 15
  }
  throw 'Windows could not focus the selected terminal'
}
function Get-WindowRecords {
  $records = New-Object 'System.Collections.Generic.List[object]'
  $callback = [AppleWindows+Callback]{ param($handle, $unused)
    if ([AppleWindows]::IsWindowVisible($handle)) { $record = Get-WindowRecord $handle; if ($record) { $records.Add($record) } }
    return $true
  }
  [void][AppleWindows]::EnumWindows($callback, [IntPtr]::Zero)
  return $records.ToArray()
}
# Brings the window and tab that a process runs in to the front; false when that is unclear.
function Open-Chat([uint32]$ProcessId) {
  Read-Processes
  $byId = @{}
  foreach ($item in $script:processes.Values | ForEach-Object { $_ }) { $byId[[uint32]$item.ProcessId] = $item }
  $line = New-Object Collections.ArrayList
  $seen = New-Object 'Collections.Generic.HashSet[uint32]'
  for ($item = $byId[$ProcessId]; $item -and $seen.Add([uint32]$item.ProcessId); $item = $byId[[uint32]$item.ParentProcessId]) { [void]$line.Add($item) }
  $windows = @(Get-WindowRecords)
  $terminals = @($windows | Where-Object { $_.class -eq 'windowsterminal' })
  # Explorer starts most programs, but its windows are folders and the taskbar.
  foreach ($item in $line) {
    if ($item.Name -match '^(explorer|WindowsTerminal)\.exe$') { break }
    $window = $windows | Where-Object { $_.pid -eq $item.ProcessId -and $_.title } | Select-Object -First 1
    if ($window) { Set-Focus ([IntPtr][long]$window.address); return $true }
  }
  # All Windows Terminal tabs share one process, so look for the tab with the agent's title.
  $agent = $line | Where-Object { Get-AgentName $_ } | Select-Object -First 1
  if (!$agent -or !$terminals) { return $false }
  $title = Get-StableTitle ([AppleWindows]::ConsoleTitle([uint32]$agent.ProcessId))
  if (!$title) { return $false }
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $isTab = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ControlTypeProperty), ([Windows.Automation.ControlType]::TabItem)
  $found = @(foreach ($window in $terminals) {
    $root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$window.address)
    foreach ($tab in $root.FindAll([Windows.Automation.TreeScope]::Descendants, $isTab)) {
      if ((Get-StableTitle $tab.Current.Name) -eq $title) { @{ window = $window; tab = $tab } }
    }
  })
  if ($found.Count -ne 1) { return $false }
  $found[0].tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
  Set-Focus ([IntPtr][long]$found[0].window.address)
  return $true
}
function Invoke-Delivery([string]$Action, [string]$Value) {
  $script:processes = $null
  $script:agents = $null
  switch ($Action) {
    'active' { Get-WindowRecord ([AppleWindows]::GetForegroundWindow()) | ConvertTo-Json -Compress }
    'list' {
      ConvertTo-Json -InputObject @(Get-WindowRecords) -Compress
    }
    'open' { Open-Chat ([uint32]($Value | ConvertFrom-Json).pid) }
    'focus' {
      Set-Focus ([IntPtr][long]($Value | ConvertFrom-Json).address)
    }
    'type' {
      $request = $Value | ConvertFrom-Json
      foreach ($character in $request.text.ToCharArray()) { [AppleWindows]::Key([IntPtr][long]$request.address, [uint16]$character, $true) }
    }
    'enter' { [AppleWindows]::Key([IntPtr][long]($Value | ConvertFrom-Json).address, 13, $false) }
    default { throw 'Unknown delivery action' }
  }
}
function ConvertFrom-Payload([string]$Encoded) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Encoded)) }
if ($Action -ne 'serve') {
  Invoke-Delivery $Action (ConvertFrom-Payload $Payload)
  exit
}
# Starting PowerShell and compiling the types above takes over a second, so the desktop keeps one
# helper open. Requests are "id action base64" lines; closing stdin ends the helper.
$reader = New-Object IO.StreamReader ([Console]::OpenStandardInput()), ([Text.Encoding]::UTF8)
while ($null -ne ($line = $reader.ReadLine())) {
  $id, $name, $data = $line.Split(' ')
  try { $reply = @{ id = [int]$id; value = [string](Invoke-Delivery $name (ConvertFrom-Payload $data)) } }
  catch { $reply = @{ id = [int]$id; error = $_.Exception.GetBaseException().Message } }
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $reply -Compress))
  [Console]::Out.Flush()
}
