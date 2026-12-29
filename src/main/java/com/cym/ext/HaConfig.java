package com.cym.ext;

/**
 * 這一台的主備設定。role 是 master 或 backup；peerId 是對方在主機「遠端伺服器」裡的節點 id，備機沒有。
 * iface、prefix 從 host.json 推出，推不出是 null：不能產生 keepalived.conf，但仍可停用。
 */
public record HaConfig(String role, String vip, String peerId, String peerIp, String selfIp, String iface, Integer prefix,
		int routerId, String authPass) {
}
