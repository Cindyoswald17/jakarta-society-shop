#!/usr/bin/env python3
"""Validate a static agentic site's machine-readable documents.

Reusable, dependency-free (Python 3 standard library only). Point it at any
folder that follows the same layout as Jakarta Society Shop:

    agent-manifest.json          discovery manifest + peer policy
    <network>.network.json       Neuro SAN-style agent network (from manifest)
    catalog.json                 structured catalog with prices/stock
    actions.json                 site actions with declared effects
    links.json                   machine-readable document index
    index.html                   human UI (optional; JSON-LD prices checked)

Checks performed:
  1. Every agentic JSON document parses.
  2. Manifest networks reference files that exist; each network's front_man
     is a declared tool; every delegation target exists; tool names unique.
  3. Peer policy is read-only: no peer write actions, BYOK keys never shared,
     write actions require local user consent.
  4. Actions: read/write effects declared; write actions require consent;
     every action also exists as a leaf tool in the agent network.
  5. Catalog: unique ids, numeric non-negative price, price_label present,
     stock/stock_label present, condition present, image_type photo or
     illustration when declared, image file exists when local.
  6. links.json hrefs that are local files exist on disk.
  7. index.html JSON-LD Product offer prices match catalog.json prices.
  8. discovery.json (when present): endpoints resolve to local files and the
     peer policy it advertises matches the manifest (read-only, no writes).

Usage:
    python3 tools/validate_agentic_site.py [site-dir] [--json]

Exit code 0 when every check passes, 1 otherwise. Warnings do not fail.
"""

import argparse
import json
import re
import sys
from pathlib import Path


class Report:
    def __init__(self):
        self.checks = []  # (status, name, detail) status: PASS/FAIL/WARN

    def add(self, ok, name, detail=""):
        self.checks.append(("PASS" if ok else "FAIL", name, detail))

    def warn(self, name, detail=""):
        self.checks.append(("WARN", name, detail))

    @property
    def failures(self):
        return [c for c in self.checks if c[0] == "FAIL"]

    def render(self):
        lines = []
        for status, name, detail in self.checks:
            line = f"[{status}] {name}"
            if detail:
                line += f" — {detail}"
            lines.append(line)
        passed = sum(1 for c in self.checks if c[0] == "PASS")
        warned = sum(1 for c in self.checks if c[0] == "WARN")
        lines.append(
            f"Result: {passed} passed, {len(self.failures)} failed, {warned} warnings"
        )
        return "\n".join(lines)


def load_json(root, name, report, required=True):
    path = root / name
    if not path.is_file():
        if required:
            report.add(False, f"{name} exists", "file not found")
        else:
            report.warn(f"{name} exists", "optional file not found")
        return None
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        report.add(False, f"{name} is valid JSON", str(exc))
        return None
    report.add(True, f"{name} is valid JSON")
    return doc


def validate(root):
    report = Report()
    manifest = load_json(root, "agent-manifest.json", report)
    catalog = load_json(root, "catalog.json", report)
    actions_doc = load_json(root, "actions.json", report)
    links_doc = load_json(root, "links.json", report)
    discovery = load_json(root, "discovery.json", report, required=False)

    # --- manifest + networks -------------------------------------------------
    network_tools = {}
    if manifest:
        networks = manifest.get("networks") or []
        report.add(bool(networks), "manifest declares at least one network")
        for net in networks:
            hocon = net.get("hocon") or ""
            doc = load_json(root, hocon, report) if hocon else None
            if not doc:
                continue
            tools = doc.get("tools") or []
            names = [t.get("name") for t in tools]
            report.add(
                len(names) == len(set(names)),
                f"{hocon} tool names are unique",
                f"{len(names)} tools",
            )
            front = net.get("front_man") or (doc.get("metadata") or {}).get("front_man")
            report.add(front in names, f"{hocon} front_man is a declared tool", str(front))
            dangling = [
                f"{t.get('name')}->{target}"
                for t in tools
                for target in (t.get("tools") or [])
                if target not in names
            ]
            report.add(
                not dangling,
                f"{hocon} delegation targets all exist",
                ", ".join(dangling),
            )
            for tool in tools:
                network_tools[tool.get("name")] = tool

        policy = manifest.get("peer_policy") or {}
        report.add(
            policy.get("allow_peer_write_actions") == [],
            "peer policy: no peer write actions",
            str(policy.get("allow_peer_write_actions")),
        )
        report.add(
            policy.get("share_byok_keys") is False,
            "peer policy: BYOK keys never shared",
        )
        report.add(
            policy.get("write_actions_require_local_user_consent") is True,
            "peer policy: writes require local user consent",
        )
        router = manifest.get("router") or {}
        report.add(
            router.get("default_mode") == "local_deterministic",
            "router default mode is zero-key deterministic built-in agent",
            str(router.get("default_mode")),
        )
        for label, rel in (router.get("discovery") or {}).items():
            if isinstance(rel, str) and "://" not in rel:
                report.add(
                    (root / rel).is_file(),
                    f"router discovery target exists: {label}",
                    rel,
                )

    # --- actions -------------------------------------------------------------
    if actions_doc:
        actions = actions_doc.get("actions") or []
        report.add(bool(actions), "actions.json declares actions", f"{len(actions)} actions")
        for action in actions:
            name = action.get("name", "?")
            effect = action.get("effect")
            report.add(effect in ("read", "write"), f"action {name} effect declared", str(effect))
            if effect == "write":
                report.add(
                    action.get("requires_consent") is True,
                    f"write action {name} requires consent",
                )
            if network_tools:
                report.add(
                    name in network_tools,
                    f"action {name} exists as a network leaf tool",
                )

    # --- catalog -------------------------------------------------------------
    items = (catalog or {}).get("items") or []
    if catalog is not None:
        report.add(bool(items), "catalog has items", f"{len(items)} items")
        ids = [i.get("id") for i in items]
        report.add(len(ids) == len(set(ids)), "catalog item ids are unique")
        photos = illustrations = 0
        for item in items:
            iid = item.get("id", "?")
            price = item.get("price")
            report.add(
                isinstance(price, (int, float)) and price >= 0,
                f"catalog {iid} numeric price",
                f"{price} {item.get('currency', '')}".strip(),
            )
            report.add(bool(item.get("price_label")), f"catalog {iid} price_label")
            report.add(
                item.get("stock") is not None and bool(item.get("stock_label")),
                f"catalog {iid} stock + stock_label",
                str(item.get("stock_label")),
            )
            report.add(bool(item.get("condition")), f"catalog {iid} condition declared",
                       str(item.get("condition")))
            itype = item.get("image_type")
            if itype is not None:
                report.add(itype in ("photo", "illustration"),
                           f"catalog {iid} image_type labelled", str(itype))
                photos += itype == "photo"
                illustrations += itype == "illustration"
            image = item.get("image") or ""
            if image and "://" not in image:
                report.add((root / image).is_file(), f"catalog {iid} image file exists", image)
        if photos or illustrations:
            report.add(True, "catalog image labelling summary",
                       f"{photos} real photos, {illustrations} labelled illustrations")

    # --- links ---------------------------------------------------------------
    if links_doc:
        for link in links_doc.get("links") or []:
            href = link.get("href") or ""
            if href and "://" not in href and not href.startswith("#"):
                report.add((root / href).is_file(), f"links.json target exists: {href}")

    # --- discovery -----------------------------------------------------------
    if discovery:
        for label, rel in (discovery.get("endpoints") or {}).items():
            if isinstance(rel, str) and "://" not in rel:
                report.add((root / rel).is_file(),
                           f"discovery endpoint exists: {label}", rel)
        peer = discovery.get("peer_policy") or {}
        report.add(peer.get("write_actions") == [],
                   "discovery peer policy: writes not exposed to peers",
                   str(peer.get("write_actions")))

    # --- JSON-LD prices in index.html ---------------------------------------
    index = root / "index.html"
    if index.is_file() and items:
        html = index.read_text(encoding="utf-8", errors="replace")
        ld_prices = {}
        for block in re.findall(
            r'<script type="application/ld\+json">(.*?)</script>', html, re.S
        ):
            try:
                doc = json.loads(block)
            except json.JSONDecodeError:
                report.add(False, "index.html JSON-LD block parses")
                continue
            def walk(node):
                if isinstance(node, dict):
                    if node.get("@type") == "Product":
                        offer = node.get("offers") or {}
                        if isinstance(offer, list):
                            offer = offer[0] if offer else {}
                        if "price" in offer:
                            ld_prices[node.get("name", "?")] = offer["price"]
                    for value in node.values():
                        walk(value)
                elif isinstance(node, list):
                    for value in node:
                        walk(value)

            walk(doc)
        catalog_prices = {i.get("name"): i.get("price") for i in items}
        mismatches = [
            f"{name}: JSON-LD {price} != catalog {catalog_prices.get(name)}"
            for name, price in ld_prices.items()
            if catalog_prices.get(name) != price
        ]
        report.add(
            not mismatches and bool(ld_prices),
            "index.html JSON-LD prices match catalog.json",
            "; ".join(mismatches) or f"{len(ld_prices)} products checked",
        )
    elif items:
        report.warn("index.html JSON-LD price check", "index.html not found")

    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("site_dir", nargs="?", default=".",
                        help="folder containing the agentic site (default: .)")
    parser.add_argument("--json", action="store_true",
                        help="emit the report as JSON")
    args = parser.parse_args(argv)

    root = Path(args.site_dir).expanduser().resolve()
    if not root.is_dir():
        print(f"error: {root} is not a directory", file=sys.stderr)
        return 2
    report = validate(root)
    if args.json:
        print(json.dumps({
            "site_dir": str(root),
            "ok": not report.failures,
            "checks": [
                {"status": s, "name": n, "detail": d}
                for s, n, d in report.checks
            ],
        }, indent=2))
    else:
        print(f"Validating agentic site in {root}")
        print(report.render())
    return 1 if report.failures else 0


if __name__ == "__main__":
    sys.exit(main())
