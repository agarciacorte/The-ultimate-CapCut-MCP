import { execFile, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const windowsPath = value => typeof value === 'string' && path.win32.normalize(value).toLowerCase();

// Capture a kernel process handle for each validated identity before stopping
// anything. Handles keep this scoped to the original process if a PID is reused.
const processScript = String.raw`
$ErrorActionPreference = 'Stop'
$requested = $env:CAPCUT_MCP_BATCH_PROCESSES
if (-not $requested) {
    $snapshot = @(Get-CimInstance Win32_Process -Filter "Name='CapCut.exe'")
    $rows = @(foreach ($row in $snapshot) {
        $proc = Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue
        if ($null -eq $proc) { continue }
        try {
            [pscustomobject]@{
                id = $proc.Id
                parentId = $row.ParentProcessId
                started = [string]$proc.StartTime.ToFileTimeUtc()
                executable = $row.ExecutablePath
                hasWindow = $proc.MainWindowHandle.ToInt64() -ne 0
            }
        } catch {
            if (-not $proc.HasExited) { throw }
        }
    })
    ConvertTo-Json -InputObject $rows -Compress
    exit
}
$expected = ConvertFrom-Json -InputObject $requested
$selected = [Collections.Generic.List[System.Diagnostics.Process]]::new()
try {
    foreach ($row in $expected) {
        $proc = Get-Process -Id $row.id -ErrorAction SilentlyContinue
        if ($null -eq $proc) { continue }
        try {
            $null = $proc.Handle
            $proc.Refresh()
            if ($proc.HasExited) { continue }
            if (($proc.Path -ine $row.executable) -or ([string]$proc.StartTime.ToFileTimeUtc() -ne $row.started)) {
                throw 'Process identity changed.'
            }
            if ($proc.MainWindowHandle.ToInt64() -ne 0) {
                throw 'An owned CapCut process has an open window.'
            }
            $selected.Add($proc)
        } catch {
            if (-not $proc.HasExited) { throw }
        }
    }
    foreach ($proc in $selected) {
        try { if (-not $proc.HasExited) { $proc.Kill() } }
        catch { if (-not $proc.HasExited) { throw } }
    }
    foreach ($proc in $selected) {
        if (-not $proc.WaitForExit(2500)) { throw 'CapCut process did not exit.' }
    }
    [pscustomobject]@{ stopped = $selected.Count } | ConvertTo-Json -Compress
} finally {
    foreach ($proc in $selected) { $proc.Dispose() }
}
`;

function sameIdentity(row, root) {
  return row.id === root.id && row.started === root.started &&
    windowsPath(row.executable) === windowsPath(root.executable);
}

export function ownedTree(snapshot, root) {
  const owner = snapshot.find(row => sameIdentity(row, root));
  if (!owner || !windowsPath(owner.executable)) throw new Error('BATCH_NOT_OWNED: the recorded CapCut process is gone.');
  const known = new Map([[owner.id, owner]]);
  // CapCut's workers can start after the root. Any unrelated instance, or
  // unknown executable identity, blocks the operation instead of being killed.
  for (const row of [...snapshot].sort((a, b) => {
    const left = BigInt(a.started), right = BigInt(b.started);
    return left < right ? -1 : left > right ? 1 : 0;
  })) {
    if (row.id === owner.id) continue;
    const parent = known.get(row.parentId);
    if (parent && BigInt(row.started) >= BigInt(parent.started) &&
        windowsPath(row.executable) === windowsPath(owner.executable)) known.set(row.id, row);
  }
  if (known.size !== snapshot.length) {
    throw new Error('BATCH_NOT_EXCLUSIVE: at least one CapCut process is outside this batch.');
  }
  if ([...known.values()].some(row => row.hasWindow)) {
    throw new Error('BATCH_WINDOW_OPEN: save edits and close the CapCut window before restarting.');
  }
  return [...known.values()];
}

async function processInfo(expected) {
  const executable = path.join(process.env.SystemRoot || 'C:/Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = Buffer.from(processScript, 'utf16le').toString('base64');
  const { stdout, stderr } = await exec(executable,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
      timeout: 15_000, windowsHide: true, maxBuffer: 256 * 1024,
      env: { ...process.env, CAPCUT_MCP_BATCH_PROCESSES: expected ? JSON.stringify(expected) : '' },
    }).catch(error => {
    const message = String(error.stderr ?? '').slice(0, 1500);
    if (message.includes('has an open window')) throw new Error('BATCH_WINDOW_OPEN: close the interactive CapCut window first.');
    throw new Error('BATCH_PROCESS_CHECK_FAILED: could not verify or stop the owned CapCut session.', { cause: error });
  });
  if (!stdout.trim()) {
    if (stderr.trim()) throw new Error('BATCH_PROCESS_CHECK_FAILED: no process snapshot returned.');
    return expected ? { stopped: 0 } : [];
  }
  return JSON.parse(stdout);
}

export async function launchCapCut(exe) {
  await access(exe);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [], { windowsHide: true, detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child.pid);
    });
  });
}

export class BatchSession {
  constructor(executable) {
    this.executable = executable;
    this.owner = null;
  }

  async start() {
    const snapshot = await processInfo();
    if (this.owner && snapshot.some(row => sameIdentity(row, this.owner))) {
      return { launched: false, batch_owned: true };
    }
    if (snapshot.length) {
      throw new Error('BATCH_CAPCUT_ALREADY_RUNNING: close existing CapCut processes before starting a dedicated batch.');
    }
    this.owner = null;
    const processId = await launchCapCut(this.executable);
    for (let attempt = 0; attempt < 8; attempt++) {
      const row = (await processInfo()).find(item => item.id === processId &&
        windowsPath(item.executable) === windowsPath(this.executable));
      if (row) {
        this.owner = row;
        return { launched: true, batch_owned: true };
      }
      await delay(250);
    }
    throw new Error('BATCH_NOT_OWNED: CapCut startup could not be verified.');
  }

  async stop() {
    if (!this.owner) throw new Error('BATCH_NOT_OWNED: this server did not start a dedicated CapCut session.');
    const snapshot = await processInfo();
    if (snapshot.length === 0) {
      this.owner = null;
      return { stopped: 0 };
    }
    const expected = ownedTree(snapshot, this.owner);
    const result = await processInfo(expected);
    for (let attempt = 0; attempt < 8; attempt++) {
      if ((await processInfo()).length === 0) {
        this.owner = null;
        return result;
      }
      await delay(250);
    }
    throw new Error('BATCH_PROCESSES_REMAIN: another CapCut instance is running or a worker did not exit.');
  }
}
