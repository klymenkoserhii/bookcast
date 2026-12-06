import re

def add_chapter_numbers(file_path):
    with open(file_path, 'r', encoding='utf-8') as f:
        lines = f.readlines()

    new_lines = []
    current_chapter = 0
    
    # We know Chapter 1 is already there at line 1.
    # We want to find the other headings and prefix them.
    # The headings I found were:
    # 3:Czarodziejskie zwierciadło
    # 27:Sąsiedzi
    # 157:W ogródku wróżki
    # 257:U księżniczki
    # 345:Mała zbójniczka
    # 499:W pałacu królowej śniegu
    # 617:Chapter 2: Ropucha
    
    # Let's use a more robust way.
    # We'll look for lines that are likely headings (not empty, not too long, etc.)
    # But better to use the ones I found.
    
    # Wait, I should probably just check if the line is a heading and if it's not already prefixed.
    
    for i, line in enumerate(lines):
        stripped = line.strip()
        if not stripped:
            new_lines.append(line)
            continue
        
        # If it's already a Chapter N: line, we'll use it to increment our counter.
        if re.match(r'^Chapter \d+:', stripped):
            # Extract the number
            match = re.match(r'^Chapter (\d+):', stripped)
            if match:
                current_chapter = int(match.group(1))
                new_lines.append(line)
                continue
        
        # If it's a heading (just text, no Chapter prefix), and it's not a sentence (very long)
        # and not empty.
        # But this is risky.
        
        # Let's check if it's one of the known headings I found.
        # Actually, I can just look for lines that are likely chapter titles:
        # They are usually short and don't end with a punctuation mark like . ! ?
        
        if len(stripped) < 60 and not stripped.endswith(('.', '!', '?', ':', ';')):
            # It's a candidate for a heading.
            # If it doesn't have a Chapter prefix, add it.
            if not stripped.startswith("Chapter "):
                current_chapter += 1
                new_lines.append(f"Chapter {current_chapter}: {stripped}\n")
            else:
                new_lines.append(line)
        else:
            new_lines.append(line)

    with open(file_path, 'w', encoding='utf-8') as f:
        f.writelines(new_lines)

add_chapter_numbers('src/andersen-basnie/work/snow-queen.pl.txt')
