import sys

def fix_chapters(file_path):
    with open(file_path, 'r', encoding='utf-8') as f:
        lines = f.readlines()

    # (Line number is 1-indexed, so we use index - 1)
    replacements = {
        3: "Chapter 2: Czarodziejskie zwierciadło\n",
        27: "Chapter 3: Sąsiedzi\n",
        157: "Chapter 4: W ogródku wróżki\n",
        257: "Chapter 5: U księżniczki\n",
        345: "Chapter 6: Mała zbójniczka\n",
        499: "Chapter 7: W pałacu królowej śniegu\n",
        617: "Chapter 8: Ropucha\n"
    }

    for line_num, new_content in replacements.items():
        idx = line_num - 1
        if idx < len(lines):
            lines[idx] = new_content

    with open(file_path, 'w', encoding='utf-8') as f:
        f.writelines(lines)

if __name__ == "__main__":
    fix_chapters(sys.argv[1])
