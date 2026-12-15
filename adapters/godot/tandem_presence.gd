extends Node
## Attach to a node with the same path on both peers in an authorized Godot 4 project.

signal remote_pose(position: Vector2, visible: bool)
signal shared_changed(opened: bool)

var map_id: StringName
var shared_open := false
var _guest_position := Vector2.ZERO
var _guest_map: StringName
var _last_guest_pose := 0

func host(bind_address: String) -> int:
	var connection := ENetMultiplayerPeer.new()
	connection.set_bind_ip(bind_address)
	var result := connection.create_server(27887, 1)
	if result == OK:
		multiplayer.multiplayer_peer = connection
		multiplayer.peer_connected.connect(_send_snapshot)
		multiplayer.peer_disconnected.connect(_hide_peer)
	return result

func join_host(address: String) -> int:
	var connection := ENetMultiplayerPeer.new()
	var result := connection.create_client(address, 27887)
	if result == OK:
		multiplayer.multiplayer_peer = connection
		multiplayer.server_disconnected.connect(_hide_peer.bind(1))
	return result

func _connected() -> bool:
	var connection := multiplayer.multiplayer_peer
	return connection != null and connection.get_connection_status() == MultiplayerPeer.CONNECTION_CONNECTED

func publish_position(position: Vector2) -> void:
	if not _connected() or multiplayer.get_peers().is_empty():
		return
	if multiplayer.is_server():
		_receive_host_pose.rpc(map_id, position)
	else:
		_receive_guest_pose.rpc_id(1, map_id, position)

func request_interaction() -> void:
	if not shared_open and _connected() and not multiplayer.is_server() and not multiplayer.get_peers().is_empty():
		_request_interaction.rpc_id(1)

func may_open_shared_object(anchor: Vector2, radius: float) -> bool:
	return multiplayer.is_server() and _guest_map == map_id and _last_guest_pose > 0 		and Time.get_ticks_msec() - _last_guest_pose < 500 and _guest_position.distance_to(anchor) <= radius

func set_host_state(opened: bool) -> void:
	if not multiplayer.is_server() or shared_open == opened:
		return
	shared_open = opened
	shared_changed.emit(shared_open)
	if not multiplayer.get_peers().is_empty():
		_sync_state.rpc(shared_open)

func _send_snapshot(id: int) -> void:
	_sync_state.rpc_id(id, shared_open)

func _hide_peer(_id: int) -> void:
	_last_guest_pose = 0
	remote_pose.emit(Vector2.ZERO, false)

@rpc("any_peer", "call_remote", "unreliable_ordered")
func _receive_guest_pose(scene: StringName, position: Vector2) -> void:
	if not multiplayer.is_server() or not position.is_finite() or scene.length() > 128:
		return
	_guest_map = scene
	_guest_position = position
	_last_guest_pose = Time.get_ticks_msec()
	remote_pose.emit(position, scene == map_id)

@rpc("authority", "call_remote", "unreliable_ordered")
func _receive_host_pose(scene: StringName, position: Vector2) -> void:
	if position.is_finite():
		remote_pose.emit(position, scene == map_id)

@rpc("any_peer", "call_remote", "reliable")
func _request_interaction() -> void:
	if not multiplayer.is_server() or shared_open or _guest_map != map_id or _last_guest_pose == 0 or Time.get_ticks_msec() - _last_guest_pose >= 500:
		return
	# The project subscribes to this request and checks may_open_shared_object.
	interaction_requested.emit()

signal interaction_requested

@rpc("authority", "call_remote", "reliable")
func _sync_state(opened: bool) -> void:
	if shared_open == opened:
		return
	shared_open = opened
	shared_changed.emit(opened)
