import { execFile } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const run = promisify(execFile);
const windowsNetwork = z.object({
  interfaces: z.array(z.object({
    name: z.string(),
    description: z.string(),
    addresses: z.array(z.object({ address: z.string(), netmask: z.string() })),
  })),
  running: z.array(z.string()),
});
const memberships = z.array(z.object({ status: z.string(), assignedAddresses: z.array(z.string()) }));
export type WindowsNetwork = z.infer<typeof windowsNetwork> & { zeroTierNetworks?: z.infer<typeof memberships> };

const inspectNetwork = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '$adapters = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()',
  '$interfaces = @(foreach ($adapter in $adapters) {',
  '  if ($adapter.NetworkInterfaceType -eq "Loopback") { continue }',
  '  $addresses = @(if ($adapter.OperationalStatus -eq "Up") {',
  '    foreach ($ip in $adapter.GetIPProperties().UnicastAddresses) {',
  '      if ($ip.Address.AddressFamily -eq "InterNetwork" -and $ip.IPv4Mask) {',
  '        @{ address = $ip.Address.ToString(); netmask = $ip.IPv4Mask.ToString() }',
  '      }',
  '    }',
  '  })',
  '  @{ name = $adapter.Name; description = $adapter.Description; addresses = $addresses }',
  '})',
  '$running = @(Get-Service -Name "ZeroTierOneService","Tailscale" -ErrorAction SilentlyContinue |',
  '  Where-Object Status -eq "Running" | ForEach-Object Name)',
  'ConvertTo-Json -InputObject @{ interfaces = $interfaces; running = $running } -Depth 6 -Compress',
].join('\n');

export async function readWindowsNetwork(): Promise<WindowsNetwork | undefined> {
  const { SystemRoot: systemRoot, ProgramData: programData } = process.env;
  if (process.platform !== 'win32' || !systemRoot || !isAbsolute(systemRoot)) return undefined;
  const options = { windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024 };
  const powerShell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(inspectNetwork, 'utf16le').toString('base64');
  try {
    const { stdout } = await run(powerShell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], options);
    const snapshot: WindowsNetwork = windowsNetwork.parse(JSON.parse(stdout));
    if (snapshot.running.includes('ZeroTierOneService') && programData && isAbsolute(programData)) {
      const cli = join(programData, 'ZeroTier', 'One', 'zerotier-one_x64.exe');
      try {
        const result = await run(cli, ['-q', '-j', 'listnetworks'], options);
        snapshot.zeroTierNetworks = memberships.parse(JSON.parse(result.stdout));
      } catch {
        // Adapter detection still works if the local ZeroTier CLI cannot read its service.
      }
    }
    return snapshot;
  } catch {
    return undefined;
  }
}

export function assignedZeroTierAddresses(snapshot?: WindowsNetwork) {
  return new Set((snapshot?.zeroTierNetworks ?? [])
    .filter(({ status }) => status === 'OK')
    .flatMap(({ assignedAddresses }) => assignedAddresses.map((address) => address.split('/')[0]!))
    .filter(isIPv4));
}
