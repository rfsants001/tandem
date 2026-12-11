import { isIPv4 } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { z } from 'zod';
import { assignedZeroTierAddresses, readWindowsNetwork, type WindowsNetwork } from './windows-network.js';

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

function provider(name: string): Mode {
  if (/tailscale/i.test(name)) return 'tailscale';
  if (/zero[\s_-]*tier/i.test(name)) return 'zerotier';
  return 'lan';
}

function usable(mode: Mode, { address, netmask }: Route) {
  return isIPv4(address) && isIPv4(netmask) && netmask !== '0.0.0.0'
    && !/^(?:0\.|127\.|169\.254\.|(?:22[4-9]|23[0-9]|24[0-9]|25[0-5])\.)/.test(address)
    && (mode !== 'lan' || privateLan(address));
}

export function detectRoutes(mode: Mode, interfaces: Interfaces = networkInterfaces(), windows?: WindowsNetwork): Route[] {
  const assigned = assignedZeroTierAddresses(windows);
  const adapters = new Map(windows?.interfaces.map((adapter) => [adapter.name.toLowerCase(), adapter]));
  const byAddress = new Map<string, Route>();
  function collect(name: string, description: string, address: string, netmask: string) {
    const identified = provider(name + ' ' + description);
    const actual = identified === 'lan' && assigned.has(address) ? 'zerotier' : identified;
    const route = { name, address, netmask };
    if (actual === mode && usable(mode, route)) byAddress.set(address, route);
  }
  for (const [name, entries] of Object.entries(interfaces)) {
    const description = adapters.get(name.toLowerCase())?.description ?? '';
    for (const { family, internal, address, netmask } of entries ?? []) {
      if (!internal && family === 'IPv4') collect(name, description, address, netmask);
    }
  }
  for (const { name, description, addresses } of windows?.interfaces ?? []) {
    for (const { address, netmask } of addresses) collect(name, description, address, netmask);
  }
  return [...byAddress.values()];
}

export function createRouteFinder(windowsNetwork = readWindowsNetwork, interfaces = networkInterfaces) {
  let cached: WindowsNetwork | undefined;
  let refreshAt = 0;
  let pending: Promise<void> | undefined;
  return async (refresh = false) => {
    if (!pending && (refresh || Date.now() >= refreshAt)) {
      pending = windowsNetwork().then((result) => {
        cached = result;
        refreshAt = Date.now() + 8000;
      }).finally(() => { pending = undefined; });
    }
    await pending;
    const adapters = interfaces();
    const available = Mode.options.flatMap((mode) => detectRoutes(mode, adapters, cached).map((route) => ({ ...route, mode })));
    const networks = cached?.zeroTierNetworks;
    const zeroTierIssue = available.some(({ mode }) => mode === 'zerotier') ? undefined
      : networks?.length === 0 ? 'not-joined'
        : networks?.some(({ status }) => status === 'ACCESS_DENIED') ? 'access-denied'
          : networks?.some(({ status }) => status === 'PORT_ERROR') ? 'port-error'
            : cached?.running.includes('ZeroTierOneService') ? 'no-ipv4' : undefined;
    return { available, zeroTierIssue };
  };
}

export function validPeer(mode: Mode, route: Route, remote: string) {
  if (!usable(mode, { ...route, address: remote }) || remote === route.address) return false;
  const peer = numeric(remote);
  const mask = numeric(route.netmask);
  if (mode === 'tailscale') return (peer >>> 22) === (numeric('100.64.0.0') >>> 22);
  return (peer & mask) === (numeric(route.address) & mask);
}
