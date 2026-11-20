{
	admin off
}

http://:8765 {
	bind {$NAS_BIND_IP}
	encode gzip

	@lan remote_ip private_ranges
	handle @lan {
		reverse_proxy 127.0.0.1:18765
	}
	handle {
		respond "LAN access only" 403
	}
}
