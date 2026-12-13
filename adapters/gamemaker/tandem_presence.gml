/// @function tandem_send_presence(socket, room_key, x, y)
/// Invoke on a TCP socket connected by the GameMaker project.
function tandem_send_presence(_socket, _room_key, _x, _y) {
    if (_socket < 0 || _room_key < 0 || _room_key > 65535
        || _room_key != floor(_room_key) || abs(_x) > 100000 || abs(_y) > 100000) return -1;
    var _packet = buffer_create(12, buffer_fixed, 1);
    buffer_write(_packet, buffer_u16, 21572);
    buffer_write(_packet, buffer_u16, _room_key);
    buffer_write(_packet, buffer_f32, _x);
    buffer_write(_packet, buffer_f32, _y);
    var _result = network_send_packet(_socket, _packet, 12);
    buffer_delete(_packet);
    return _result;
}

/// @function tandem_read_presence(buffer, size, current_room_key)
/// Invoke from the Networking Async event on the session's selected socket.
function tandem_read_presence(_packet, _size, _room_key) {
    if (_size != 12 || buffer_get_size(_packet) < 12) return undefined;
    if (buffer_peek(_packet, 0, buffer_u16) != 21572
        || buffer_peek(_packet, 2, buffer_u16) != _room_key) return undefined;
    var _x = buffer_peek(_packet, 4, buffer_f32);
    var _y = buffer_peek(_packet, 8, buffer_f32);
    if (!(_x >= -100000 && _x <= 100000 && _y >= -100000 && _y <= 100000)) return undefined;
    return { x: _x, y: _y };
}
