/*:
 * @target MZ
 * @plugindesc Tandem presence and one host-owned switch for RPG Maker MV/MZ.
 * @param sharedSwitch
 * @type switch
 * @default 0
 */
(() => {
  'use strict';
  if (!Utils.isNwjs()) return;
  const args = window.nw.App.argv;
  const selected = args.find((arg) => /^--tandem-(host|join)=/.test(arg));
  const pin = args.find((arg) => /^--tandem-build=[a-f0-9]{64}$/.test(arg));
  const room = args.find((arg) => /^--tandem-room=[a-f0-9]{32}$/.test(arg));
  if (!selected || !pin || !room) return;
  const net = require('net');
  const host = selected.startsWith('--tandem-host=');
  const address = selected.split('=')[1];
  const addressParts = address.split('.').map(Number);
  if (!net.isIPv4(address) || !(addressParts[0] === 10 || addressParts[0] === 127
    || (addressParts[0] === 192 && addressParts[1] === 168)
    || (addressParts[0] === 172 && addressParts[1] >= 16 && addressParts[1] <= 31)
    || (addressParts[0] === 100 && addressParts[1] >= 64 && addressParts[1] <= 127))) return;
  const switchId = Number(PluginManager.parameters('TandemRpgPresence').sharedSwitch);
  let peer, remote, ready = false, pending = false, lastSend = 0, receivedAt = 0;
  let localMap = 0;
  function write(packet) {
    if (peer && peer.writable && (peer.writableLength || peer.bufferSize || 0) < 4096) peer.write(JSON.stringify(packet) + '\n');
  }
  function attach(socket) {
    if (peer) { socket.destroy(); return; }
    peer = socket;
    let rest = '';
    socket.setEncoding('utf8');
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('connect', () => write({ pin, room, host }));
    if (host) write({ pin, room, host });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => { peer = remote = undefined; ready = pending = false; });
    socket.on('data', (chunk) => {
      rest += chunk;
      if (rest.length > 16384) { socket.destroy(); return; }
      let end;
      while ((end = rest.indexOf('\n')) >= 0) {
        const message = rest.slice(0, end);
        rest = rest.slice(end + 1);
        let packet;
        try { packet = JSON.parse(message); } catch { socket.destroy(); return; }
        if (!packet || typeof packet !== 'object') { socket.destroy(); return; }
        if (!ready) {
          if (packet.pin !== pin || packet.room !== room || packet.host !== !host) { socket.destroy(); return; }
          ready = true;
          continue;
        }
        if (!Number.isSafeInteger(packet.map) || packet.map < 0 || packet.map > 999999
          || !Number.isFinite(packet.x) || !Number.isFinite(packet.y)
          || Math.abs(packet.x) > 10000 || Math.abs(packet.y) > 10000
          || ![2, 4, 6, 8].includes(packet.direction)) continue;
        remote = packet;
        receivedAt = Date.now();
      }
    });
  }
  if (host) {
    const server = net.createServer(attach);
    server.on('error', (error) => console.warn('[Tandem]', error.code));
    server.listen(27887, address);
  } else attach(net.connect(27887, address));

  // A game event explicitly invokes this on or near the shared interaction.
  window.TandemRequestSharedSwitch = (x, y) => {
    if (!Number.isSafeInteger(switchId) || switchId <= 0 || !$gameMap || !$gamePlayer) return;
    if (!Number.isInteger(x) || !Number.isInteger(y) || $gameMap.distance($gamePlayer.x, $gamePlayer.y, x, y) > 1) return;
    if (!host) { pending = true; return; }
    if (!$gameSwitches.value(switchId)) $gameSwitches.setValue(switchId, true);
  };
  // The host project calls this every update for its one configured interaction.
  window.TandemAcceptSharedSwitch = (x, y) => {
    if (!host || !ready || (!remote || remote.request !== true) || remote.map !== localMap || Date.now() - receivedAt > 600
      || !Number.isSafeInteger(switchId) || switchId <= 0 || !Number.isInteger(x) || !Number.isInteger(y)) return;
    if ($gameMap.distance(Math.round(remote.x), Math.round(remote.y), x, y) <= 1) {
      remote.request = false;
      if (!$gameSwitches.value(switchId)) $gameSwitches.setValue(switchId, true);
    }
  };
  // Guest sessions may read the player's local save but never write it.
  if (!host) DataManager.saveGame = () => Utils.RPGMAKER_NAME === 'MZ' ? Promise.resolve(false) : false;
  const update = Scene_Map.prototype.update;
  Scene_Map.prototype.update = function() {
    update.apply(this, arguments);
    if (!$gameMap || !$gamePlayer) return;
    if (localMap !== $gameMap.mapId()) pending = false;
    localMap = $gameMap.mapId();
    if (ready && Date.now() - lastSend >= 33) {
      lastSend = Date.now();
      write({ map: localMap, x: $gamePlayer._realX, y: $gamePlayer._realY, direction: $gamePlayer.direction(),
        ...(host ? { shared: switchId > 0 && $gameSwitches.value(switchId) } : { request: pending }) });
      pending = false;
    }
    const remoteVisible = ready && remote && remote.map === localMap && Date.now() - receivedAt <= 600;
    if (!remoteVisible) {
      if (this._tandemSprite) this._tandemSprite.visible = false;
      return;
    }
    if (!this._tandemSprite) {
      this._tandemCharacter = new Game_Character();
      this._tandemSprite = new Sprite_Character(this._tandemCharacter);
      this._spriteset._tilemap.addChild(this._tandemSprite);
    }
    const actor = this._tandemCharacter;
    actor.setImage($gamePlayer.characterName(), $gamePlayer.characterIndex());
    actor._realX = remote.x;
    actor._realY = remote.y;
    actor.setDirection(remote.direction);
    this._tandemSprite.visible = true;
    if (!host && switchId > 0 && typeof remote.shared === 'boolean' && $gameSwitches.value(switchId) !== remote.shared)
      $gameSwitches.setValue(switchId, remote.shared);
  };
})();
