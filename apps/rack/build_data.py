#!/usr/bin/env python3
"""diagrams/network.json を、ラック図のアプリが読める形（homelab-network.js）に書き出す。

使い方:
    python3 apps/rack/build_data.py

ブラウザは file:// から JSON を fetch できないので、<script> で読める JS にする。
network.json を直したら、これを流してからアプリを開く。
"""
import json
import pathlib

here = pathlib.Path(__file__).resolve().parent
src = here.parent.parent / "diagrams" / "network.json"
data = json.loads(src.read_text(encoding="utf-8"))
out = here / "homelab-network.js"
out.write_text(
    "// 自動生成（apps/rack/build_data.py）。直すときは diagrams/network.json を直して作り直す\n"
    "window.HOMELAB_NETWORK = " + json.dumps(data, ensure_ascii=False, indent=1) + ";\n",
    encoding="utf-8",
)
print(f"書き出しました: {out}（{data.get('generated_at', '?')} の network.json から）")
