import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { credential } from './sources.js';

// The publisher supplies the slug at build time after Nexus registration.
declare const __NEXUS_APPLICATION__: string;
export const registration = typeof __NEXUS_APPLICATION__ === 'string' ? __NEXUS_APPLICATION__ : '';

const reply = z.object({
  success: z.literal(true),
  data: z.union([z.object({ api_key: credential }), z.object({ connection_token: z.string().min(1).max(2048) })]),
});

export function nexusLogin(open: (url: string) => Promise<void>, slug = registration,
  connect: (url: string) => WebSocket = url => new WebSocket(url)) {
  if (!/^[a-z0-9_-]{1,64}$/.test(slug)) throw new Error('Login ainda não registrado. Use a confirmação no site.');
  const id = randomUUID();
  return new Promise<string>((resolve, reject) => {
    const socket = connect('wss://sso.nexusmods.com');
    let ready = false, complete = false;
    const finish = (key?: string) => {
      if (complete) return;
      complete = true;
      clearTimeout(timer);
      socket.close();
      if (key) resolve(key);
      else reject(new Error('Autorização do Nexus cancelada ou expirada. O download manual continua disponível.'));
    };
    const timer = setTimeout(() => finish(), 120000);
    socket.onopen = () => socket.send(JSON.stringify({id, token: null, protocol: 2}));
    socket.onerror = socket.onclose = () => finish();
    socket.onmessage = ({data}) => {
      if (complete) return;
      try {
        if (typeof data !== 'string' || data.length > 4096) return finish();
        const result = reply.parse(JSON.parse(data)).data;
        if ('api_key' in result) return finish(ready ? result.api_key : undefined);
        if (ready) return finish();
        ready = true;
        void open('https://www.nexusmods.com/sso?id=' + id + '&application=' + slug).catch(() => finish());
      } catch { finish(); }
    };
  });
}
