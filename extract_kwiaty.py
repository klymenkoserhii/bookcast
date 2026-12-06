import re
import sys

def extract_paragraphs(html_content):
    paragraphs = []
    pattern = re.compile(r'<p[^>]*>(.*?)</p>', re.DOTALL)
    for match in pattern.finditer(html_content):
        p_text = re.sub(r'<[^>]+>', '', match.group(1)).strip()
        if p_text:
            p_text = p_text.replace('\xa0', ' ')
            paragraphs.append(p_text)
    return paragraphs

with open('/tmp/andersen-epub/EPUB/part10.xhtml', 'r', encoding='utf-8') as f:
    html_content = f.read()

paragraphs = extract_paragraphs(html_content)
text = '\n\n'.join(paragraphs)

with open('src/andersen-basnie/work/temp_content.txt', 'w', encoding='utf-8') as f:
    f.write(text)

print(f"Extracted {len(paragraphs)} paragraphs and saved to temp_content.txt")
