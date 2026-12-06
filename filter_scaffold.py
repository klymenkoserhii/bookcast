import re
import sys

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
    return units

def parse_scaffold_and_filter(input_path, output_path):
    with open(input_path, 'r', encoding='utf-8') as f:
        text = f.read()

    units = parse_scaffold(text)

    # Filter out dummy chapters
    filtered_units = []
    for u in units:
        pl = u.get("pl", "")
        # Check if this unit belongs to a dummy chapter (1-4)
        # In the scaffold, dummy chapters appear as units with PL starting with "Chapter X:"
        if not re.match(r"^Chapter [1-4]:", pl):
            filtered_units.append(u)
    
    # Rebuild
    new_lines = []
    last_para = None
    for i, u in enumerate(filtered_units):
        if i > 0 and u.get("para") != last_para and u.get("para") is not None:
            new_lines.append("---")
            new_lines.append("")
        
        new_lines.append(f"**PL:** {u['pl']}")
        new_lines.append("")
        new_lines.append(f"**UA:** {u.get('ua', '')}")
        new_lines.append("")
        last_para = u.get("para")

    with open(output_path, 'w', encoding='utf-8') as f:
        for line in new_lines:
            f.write(line + "\n")

if __name__ == "__main__":
    parse_scaffold_and_filter(sys.argv[1], sys.argv[2])
