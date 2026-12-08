#!/usr/bin/env python3
"""汇总 probe CSV：按节点 × 小时统计失败率与延迟分位数。

用法：python3 report.py [data/probe-YYYYMMDD.csv]（默认取最新一份）
"""
import csv, glob, os, sys
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))


def pct(xs, p):
    if not xs:
        return "-"
    xs = sorted(xs)
    return f"{xs[min(len(xs) - 1, int(len(xs) * p))]:.0f}"


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else sorted(glob.glob(os.path.join(HERE, "data", "probe-*.csv")))[-1]
    g = defaultdict(lambda: {"n": 0, "fail": 0, "ms": []})
    for r in csv.DictReader(open(path)):
        for key in ((r["node"], r["kind"], r["time"][11:13] + "时"), (r["node"], r["kind"], "全部")):
            s = g[key]
            s["n"] += 1
            if r["ok"] == "1":
                s["ms"].append(float(r["ms"]))
            else:
                s["fail"] += 1

    print(f"数据：{path}\n")
    print(f"{'节点':<26}{'类型':<7}{'时段':<6}{'样本':>6}{'失败率':>8}{'p50':>7}{'p95':>7}{'p99':>7}{'max':>7}")
    for (node, kind, hour), s in sorted(g.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2] == "全部", kv[0][2])):
        rate = s["fail"] / s["n"] * 100
        mx = f"{max(s['ms']):.0f}" if s["ms"] else "-"
        print(f"{node:<24}{kind:<8}{hour:<6}{s['n']:>6}{rate:>7.1f}%{pct(s['ms'], .5):>7}{pct(s['ms'], .95):>7}{pct(s['ms'], .99):>7}{mx:>7}")


if __name__ == "__main__":
    main()
