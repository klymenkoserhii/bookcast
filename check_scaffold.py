import sys
import re

def parse_scaffold(text: str):
    units = []
    current = {}
    key = None
    para = 0
    for raw in text.splitlines():
        line = raw.strip()
        if line == "---":
            if current:
                current["para"] = para
                units.append(current)
                current = {}
            para += 1
            key = None
            continue
        m = re.match(r"^\*\*(PL|UA):\*\*\s*(.*)$", line)
        if m:
            k, val = m.group(1).lower(), m.group(2).strip()
            if k == "pl" and current.get("pl"):
                current["para"] = para
                units.append(current)
                current = {}
            current[k] = val
            key = k
        elif line and key:
            current[key] = (current.get(key, "") + " " + line).strip()
    if current:
        current["para"] = para
        units.append(current)
    return units

with open(sys.argv[1], 'r', encoding='utf-8') as f:
    text = f.read()

units = parse_scaffold(text)
print(f"Number of units: {len(units)}")
for i, u in enumerate(units):
    pl = u.get("pl", "")
    ua = u.get("ua", "")
    if not pl or not ua:
        print(f"Unit {i} is missing PL or UA: PL='{pl}', UA='{ua}'")
