// 自動生成（apps/rack/build_data.py）。直すときは diagrams/network.json を直して作り直す
window.HOMELAB_NETWORK = {
 "schema": "homelab-network/1",
 "title": "自宅鯖 ネットワーク構成図（見本）",
 "generated_at": "2026-01-01",
 "generated_by": "見本。/network-diagram で自分の台帳から作り直す",
 "note": "台帳が正。この JSON は Notion の台帳から作った写しで、/network-diagram で作り直す。手で直したときは台帳も直すこと。この見本は架空の構成（家庭・サーバ・IoT の 3 区画、デスクトップ PC の PVE 1 台、バックアップ先は NAS）",
 "sources": [
  {
   "name": "ネットワーク台帳（VLAN・IP）",
   "checked": "2026-01-01"
  },
  {
   "name": "構成台帳（ホスト・VM・LXC）",
   "checked": "2026-01-01"
  }
 ],
 "zones": [
  {
   "id": "internet",
   "name": "インターネット",
   "kind": "external"
  },
  {
   "id": "wan",
   "name": "WAN（回線事業者のルータ）",
   "kind": "wan",
   "subnet": "192.168.100.0/24",
   "gateway": "192.168.100.1",
   "dns": "192.168.100.1",
   "notes": [
    "ルータの WAN は DHCP",
    "外からの到達は Cloudflare Tunnel と Tailscale だけ（ポート開放なし）"
   ]
  },
  {
   "id": "home",
   "name": "家庭",
   "kind": "lan",
   "vlan": 10,
   "subnet": "172.16.10.0/24",
   "gateway": "172.16.10.1",
   "dhcp": ".100 – .199",
   "dns": "172.16.10.1",
   "ports": "port1",
   "column": 0,
   "notes": [
    "PC・スマホ・無線 AP",
    "入口のフィルタなし"
   ]
  },
  {
   "id": "srv",
   "name": "サーバ",
   "kind": "mgmt",
   "vlan": 20,
   "subnet": "172.16.20.0/24",
   "gateway": "172.16.20.1",
   "dns": "172.16.20.1",
   "ports": "port2 – port3",
   "column": 1,
   "notes": [
    "DHCP なし（静的 IP）",
    "PVE の管理面とゲストが同じ区画。管理面は pve-firewall で家庭と tailnet からだけ"
   ]
  },
  {
   "id": "iot",
   "name": "IoT",
   "kind": "dmz",
   "vlan": 30,
   "subnet": "172.16.30.0/24",
   "gateway": "172.16.30.1",
   "dhcp": ".50 – .150",
   "dns": "172.16.30.1",
   "ports": "port4 – port5",
   "column": 2,
   "notes": [
    "スマート家電と Home Assistant",
    "入口のフィルタで家庭とサーバへの通信を止める"
   ]
  },
  {
   "id": "lab",
   "name": "vmbr9 検証用 NAT",
   "kind": "internal",
   "subnet": "10.99.0.0/24",
   "gateway": "10.99.0.1",
   "host": "pve1",
   "egress": "外へは vmbr0 から MASQUERADE",
   "notes": [
    "物理ポートなし（bridge-ports none）",
    "壊してよい検証用。外からは届かない"
   ]
  },
  {
   "id": "tailnet",
   "name": "Tailscale（tailnet）",
   "kind": "overlay",
   "subnet": "100.64.0.0/10"
  }
 ],
 "nodes": [
  {
   "id": "internet",
   "type": "cloud",
   "name": "インターネット",
   "zone": "internet",
   "tier": "external"
  },
  {
   "id": "cloudflare",
   "type": "cloud",
   "name": "Cloudflare",
   "zone": "internet",
   "tier": "external",
   "sub": "Tunnel の入口（wiki を公開）"
  },
  {
   "id": "tailscale",
   "type": "cloud",
   "name": "Tailscale",
   "zone": "tailnet",
   "tier": "external",
   "sub": "tailnet（WireGuard）"
  },
  {
   "id": "upstream",
   "type": "router",
   "name": "回線事業者のルータ",
   "zone": "wan",
   "tier": "wan",
   "ip": "192.168.100.1",
   "sub": "管理外",
   "managed": false
  },
  {
   "id": "rt1",
   "type": "router",
   "name": "ルータ",
   "tier": "core",
   "status": "running",
   "sub": "ポート VLAN で 3 区画に分ける",
   "interfaces": [
    {
     "name": "wan",
     "zone": "wan",
     "ip": "192.168.100.2/24",
     "dhcp": true,
     "role": "WAN（NAT）"
    },
    {
     "name": "vlan10",
     "zone": "home",
     "ip": "172.16.10.1/24"
    },
    {
     "name": "vlan20",
     "zone": "srv",
     "ip": "172.16.20.1/24"
    },
    {
     "name": "vlan30",
     "zone": "iot",
     "ip": "172.16.30.1/24"
    }
   ],
   "ports": [
    {
     "name": "port1",
     "zone": "home"
    },
    {
     "name": "port2",
     "zone": "srv"
    },
    {
     "name": "port3",
     "zone": "srv"
    },
    {
     "name": "port4",
     "zone": "iot"
    },
    {
     "name": "port5",
     "zone": "iot",
     "free": true
    },
    {
     "name": "wan",
     "zone": "wan"
    }
   ]
  },
  {
   "id": "sw1",
   "type": "switch",
   "name": "スイッチ 5 ポート",
   "zone": "home",
   "status": "running",
   "sub": "アンマネージド（VLAN を扱えない）",
   "portCount": 5,
   "uplink": {
    "to": "rt1",
    "port": "port1"
   }
  },
  {
   "id": "ap",
   "type": "ap",
   "name": "無線 AP",
   "zone": "home",
   "ip": "172.16.10.2",
   "status": "running",
   "sub": "無線 AP（家庭の SSID だけ）",
   "uplink": {
    "to": "sw1"
   }
  },
  {
   "id": "pc01",
   "type": "pc",
   "name": "PC-01",
   "zone": "home",
   "ip": "172.16.10.120（DHCP）",
   "status": "running",
   "sub": "Claude Code の作業端末",
   "uplink": {
    "to": "sw1"
   },
   "tailnet": true
  },
  {
   "id": "home-clients",
   "type": "clients",
   "name": "その他の端末",
   "zone": "home",
   "sub": "DHCP .100 – .199（スマホなど）",
   "uplink": {
    "to": "sw1"
   }
  },
  {
   "id": "nas1",
   "type": "server",
   "name": "nas1",
   "zone": "srv",
   "ip": "172.16.20.30",
   "status": "running",
   "sub": "NAS（バックアップの保存先）",
   "hw": {
    "form": "nas"
   },
   "uplink": {
    "to": "rt1",
    "port": "port3",
    "speed": "1G"
   }
  },
  {
   "id": "pve1",
   "type": "hypervisor",
   "name": "pve1",
   "status": "running",
   "sub": "Proxmox VE（デスクトップ PC を流用）。NIC 2（1 つは増設のカード）・拡張スロット 1",
   "hw": {
    "form": "pc",
    "slots": 1,
    "bmc": false
   },
   "firewall": {
    "enabled": true,
    "policyIn": "DROP",
    "source": "hosts/ の控え（cluster.fw と host.fw）",
    "ipsets": {
     "management": [
      "172.16.10.0/24",
      "100.64.0.0/10"
     ]
    },
    "builtin": [
     {
      "action": "ACCEPT",
      "proto": "tcp",
      "ports": "8006,5900-5999,3128,22,60000-60050",
      "from": [
       "+management"
      ],
      "note": "PVE の組み込みの規則（management から管理面）"
     }
    ],
    "rules": [
     {
      "action": "ACCEPT",
      "proto": "tcp",
      "ports": "9100",
      "from": [
       "172.16.20.0/24"
      ],
      "note": "監視のエクスポータ（サーバの区画から）"
     },
     {
      "action": "ACCEPT",
      "proto": "icmp",
      "from": [],
      "note": "ping"
     }
    ]
   },
   "nics": [
    {
     "name": "nic0",
     "to": "rt1",
     "port": "port2",
     "bridge": "vmbr0",
     "speed": "1G"
    },
    {
     "name": "nic1",
     "to": "rt1",
     "port": "port4",
     "bridge": "vmbr1",
     "speed": "1G"
    }
   ],
   "bridges": [
    {
     "name": "vmbr0",
     "zone": "srv",
     "ip": "172.16.20.10",
     "sub": "ホストの管理とサーバのゲスト"
    },
    {
     "name": "vmbr1",
     "zone": "iot",
     "ip": null,
     "sub": "ホストの IP なし（Home Assistant だけ）"
    },
    {
     "name": "vmbr9",
     "zone": "lab",
     "ip": "10.99.0.1",
     "sub": "検証用 NAT（物理ポートなし）"
    }
   ]
  },
  {
   "id": "vm100",
   "type": "vm",
   "vmid": 100,
   "name": "homeassistant",
   "host": "pve1",
   "bridge": "vmbr1",
   "zone": "iot",
   "ip": "172.16.30.20",
   "status": "running",
   "sub": "Home Assistant OS"
  },
  {
   "id": "ct101",
   "type": "lxc",
   "vmid": 101,
   "name": "ts",
   "host": "pve1",
   "bridge": "vmbr0",
   "zone": "srv",
   "ip": "172.16.20.11",
   "status": "running",
   "sub": "Tailscale の subnet router",
   "tailnet": true,
   "tailnetNote": "subnet router: 172.16.20.0/24",
   "advertises": [
    "172.16.20.0/24"
   ]
  },
  {
   "id": "ct102",
   "type": "lxc",
   "vmid": 102,
   "name": "wiki",
   "host": "pve1",
   "bridge": "vmbr0",
   "zone": "srv",
   "ip": "172.16.20.12",
   "status": "running",
   "sub": "Wiki・cloudflared",
   "tunnel": "cloudflare"
  },
  {
   "id": "ct103",
   "type": "lxc",
   "vmid": 103,
   "name": "old-app",
   "host": "pve1",
   "bridge": "vmbr0",
   "zone": "srv",
   "ip": "172.16.20.13",
   "status": "stopped",
   "sub": "使っていない（消す候補）"
  },
  {
   "id": "vm150",
   "type": "vm",
   "vmid": 150,
   "name": "sandbox",
   "host": "pve1",
   "bridge": "vmbr9",
   "zone": "lab",
   "ip": "10.99.0.50",
   "status": "running",
   "sub": "検証用"
  }
 ],
 "links": [
  {
   "from": "internet",
   "to": "upstream",
   "kind": "wan"
  },
  {
   "from": "upstream",
   "to": "rt1",
   "toPort": "wan",
   "kind": "physical",
   "speed": "1000BASE-T Full",
   "label": "WAN 192.168.100.2（DHCP）"
  },
  {
   "from": "ct102",
   "to": "cloudflare",
   "kind": "tunnel",
   "label": "Cloudflare Tunnel（外向きに張る）"
  },
  {
   "from": "ct101",
   "to": "tailscale",
   "kind": "vpn",
   "label": "subnet router"
  },
  {
   "from": "pc01",
   "to": "tailscale",
   "kind": "vpn",
   "label": "tailnet"
  }
 ],
 "policies": [
  {
   "order": 1,
   "id": "300005",
   "from": "iot",
   "to": "home",
   "action": "pass",
   "established": true,
   "note": "家庭から始めた通信の戻りだけ通す（スマホのアプリから家電へ）"
  },
  {
   "order": 2,
   "id": "300010",
   "from": "iot",
   "to": "srv",
   "action": "reject",
   "note": "IoT からサーバを遮断（広い pass より前に置く）"
  },
  {
   "order": 3,
   "id": "300020",
   "from": "iot",
   "to": "home",
   "action": "reject",
   "note": "IoT から家庭を遮断"
  },
  {
   "order": 4,
   "id": "300030",
   "from": "iot",
   "to": "*",
   "action": "pass",
   "note": "インターネットとルータ自身（DNS）"
  }
 ],
 "policyNotes": [
  "評価は IoT の入口のフィルタの順。広い pass（300030）は必ず最後",
  "家庭とサーバには入口のフィルタがない",
  "pve1 の管理面（8006 / 22 / 3128 / 5900-5999）は pve-firewall で IPSET management（家庭と tailnet）からだけ。同じ区画のゲストからも届かない"
 ],
 "unknowns": [
  "IoT の機器の一覧（台帳に無い）"
 ]
};
