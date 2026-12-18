import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';

async function dotnet(...args) {
  const { stdout } = await promisify(execFile)('dotnet', args, { windowsHide: true, timeout: 120000 });
  process.stdout.write(stdout);
}
function port() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const selected = String(server.address().port);
      server.close(() => resolve(selected));
    });
  });
}
await dotnet('run', '--project', 'adapters/shared/tests/SessionHud.Tests.csproj');
const project = 'adapters/unity/mono-pose/tests/PoseLink.Tests.csproj';
await dotnet('build', project);
const run = (role, address) => dotnet('run', '--project', project, '--no-build', '--', role, address);
const access = await port();
const pairs = await Promise.all([port(), port()]);
await Promise.all([run('access', access), ...pairs.flatMap((p, i) =>
  ['host-museum-scene', 'guest-museum-scene', i ? 'wrong-key' : 'wrong-build'].map(role => run(role, p)))]);
