#!/usr/bin/env python3
"""香港 CDN 节点高峰期探测：通过本机 Surge 的指定策略发请求，记录成功率与延迟。

每轮对每个节点做：
  - probe：HEAD http://cp.cloudflare.com/generate_204（端到端，超时算失败）
  - fresh：surge-cli test-policy（新建连接的握手 + 首包时间）
结果逐条追加到 data/probe-YYYYMMDD.csv。

用法：python3 probe.py [--until HH:MM] [--interval 秒]
时间一律按北京时间（Asia/Shanghai）。
"""
import argparse, csv, json, os, subprocess, sys, time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

CLI = "/Applications/Surge_副本.app/Contents/Applications/surge-cli"
NODES = ["🇭🇰xz-trojan-CloudFront", "🇭🇰xz-trojan-Cloudflare"]
URL = "http://cp.cloudflare.com/generate_204"
TIMEOUT = 5.0  # 秒，超过即视为丢失
TZ = ZoneInfo("Asia/Shanghai")
HERE = os.path.dirname(os.path.abspath(__file__))


def run(args):
    t0 = time.monotonic()
    try:
        p = subprocess.run([CLI, "--raw", *args], capture_output=True, text=True, timeout=TIMEOUT)
        return p.stdout.strip(), (time.monotonic() - t0) * 1000, None
    except subprocess.TimeoutExpired:
        return "", TIMEOUT * 1000, "timeout"


def probe(node):
    out, wall, err = run(["http", "probe", URL, node])
    if err:
        return False, None, err
    try:
        j = json.loads(out)
        ok = j.get("status") == 204
        return ok, round(j.get("duration-ms", wall), 1), None if ok else f"status={j.get('status')}"
    except Exception:
        return False, None, (out or "no-output")[:80].replace("\n", " ")


def fresh(node):
    out, wall, err = run(["test-policy", node])
    if err:
        return False, None, err
    try:
        r = json.loads(out)[node]
        if "round-one-total" in r:
            return True, r["round-one-total"], None
        return False, None, str(r)[:80]
    except Exception:
        return False, None, (out or "no-output")[:80].replace("\n", " ")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--until", default="23:59", help="北京时间 HH:MM 结束")
    ap.add_argument("--interval", type=float, default=10, help="每轮间隔秒数")
    a = ap.parse_args()

    now = datetime.now(TZ)
    h, m = map(int, a.until.split(":"))
    end = now.replace(hour=h, minute=m, second=59, microsecond=0)
    if end <= now:
        end += timedelta(days=1)

    os.makedirs(os.path.join(HERE, "data"), exist_ok=True)
    path = os.path.join(HERE, "data", f"probe-{now:%Y%m%d}.csv")
    new = not os.path.exists(path)
    f = open(path, "a", newline="")
    w = csv.writer(f)
    if new:
        w.writerow(["time", "node", "kind", "ok", "ms", "error"])
    print(f"写入 {path}，运行到 {end:%Y-%m-%d %H:%M} 北京时间", flush=True)

    while datetime.now(TZ) < end:
        t0 = time.monotonic()
        for node in NODES:
            for kind, fn in (("probe", probe), ("fresh", fresh)):
                ok, ms, err = fn(node)
                w.writerow([datetime.now(TZ).isoformat(timespec="seconds"), node, kind, int(ok), ms, err or ""])
        f.flush()
        time.sleep(max(0, a.interval - (time.monotonic() - t0)))
    f.close()
    print("结束", flush=True)


if __name__ == "__main__":
    sys.exit(main())
