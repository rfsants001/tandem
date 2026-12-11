import { isIPv4 } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { z } from 'zod';

export const Mode = z.enum(['lan', 'zerotier', 'tailscale']);
export type Mode = z.infer<typeof Mode>;
export type Route = { name: string; address: string; netmask: string };
type Interfaces = Record<string, NetworkInterfaceInfo[] | undefined>;

function numeric(address: string) {
  return address.split('.').reduce((value, part) => ((value << 8) | Number(part)) >>> 0, 0);
}

function privateLan(address: string) {
  const [a, b] = address.split('.').map(Number);
  return a === 10 || a === 172 && b! >= 16 && b! <= 31 || a === 192 && b === 168;
}

function provider(name: string) {
  if (/tailscale/i.test(name)) return 'tailscale';
  if (/zero.?tier/i.test(name)) return 'zerotier';
  return 'lan';
}

export function detectRoutes(mode: Mode, interfaces: Interfaces = networkInterfaces()): Route[] {
  return Object.entries(interfaces).flatMap(([name, entries]) => {
    if (provider(name) !== mode) return [];
    return (entries ?? []).flatMap(({ address, netmask, family, internal }) => {
      if (internal || family !== 'IPv4' || !isIPv4(address) || !isIPv4(netmask) || netmask === '0.0.0.0'
        || (mode === 'lan' && !privateLan(address))) return [];
      return [{ name, address, netmask }];
    });
  });
}

export function validPeer(mode: Mode, route: Route, remote: string) {
  if (!isIPv4(remote) || remote === route.address) return false;
  const peer = numeric(remote);
  const mask = numeric(route.netmask);
  if (mode === 'tailscale') return (peer >>> 22) === (numeric('100.64.0.0') >>> 22);
  return (peer & mask) === (numeric(route.address) & mask);
}
